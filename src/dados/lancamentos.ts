import { hojeEmBrasilia, type Competencia } from "../domain/calendario";
import { conciliar, planejarEstorno, planejarTrocaDeCategoria, type Conciliacao, type LancamentoBase } from "../domain/lancamentos";
import { auditar } from "./auditoria";
import { copiarJustificativa } from "./comprovantes";
import { copiarVinculoObra } from "./obras";
import { CONTA } from "./categorias";
import { recalcularCasa, statementsDesfazer } from "./baixa";
import { recalcularReembolsos } from "./reembolsos";

export interface LancamentoTela extends LancamentoBase {
  categoria: string;
  contaNome: string;
  comprovante: boolean;
}

const SELECT_LANCAMENTO = `
  SELECT l.id, l.conta_id AS conta, l.data, l.tipo, l.categoria_id AS categoriaId, l.valor_centavos AS valor,
         l.descricao_publica AS descricao, l.origem, l.linha_extrato_id AS linhaExtratoId, l.unidade_id AS unidadeId,
         l.estorno_de_id AS estornoDeId,
         EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id) AS estornado,
         c.nome AS categoria, k.nome AS contaNome,
         EXISTS (SELECT 1 FROM comprovante p WHERE p.lancamento_id = l.id) AS comprovante
  FROM lancamento l JOIN categoria c ON c.id = l.categoria_id JOIN conta k ON k.id = l.conta_id`;

function normalizar(r: Record<string, unknown>): LancamentoTela {
  return { ...(r as unknown as LancamentoTela), estornado: Boolean(r.estornado), comprovante: Boolean(r.comprovante) };
}

export async function listarDoMes(db: D1Database, competencia: Competencia): Promise<LancamentoTela[]> {
  const r = await db.prepare(`${SELECT_LANCAMENTO} WHERE substr(l.data,1,7) = ?1 ORDER BY l.data DESC, l.id DESC`).bind(competencia).all();
  return r.results.map(normalizar);
}

export async function obterLancamento(db: D1Database, id: number) {
  const l = await db.prepare(`${SELECT_LANCAMENTO} WHERE l.id = ?1`).bind(id).first();
  if (!l) return undefined;
  const lanc = normalizar(l);
  const [linha, mesmaLinha] = await db.batch([
    db.prepare("SELECT memo, status FROM linha_extrato WHERE id = ?1").bind(lanc.linhaExtratoId),
    db.prepare(`${SELECT_LANCAMENTO} WHERE l.linha_extrato_id = ?1 ORDER BY l.id`).bind(lanc.linhaExtratoId),
  ]);
  return {
    lancamento: lanc,
    memo: (linha!.results[0] as { memo: string } | undefined)?.memo ?? null,
    mesmaLinha: mesmaLinha!.results.map((r) => normalizar(r as Record<string, unknown>)),
  };
}

export async function estornar(
  db: D1Database,
  id: number,
  motivo: string,
  usuarioId: number,
): Promise<{ ok: true; reabriuLinha: boolean } | { ok: false; erro: string }> {
  if (motivo.trim().length < 3) return { ok: false, erro: "Informe o motivo do estorno." };
  const dados = await obterLancamento(db, id);
  if (!dados) return { ok: false, erro: "Lançamento não encontrado." };
  if (dados.lancamento.linhaExtratoId !== null) {
    return { ok: false, erro: "Lançamento do extrato não se estorna: use Reclassificar (o movimento continua no caixa)." };
  }
  const fechadas = await db.prepare("SELECT ano_mes FROM competencia WHERE status = 'FECHADA'").all<{ ano_mes: string }>();
  const fechada = new Set(fechadas.results.map((r) => r.ano_mes));

  const plano = planejarEstorno(dados.lancamento, dados.mesmaLinha, (c) => fechada.has(c));
  if (!plano.ok) return plano;
  const ids = JSON.stringify(plano.estornos.map((e) => e.estornoDe));

  // Regras de reembolso (RN06)
  const [compensacao, reembolso] = await db.batch([
    db.prepare("SELECT unidade_id AS unidade FROM baixa WHERE lancamento_compensacao_id IN (SELECT value FROM json_each(?1))").bind(ids),
    db
      .prepare(
        `SELECT r.id, r.unidade_id AS unidade,
                (SELECT COUNT(*) FROM reembolso_pagamento p WHERE p.reembolso_id = r.id)
                + (SELECT COUNT(*) FROM quitacao q WHERE q.reembolso_id = r.id) AS usos
         FROM reembolso r WHERE r.lancamento_despesa_id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(ids),
  ]);
  const comp = compensacao!.results[0] as { unidade: number } | undefined;
  if (comp) return { ok: false, erro: `Este lançamento é o abatimento de uma baixa: desfaça a baixa em Cobranças › Casa ${comp.unidade}.` };
  const reemb = reembolso!.results[0] as { id: number; unidade: number; usos: number } | undefined;
  if (reemb && reemb.usos > 0) {
    return { ok: false, erro: "Este reembolso já foi pago ou abatido: estorne o pagamento ou desfaça a baixa antes." };
  }

  // Clique duplo: a trava lancamento_estorno_unico (0012) recusa o segundo estorno e o batch inteiro é desfeito.
  const stmts: D1PreparedStatement[] = plano.estornos.map((e) =>
    db
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, estorno_de_id, criado_por, unidade_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'MANUAL', ?7, ?8, ?9)`,
      )
      .bind(e.conta, e.data, e.tipo, e.categoriaId, e.valor, e.descricao, e.estornoDe, usuarioId, e.unidadeId),
  );
  if (plano.reabrirLinha !== null) {
    stmts.push(db.prepare("UPDATE linha_extrato SET status = 'A_CLASSIFICAR' WHERE id = ?1").bind(plano.reabrirLinha));
  }

  if (reemb) {
    stmts.push(db.prepare("DELETE FROM reembolso WHERE id = ?1").bind(reemb.id));
  }
  // Pix de reembolso estornado deixa de abater o reembolso.
  const pagos = await db
    .prepare("SELECT DISTINCT r.unidade_id AS unidade FROM reembolso_pagamento p JOIN reembolso r ON r.id = p.reembolso_id WHERE p.lancamento_id IN (SELECT value FROM json_each(?1))")
    .bind(ids)
    .all<{ unidade: number }>();
  if (pagos.results.length) {
    stmts.push(db.prepare("DELETE FROM reembolso_pagamento WHERE lancamento_id IN (SELECT value FROM json_each(?1))").bind(ids));
    for (const u of pagos.results) stmts.push(recalcularReembolsos(db, u.unidade));
  }

  // Crédito estornado deixa de quitar meses: desfaz as baixas que o usaram (RN03).
  const baixas = await db
    .prepare("SELECT DISTINCT baixa_id AS baixa, unidade_id AS unidade FROM quitacao WHERE lancamento_id IN (SELECT value FROM json_each(?1))")
    .bind(ids)
    .all<{ baixa: number; unidade: number }>();
  if (baixas.results.length) {
    stmts.push(...statementsDesfazer(db, baixas.results.map((b) => b.baixa)));
    for (const u of new Set(baixas.results.map((b) => b.unidade))) stmts.push(recalcularCasa(db, u), recalcularReembolsos(db, u));
  }
  stmts.push(
    auditar(db, {
      usuarioId,
      acao: "ESTORNAR",
      entidade: "lancamento",
      antes: { lancamento: id },
      depois: {
        motivo: motivo.trim().slice(0, 200),
        estornos: plano.estornos,
        linhaReaberta: plano.reabrirLinha,
        baixasDesfeitas: baixas.results.map((b) => b.baixa),
        ...(reemb ? { reembolsoCancelado: reemb.id } : {}),
      },
    }),
  );
  try {
    await db.batch(stmts);
  } catch (e) {
    if (eJaEstornado(e)) return { ok: false, erro: AVISO_ALTERADO };
    throw e;
  }
  return { ok: true, reabriuLinha: plano.reabrirLinha !== null };
}

export interface ConciliacaoMes extends Conciliacao {
  competencia: Competencia;
  periodoFim: string;
}

/**
 * Conciliação (RN12) de todos os meses com extrato importado (ou só de um).
 * Usa a importação mais completa de cada mês (maior data final).
 */
export async function conciliacoes(db: D1Database, competencia?: Competencia): Promise<ConciliacaoMes[]> {
  const r = await db
    .prepare(
      `WITH ultima AS (
         SELECT substr(periodo_inicio,1,7) AS competencia, periodo_fim, saldo_final_arquivo,
                ROW_NUMBER() OVER (PARTITION BY substr(periodo_inicio,1,7) ORDER BY periodo_fim DESC, id DESC) AS n
         FROM importacao WHERE conta_id = ?1)
       SELECT u.competencia, u.periodo_fim AS periodoFim, u.saldo_final_arquivo AS saldoExtrato,
              (SELECT COALESCE(SUM(valor_centavos),0) FROM lancamento WHERE conta_id = ?1 AND data <= u.periodo_fim) AS saldoCalculado,
              (SELECT COUNT(*) FROM linha_extrato WHERE status = 'A_CLASSIFICAR' AND substr(data,1,7) = u.competencia) AS pendentes,
              (SELECT COUNT(*) FROM linha_extrato WHERE status = 'IGNORADA' AND substr(data,1,7) = u.competencia) AS ignoradas
       FROM ultima u WHERE u.n = 1 AND (?2 IS NULL OR u.competencia = ?2)
       ORDER BY u.competencia`,
    )
    .bind(CONTA.CORRENTE, competencia ?? null)
    .all<{ competencia: string; periodoFim: string; saldoExtrato: number; saldoCalculado: number; pendentes: number; ignoradas: number }>();
  return r.results.map((m) => ({ ...conciliar(m), competencia: m.competencia, periodoFim: m.periodoFim }));
}

/** Mês mais recente com lançamento ou extrato (para abrir a tela de lançamentos). */
export async function ultimoMesComMovimento(db: D1Database, hoje: string = hojeEmBrasilia()): Promise<Competencia | null> {
  // #69: parcelas do cartão a vencer têm data futura; a tela abre no último mês com movimento até hoje.
  const r = await db
    .prepare(
      `SELECT MAX(m) AS m FROM (SELECT MAX(substr(data,1,7)) AS m FROM lancamento WHERE data <= ?1
                               UNION ALL SELECT MAX(substr(periodo_inicio,1,7)) FROM importacao)`,
    )
    .bind(hoje)
    .first<{ m: string | null }>();
  return r?.m ?? null;
}

/** Aviso quando outro pedido (clique duplo, outra aba) já alterou o lançamento. */
export const AVISO_ALTERADO = "Este lançamento foi alterado enquanto você editava. Confira e tente de novo.";

/** Erro da trava lancamento_estorno_unico (migration 0012). */
export function eJaEstornado(e: unknown): boolean {
  return String((e as Error)?.message ?? e).includes("Lançamento já estornado");
}

/**
 * Statements da troca de categoria (e, #68, de tipo) de um lançamento manual: estorno + novo; reembolso,
 * comprovante, justificativa e obra seguem o novo. Data: a original com o mês aberto (inclusive mês reaberto, #67);
 * a de hoje com o mês fechado. Usado na tela do lançamento e no lote (#68).
 */
export async function statementsTrocarCategoria(
  db: D1Database,
  id: number,
  nova: { categoria: string; descricao: string },
  usuarioId: number,
  hoje: string,
): Promise<{ ok: true; stmts: D1PreparedStatement[]; tipo: string } | { ok: false; erro: string }> {
  const dados = await obterLancamento(db, id);
  if (!dados) return { ok: false, erro: "Lançamento não encontrado." };
  const l = dados.lancamento;
  const [categorias, fechado, comp, reemb, parcela] = await db.batch([
    db.prepare("SELECT nome, tipo FROM categoria WHERE ativa = 1"),
    db.prepare("SELECT 1 FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA'").bind(l.data.slice(0, 7)),
    db.prepare("SELECT 1 FROM baixa WHERE lancamento_compensacao_id = ?1").bind(id),
    db.prepare("SELECT 1 FROM reembolso WHERE lancamento_despesa_id = ?1").bind(id),
    db.prepare("SELECT 1 FROM parcela_cartao WHERE lancamento_id = ?1").bind(id),
  ]);
  if (comp!.results.length) return { ok: false, erro: "Este lançamento é o abatimento de uma baixa: desfaça a baixa em Cobranças." };
  // #69/#74: o lançamento fica ligado à compra do cartão; a correção é pela compra (cancelar e lançar de novo).
  if (parcela!.results.length) return { ok: false, erro: "Lançamento de compra no cartão: corrija pela compra (Lançamentos › Cartão): cancele e lance de novo." };
  const plano = planejarTrocaDeCategoria(l, nova, categorias!.results as never, l.categoria, { temReembolso: reemb!.results.length > 0 });
  if (!plano.ok) return plano;
  const data = fechado!.results.length ? hoje : l.data;
  const ehDespesa = plano.tipo === "DESPESA";

  // Sem "se ainda não estornado" de propósito: no clique duplo, a trava lancamento_estorno_unico (0012)
  // recusa o segundo estorno e o D1 desfaz o batch inteiro (nada de comprovante ou auditoria em dobro).
  const stmts = [
    db
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, estorno_de_id, criado_por, unidade_id)
         SELECT conta_id, ?2, tipo, categoria_id, -valor_centavos, substr('Estorno: ' || descricao_publica, 1, 80), 'MANUAL', id, ?3, unidade_id
         FROM lancamento WHERE id = ?1`,
      )
      .bind(id, data, usuarioId),
    db
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, criado_por, unidade_id)
         SELECT conta_id, ?2, ?6, (SELECT id FROM categoria WHERE nome = ?3), valor_centavos, ?4, 'MANUAL', ?5, unidade_id
         FROM lancamento WHERE id = ?1 AND (SELECT COUNT(*) FROM lancamento x WHERE x.estorno_de_id = ?1) = 1
           AND (SELECT MAX(id) FROM lancamento) = (SELECT id FROM lancamento x WHERE x.estorno_de_id = ?1)`,
      )
      .bind(id, data, nova.categoria, plano.descricao, usuarioId, plano.tipo),
    db.prepare("UPDATE reembolso SET lancamento_despesa_id = (SELECT MAX(id) FROM lancamento) WHERE lancamento_despesa_id = ?1").bind(id),
    db
      .prepare(
        `INSERT INTO comprovante (lancamento_id, arquivo_path, content_type, nome_original, enviado_por)
         SELECT (SELECT MAX(id) FROM lancamento), arquivo_path, content_type, nome_original, enviado_por FROM comprovante WHERE lancamento_id = ?1`,
      )
      .bind(id),
    // Justificativa sem comprovante (#54) e obra (#55) são de despesa: só acompanham se continuar despesa.
    ...(ehDespesa
      ? [
          copiarJustificativa(db, id, "(SELECT MAX(id) FROM lancamento WHERE estorno_de_id IS NULL)"),
          copiarVinculoObra(db, id, "(SELECT MAX(id) FROM lancamento WHERE estorno_de_id IS NULL)"),
        ]
      : []),
    auditar(db, {
      usuarioId,
      acao: "RECLASSIFICAR",
      entidade: "lancamento",
      antes: { id, tipo: l.tipo, categoria: l.categoria, descricao: l.descricao, data: l.data },
      depois: { ...nova, tipo: plano.tipo, descricao: plano.descricao, data },
    }),
  ];
  return { ok: true, stmts, tipo: plano.tipo };
}

/** Troca categoria e descrição de um lançamento manual: estorno + novo; reembolso e comprovante seguem o novo. */
export async function trocarCategoria(
  db: D1Database,
  id: number,
  nova: { categoria: string; descricao: string },
  usuarioId: number,
  hoje: string,
): Promise<{ ok: true; novoId: number } | { ok: false; erro: string }> {
  const st = await statementsTrocarCategoria(db, id, nova, usuarioId, hoje);
  if (!st.ok) return st;
  try {
    await db.batch(st.stmts);
  } catch (e) {
    if (eJaEstornado(e)) return { ok: false, erro: AVISO_ALTERADO };
    throw e;
  }
  const novo = await db.prepare("SELECT MAX(id) AS id FROM lancamento WHERE estorno_de_id IS NULL AND criado_por = ?1").bind(usuarioId).first<{ id: number }>();
  return { ok: true, novoId: novo!.id };
}
