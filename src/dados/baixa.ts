import { baixaAutomatica, planejarBaixa, type Fonte, type MesDevido, type PropostaAutomatica } from "../domain/baixa";
import { competenciaAtual, hojeEmBrasilia, type Competencia } from "../domain/calendario";
import { competencias, valorVigente } from "../domain/contribuicoes";
import { mesVizinho } from "../domain/lancamentos";
import { CATEGORIA_CONTRIBUICAO, CONTA } from "../domain/classificacao";
import { auditar } from "./auditoria";
import { garantirContribuicoes, listarVigencias } from "./contribuicoes";
import { reembolsosAbertos, recalcularReembolsos } from "./reembolsos";

/** Meses à frente que podem ser pagos adiantado. */
export const MESES_ADIANTADOS = 12;

export interface CreditoSemBaixa extends Fonte {
  lancamentoId: number;
  unidadeId: number;
  valor: number;
}

/** Créditos de contribuição (conta corrente) com saldo ainda não usado em baixa. */
export async function creditosSemBaixa(db: D1Database, unidadeId?: number): Promise<CreditoSemBaixa[]> {
  const r = await db
    .prepare(
      `SELECT l.id AS lancamentoId, l.unidade_id AS unidadeId, l.data, l.valor_centavos AS valor,
              l.valor_centavos - COALESCE((SELECT SUM(q.valor_centavos) FROM quitacao q WHERE q.lancamento_id = l.id), 0) AS disponivel
       FROM lancamento l JOIN categoria c ON c.id = l.categoria_id
       WHERE c.nome = ?1 AND l.conta_id = ?2 AND l.unidade_id IS NOT NULL AND l.estorno_de_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)
         AND (?3 IS NULL OR l.unidade_id = ?3)
         AND l.valor_centavos > COALESCE((SELECT SUM(q.valor_centavos) FROM quitacao q WHERE q.lancamento_id = l.id), 0)
       ORDER BY l.data, l.id`,
    )
    .bind(CATEGORIA_CONTRIBUICAO, CONTA.CORRENTE, unidadeId ?? null)
    .all<Omit<CreditoSemBaixa, "chave">>();
  return r.results.map((c) => ({ ...c, chave: `L${c.lancamentoId}` }));
}

export interface MesDaCasa extends MesDevido {
  valor: number;
  status: "EM_ABERTO" | "QUITADA" | "FUTURO";
  quitadaEm: string | null;
}

/**
 * Meses da casa: os gerados (com o que falta) e os próximos MESES_ADIANTADOS ainda não gerados,
 * com o valor vigente, para pagamento adiantado.
 */
export async function mesesDaCasa(db: D1Database, unidadeId: number): Promise<MesDaCasa[]> {
  // Garante os meses até o corrente antes de olhar o que está em aberto: sem isso, um crédito
  // poderia ser usado em meses futuros por falta dos meses atuais (ex.: baixa logo após a carga).
  await garantirContribuicoes(db, competenciaAtual());
  const [r, vigencias] = await Promise.all([
    db
      .prepare(
        `SELECT c.competencia, c.valor_centavos AS valor, c.status, c.quitada_em AS quitadaEm,
                c.valor_centavos - COALESCE((SELECT SUM(q.valor_centavos) FROM quitacao q
                                             WHERE q.unidade_id = c.unidade_id AND q.competencia = c.competencia), 0) AS devido
         FROM contribuicao c WHERE c.unidade_id = ?1 ORDER BY c.competencia`,
      )
      .bind(unidadeId)
      .all<MesDaCasa>(),
    listarVigencias(db),
  ]);
  const meses = r.results.map((m) => ({ ...m, devido: Math.max(0, m.devido) }));
  const ultimo = meses.at(-1)?.competencia ?? competenciaAtual();
  const limite = adiantar(competenciaAtual(), MESES_ADIANTADOS);
  if (ultimo < limite) {
    for (const c of competencias(mesVizinho(ultimo, 1), limite)) {
      const valor = valorVigente(c, vigencias);
      if (valor) meses.push({ competencia: c, valor, devido: valor, status: "FUTURO", quitadaEm: null });
    }
  }
  return meses;
}

function adiantar(c: Competencia, n: number): Competencia {
  let r = c;
  for (let i = 0; i < n; i++) r = mesVizinho(r, 1);
  return r;
}

/** Recalcula status e data de quitação das contribuições de uma casa a partir das quitações. */
export function recalcularCasa(db: D1Database, unidadeId: number): D1PreparedStatement {
  const quitado = `COALESCE((SELECT SUM(q.valor_centavos) FROM quitacao q
                             WHERE q.unidade_id = contribuicao.unidade_id AND q.competencia = contribuicao.competencia), 0)`;
  return db
    .prepare(
      `UPDATE contribuicao SET
         status = CASE WHEN ${quitado} >= valor_centavos THEN 'QUITADA' ELSE 'EM_ABERTO' END,
         quitada_em = CASE WHEN ${quitado} >= valor_centavos THEN
           COALESCE((SELECT MAX(l.data) FROM quitacao q JOIN lancamento l ON l.id = q.lancamento_id
                     WHERE q.unidade_id = contribuicao.unidade_id AND q.competencia = contribuicao.competencia),
                    date('now', '-3 hours'))
         ELSE NULL END
       WHERE unidade_id = ?1`,
    )
    .bind(unidadeId);
}

/** Statements de uma baixa já planejada (cria os meses futuros usados, a baixa e as quitações). */
function statementsBaixa(
  db: D1Database,
  unidadeId: number,
  origem: "MANUAL" | "AUTOMATICA",
  quitacoes: { competencia: Competencia; chave: string; valor: number }[],
  meses: MesDaCasa[],
  usuarioId: number,
  dataCompensacao?: string,
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  const compensado = quitacoes.filter((q) => q.chave.startsWith("R")).reduce((s, q) => s + q.valor, 0);
  const usados = new Set(quitacoes.map((q) => q.competencia));
  for (const m of meses) {
    if (m.status === "FUTURO" && usados.has(m.competencia)) {
      stmts.push(
        db
          .prepare("INSERT OR IGNORE INTO contribuicao (unidade_id, competencia, valor_centavos) VALUES (?1, ?2, ?3)")
          .bind(unidadeId, m.competencia, m.valor),
      );
    }
  }
  if (compensado > 0) {
    // Parte da contribuição paga com o reembolso: receita sem caixa, que abate a conta Reembolsos a pagar (RN06).
    stmts.push(
      db
        .prepare(
          `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, criado_por, unidade_id)
           VALUES (?1, ?2, 'RECEITA', (SELECT id FROM categoria WHERE nome = ?3), ?4, ?5, 'MANUAL', ?6, ?7)`,
        )
        .bind(CONTA.REEMBOLSOS, dataCompensacao ?? hojeEmBrasilia(), CATEGORIA_CONTRIBUICAO, compensado,
              "Contribuição compensada com reembolso", usuarioId, unidadeId),
      db
        .prepare("INSERT INTO baixa (unidade_id, origem, criada_por, lancamento_compensacao_id) VALUES (?1, ?2, ?3, (SELECT MAX(id) FROM lancamento))")
        .bind(unidadeId, origem, usuarioId),
    );
  } else {
    stmts.push(db.prepare("INSERT INTO baixa (unidade_id, origem, criada_por) VALUES (?1, ?2, ?3)").bind(unidadeId, origem, usuarioId));
  }
  for (const q of quitacoes) {
    const id = Number(q.chave.slice(1));
    const ehCredito = q.chave.startsWith("L");
    stmts.push(
      db
        .prepare(
          `INSERT INTO quitacao (unidade_id, competencia, lancamento_id, reembolso_id, valor_centavos, baixa_id)
           VALUES (?1, ?2, ?3, ?4, ?5, (SELECT MAX(id) FROM baixa))`,
        )
        .bind(unidadeId, q.competencia, ehCredito ? id : null, ehCredito ? null : id, q.valor),
    );
  }
  stmts.push(
    auditar(db, { usuarioId, acao: "BAIXAR", entidade: "contribuicao", depois: { unidade: unidadeId, origem, quitacoes } }),
  );
  return stmts;
}

export async function registrarBaixa(
  db: D1Database,
  unidadeId: number,
  escolha: { creditos: number[]; reembolsos?: number[]; meses: Competencia[] },
  usuarioId: number,
): Promise<{ ok: true; sobra: number; meses: number; compensado: number } | { ok: false; erro: string }> {
  const [creditos, meses, abertos] = await Promise.all([
    creditosSemBaixa(db, unidadeId),
    mesesDaCasa(db, unidadeId),
    reembolsosAbertos(db, unidadeId),
  ]);
  const doCredito = creditos.filter((c) => escolha.creditos.includes(c.lancamentoId));
  if (doCredito.length !== new Set(escolha.creditos).size) return { ok: false, erro: "Crédito não encontrado ou já usado." };
  const idsReembolso = escolha.reembolsos ?? [];
  const doReembolso: Fonte[] = abertos
    .filter((r) => idsReembolso.includes(r.id))
    .map((r) => ({ chave: `R${r.id}`, data: r.data, disponivel: r.saldo }));
  if (doReembolso.length !== new Set(idsReembolso).size) return { ok: false, erro: "Reembolso não encontrado ou já quitado." };
  const fontes: Fonte[] = [...doCredito, ...doReembolso];
  if (!fontes.length) return { ok: false, erro: "Escolha ao menos um crédito ou reembolso." };
  const escolhidos = meses.filter((m) => escolha.meses.includes(m.competencia));
  if (escolhidos.length !== new Set(escolha.meses).size) return { ok: false, erro: "Mês inválido." };

  const plano = planejarBaixa(escolhidos, fontes);
  if (!plano.ok) return plano;
  const dataPix = doCredito.map((c) => c.data).sort().at(-1);
  await db.batch([
    ...statementsBaixa(db, unidadeId, "MANUAL", plano.quitacoes, meses, usuarioId, dataPix),
    recalcularCasa(db, unidadeId),
    recalcularReembolsos(db, unidadeId),
  ]);
  const compensado = plano.quitacoes.filter((q) => q.chave.startsWith("R")).reduce((s, q) => s + q.valor, 0);
  return { ok: true, sobra: plano.sobra, meses: escolhidos.length, compensado };
}

export interface PreviaAutomatica {
  unidadeId: number;
  propostas: PropostaAutomatica[];
  naoFecham: CreditoSemBaixa[];
}

/** Prévia da baixa automática de todas as casas. */
export async function previaAutomatica(db: D1Database): Promise<PreviaAutomatica[]> {
  const creditos = await creditosSemBaixa(db);
  const casas = [...new Set(creditos.map((c) => c.unidadeId))].sort((a, b) => a - b);
  const out: PreviaAutomatica[] = [];
  for (const unidadeId of casas) {
    const meses = await mesesDaCasa(db, unidadeId);
    const r = baixaAutomatica(meses, creditos.filter((c) => c.unidadeId === unidadeId));
    out.push({ unidadeId, propostas: r.propostas, naoFecham: r.naoFecham as CreditoSemBaixa[] });
  }
  return out;
}

/** Confirma a baixa automática (recalcula a prévia no servidor). Uma baixa por crédito, num só batch. */
export async function confirmarAutomatica(db: D1Database, usuarioId: number): Promise<number> {
  const previa = await previaAutomatica(db);
  const stmts: D1PreparedStatement[] = [];
  let total = 0;
  for (const casa of previa) {
    if (!casa.propostas.length) continue;
    const meses = await mesesDaCasa(db, casa.unidadeId);
    const porMes = new Map(meses.map((m) => [m.competencia, m]));
    for (const p of casa.propostas) {
      const quitacoes = p.meses.map((c) => ({ competencia: c, chave: p.chave, valor: porMes.get(c)!.devido }));
      stmts.push(...statementsBaixa(db, casa.unidadeId, "AUTOMATICA", quitacoes, meses, usuarioId));
      total++;
    }
    stmts.push(recalcularCasa(db, casa.unidadeId));
  }
  if (stmts.length) await db.batch(stmts);
  return total;
}

export interface BaixaFeita {
  id: number;
  origem: string;
  criadaEm: string;
  meses: string;
  total: number;
  creditos: string | null;
}

export async function baixasDaCasa(db: D1Database, unidadeId: number): Promise<BaixaFeita[]> {
  const r = await db
    .prepare(
      `SELECT b.id, b.origem, datetime(b.criada_em, '-3 hours') AS criadaEm,
              GROUP_CONCAT(DISTINCT q.competencia) AS meses, SUM(q.valor_centavos) AS total,
              (SELECT GROUP_CONCAT(l.data || '|' || l.valor_centavos) FROM lancamento l
               WHERE l.id IN (SELECT lancamento_id FROM quitacao WHERE baixa_id = b.id)) AS creditos
       FROM baixa b JOIN quitacao q ON q.baixa_id = b.id
       WHERE b.unidade_id = ?1 GROUP BY b.id ORDER BY MIN(q.competencia) DESC, b.id DESC`,
    )
    .bind(unidadeId)
    .all<BaixaFeita>();
  return r.results;
}

/** Statements que desfazem baixas (usados no "desfazer" e no estorno do crédito). */
export function statementsDesfazer(db: D1Database, baixaIds: number[]): D1PreparedStatement[] {
  const ids = JSON.stringify(baixaIds);
  return [
    // A receita compensada (sem caixa) é estornada, nunca apagada.
    db
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, estorno_de_id, unidade_id)
         SELECT l.conta_id, l.data, l.tipo, l.categoria_id, -l.valor_centavos, substr('Estorno: ' || l.descricao_publica, 1, 80),
                'MANUAL', l.id, l.unidade_id
         FROM baixa b JOIN lancamento l ON l.id = b.lancamento_compensacao_id
         WHERE b.id IN (SELECT value FROM json_each(?1))
           AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)`,
      )
      .bind(ids),
    db.prepare("DELETE FROM quitacao WHERE baixa_id IN (SELECT value FROM json_each(?1))").bind(ids),
    db.prepare("DELETE FROM baixa WHERE id IN (SELECT value FROM json_each(?1))").bind(ids),
  ];
}

export async function desfazerBaixa(db: D1Database, unidadeId: number, baixaId: number, usuarioId: number): Promise<boolean> {
  const antes = await db
    .prepare(
      `SELECT b.id, b.origem, json_group_array(json_object('competencia', q.competencia, 'lancamento', q.lancamento_id,
              'reembolso', q.reembolso_id, 'valor', q.valor_centavos)) AS quitacoes
       FROM baixa b JOIN quitacao q ON q.baixa_id = b.id WHERE b.id = ?1 AND b.unidade_id = ?2 GROUP BY b.id`,
    )
    .bind(baixaId, unidadeId)
    .first();
  if (!antes) return false;
  await db.batch([
    ...statementsDesfazer(db, [baixaId]),
    recalcularCasa(db, unidadeId),
    recalcularReembolsos(db, unidadeId),
    auditar(db, { usuarioId, acao: "DESFAZER_BAIXA", entidade: "baixa", antes }),
  ]);
  return true;
}

export interface SituacaoCasa {
  unidadeId: number;
  valor: number;
  status: "EM_ABERTO" | "QUITADA";
  quitadaEm: string | null;
  devido: number;
}

export async function situacaoDoMes(db: D1Database, competencia: Competencia): Promise<SituacaoCasa[]> {
  const r = await db
    .prepare(
      `SELECT c.unidade_id AS unidadeId, c.valor_centavos AS valor, c.status, c.quitada_em AS quitadaEm,
              c.valor_centavos - COALESCE((SELECT SUM(q.valor_centavos) FROM quitacao q
                                           WHERE q.unidade_id = c.unidade_id AND q.competencia = c.competencia), 0) AS devido
       FROM contribuicao c WHERE c.competencia = ?1 ORDER BY c.unidade_id`,
    )
    .bind(competencia)
    .all<SituacaoCasa>();
  return r.results;
}
