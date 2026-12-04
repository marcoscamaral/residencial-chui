import { competenciaAtual, hojeEmBrasilia, type Competencia } from "../domain/calendario";
import { checklistFechamento, rendimentoDaAplicacao, ultimoDiaDoMes, type ItemChecklist } from "../domain/fechamento";
import { competencias } from "../domain/contribuicoes";
import { mesVizinho } from "../domain/lancamentos";
import { auditar } from "./auditoria";
import { despesasSemComprovante } from "./comprovantes";
import { resumirSemComprovante } from "../domain/comprovantes";
import { conciliacoes } from "./lancamentos";
import { relatorioMensal, temProvisorio } from "./relatorio";
import { pdfMensal } from "../pdf/mensal";
import { pdfSemestral } from "../pdf/semestral";
import { relatorioSemestral } from "./relatorio";
import { mesesDoSemestre, semestreDe, semestrePronto, type Semestre } from "../domain/fechamento";
import { garantirContribuicoes } from "./contribuicoes";
import { creditosSemBaixa } from "./baixa";
import { caminhoPdfMensal, caminhoPdfSemestral } from "../domain/reabertura";
import { conciliacaoCartao } from "./cartao";
import type { ConciliacaoCartao } from "../domain/cartao";

export interface MesFechamento {
  competencia: Competencia;
  status: "ABERTA" | "FECHADA";
  fechadaEm: string | null;
  pdf: boolean;
}

/** Meses do sistema, do primeiro movimento até o mês corrente. */
export async function mesesDoSistema(db: D1Database): Promise<MesFechamento[]> {
  const [inicio, fechadas] = await db.batch([
    db.prepare(
      `SELECT MIN(m) AS m FROM (SELECT MIN(substr(data, 1, 7)) AS m FROM lancamento
                               UNION ALL SELECT MIN(substr(periodo_inicio, 1, 7)) FROM importacao)`,
    ),
    db.prepare("SELECT ano_mes, status, datetime(fechada_em, '-3 hours') AS fechada_em, pdf_path FROM competencia"),
  ]);
  const primeiro = (inicio!.results[0] as { m: string | null }).m;
  if (!primeiro) return [];
  const mapa = new Map((fechadas!.results as { ano_mes: string; status: string; fechada_em: string | null; pdf_path: string | null }[]).map((r) => [r.ano_mes, r]));
  return competencias(primeiro, competenciaAtual()).map((c) => {
    const r = mapa.get(c);
    return { competencia: c, status: r?.status === "FECHADA" ? "FECHADA" : "ABERTA", fechadaEm: r?.fechada_em ?? null, pdf: !!r?.pdf_path };
  });
}

export interface PreviaFechamento {
  competencia: Competencia;
  itens: ItemChecklist[];
  pode: boolean;
  saldoAplicacaoCalculado: number;
  saldoAplicacaoAnterior: number;
  movimentoAplicacao: number;
  /** Rendimento do fundo já lançado no mês (mês reaberto, #67). */
  rendimentoLancado: number;
  saldoInicialCorrente: number;
  saldoFinalCorrente: number;
  receitas: number;
  despesas: number;
  emAberto: number;
  abertasDoMes: number;
  /** Créditos de contribuição ainda sem baixa: o PDF sairia com essas casas em aberto. */
  creditosSemBaixa: number;
  /** #69: fatura paga × compras do cartão lançadas no mês (null: sem movimento no cartão). Só avisa, não bloqueia. */
  cartao: ConciliacaoCartao | null;
}

export async function previaFechamento(db: D1Database, c: Competencia, meses: MesFechamento[]): Promise<PreviaFechamento> {
  await garantirContribuicoes(db, competenciaAtual());
  const idx = meses.findIndex((m) => m.competencia === c);
  const anterior = idx > 0 ? meses[idx - 1]! : null;
  const [[conc], sem, rel, creditos, cartao] = await Promise.all([
    conciliacoes(db, c),
    despesasSemComprovante(db, c),
    relatorioMensal(db, c),
    creditosSemBaixa(db),
    conciliacaoCartao(db, c),
  ]);
  const ap = rel.contas.find((k) => k.id === 2)!;
  const check = checklistFechamento({
    competencia: c,
    anteriorFechado: anterior ? anterior.status === "FECHADA" : null,
    pendentes: conc?.pendentes ?? 0,
    semComprovante: resumirSemComprovante(sem),
    extrato: conc ? { periodoFim: conc.periodoFim, saldoExtrato: conc.saldoExtrato, saldoCalculado: conc.saldoCalculado } : null,
  });
  const corrente = rel.contas.find((k) => k.id === 1)!;
  return {
    competencia: c,
    ...check,
    saldoAplicacaoCalculado: ap.final,
    saldoAplicacaoAnterior: ap.inicial,
    movimentoAplicacao: ap.final - ap.inicial - rel.fundo.rendimento,
    rendimentoLancado: rel.fundo.rendimento,
    saldoInicialCorrente: corrente.inicial,
    saldoFinalCorrente: corrente.final,
    receitas: rel.receitas,
    despesas: rel.despesas,
    emAberto: rel.contribuicoes.emAberto,
    abertasDoMes: rel.contribuicoes.total - rel.contribuicoes.pagas,
    creditosSemBaixa: creditos.filter((k) => k.disponivel >= 100).length,
    cartao,
  };
}

/**
 * Rendimento do fundo de reserva lançado no fechamento: no máximo um ativo por mês (data = último dia).
 * Protege contra clique duplo em "Fechar": os dois pedidos calculam o mesmo rendimento, só o primeiro grava.
 * ?1 = último dia do mês, ?2 = rendimento em centavos, ?3 = usuário.
 */
export const SQL_RENDIMENTO_APLICACAO = `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, criado_por)
  SELECT 2, ?1, 'RECEITA', (SELECT id FROM categoria WHERE nome = 'Rendimento da aplicação'), ?2, 'Rendimento do fundo de reserva', 'SISTEMA', ?3
  WHERE NOT EXISTS (
    SELECT 1 FROM lancamento l
    WHERE l.conta_id = 2 AND l.origem = 'SISTEMA' AND l.data = ?1 AND l.estorno_de_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)
  )`;

/**
 * RN09: fecha o mês. 1) lança o rendimento da aplicação informado; 2) gera o PDF; 3) grava saldos,
 * marca o mês como fechado (imutável pelo trigger) e audita.
 */
export async function fecharMes(
  env: { DB: D1Database; ARQUIVOS: R2Bucket },
  c: Competencia,
  saldoAplicacaoInformado: number,
  usuarioId: number,
): Promise<{ ok: true; rendimento: number; semestral: boolean } | { ok: false; erro: string }> {
  const db = env.DB;
  const meses = await mesesDoSistema(db);
  const mes = meses.find((m) => m.competencia === c);
  if (!mes) return { ok: false, erro: "Mês sem movimento." };
  if (mes.status === "FECHADA") return { ok: false, erro: "Este mês já está fechado." };
  const previa = await previaFechamento(db, c, meses);
  if (!previa.pode) return { ok: false, erro: "Ainda há pendências no checklist." };
  if (await temProvisorio(db, c)) return { ok: false, erro: "Há lançamentos a classificar no mês." };

  // #67: mês reaberto já tem linha em `competencia`; o refechamento é a versão seguinte (PDF novo, o anterior fica guardado).
  const existente = await db.prepare("SELECT versao FROM competencia WHERE ano_mes = ?1").bind(c).first<{ versao: number }>();
  const versao = existente ? existente.versao + 1 : 1;

  const fim = ultimoDiaDoMes(c);
  const rendimento = rendimentoDaAplicacao({
    saldoAnterior: previa.saldoAplicacaoAnterior,
    movimentoDoMes: previa.saldoAplicacaoCalculado - previa.saldoAplicacaoAnterior,
    saldoInformado: saldoAplicacaoInformado,
  });
  if (rendimento !== 0) {
    const r = await db.prepare(SQL_RENDIMENTO_APLICACAO).bind(fim, rendimento, usuarioId).run();
    if (!r.meta.changes) {
      if (!existente) {
        return { ok: false, erro: "O rendimento do fundo deste mês já foi lançado (fechamento em andamento?). Atualize a página e confira." };
      }
      // Mês reaberto com saldo da aplicação diferente: estorna o rendimento lançado e grava o valor corrigido.
      const aj = await ajustarRendimento(db, fim, previa.rendimentoLancado, rendimento, usuarioId);
      if (!aj.ok) return aj;
    }
  }

  const hoje = hojeEmBrasilia();
  const rel = await relatorioMensal(db, c);
  const pdf = await pdfMensal(rel, hoje);
  const caminho = caminhoPdfMensal(c, versao);
  await env.ARQUIVOS.put(caminho, pdf, { httpMetadata: { contentType: "application/pdf" } });

  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO competencia (ano_mes, status, fechada_em, fechada_por, pdf_path) VALUES (?1, 'FECHADA', datetime('now'), ?2, ?3)
           ON CONFLICT (ano_mes) DO UPDATE SET status = 'FECHADA', fechada_em = excluded.fechada_em,
             fechada_por = excluded.fechada_por, pdf_path = excluded.pdf_path, versao = competencia.versao + 1`,
        )
        .bind(c, usuarioId, caminho),
      ...rel.contas.map((k) =>
        db
          .prepare("INSERT INTO saldo_fechamento (competencia, conta_id, saldo) VALUES (?1, ?2, ?3) ON CONFLICT DO UPDATE SET saldo = excluded.saldo")
          .bind(c, k.id, k.final),
      ),
      auditar(db, {
        usuarioId,
        acao: "FECHAR_MES",
        entidade: "competencia",
        depois: { competencia: c, versao, saldos: rel.contas.map((k) => ({ conta: k.id, saldo: k.final })), rendimentoAplicacao: rendimento, pdf: caminho },
      }),
    ]);
  } catch (e) {
    // Clique duplo: o outro pedido fechou o mês antes (a trava competencia_nao_reabre recusa este).
    const ja = await db.prepare("SELECT 1 FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA'").bind(c).first();
    if (ja) return { ok: false, erro: "Este mês já foi fechado." };
    throw e;
  }
  // RN10: fechou junho ou dezembro (e o semestre está completo) → gera o relatório semestral.
  const semestre = semestreDe(c);
  let semestral = false;
  if (c.endsWith("-06") || c.endsWith("-12")) {
    const g = await gerarSemestral(env, semestre, usuarioId);
    semestral = g.ok;
  }
  return { ok: true, rendimento, semestral };
}

export interface SemestreSituacao {
  semestre: Semestre;
  fechados: number;
  existentes: number;
  pronto: boolean;
  geradoEm: string | null;
}

export async function semestresDoSistema(db: D1Database, meses: MesFechamento[]): Promise<SemestreSituacao[]> {
  const gerados = await db
    .prepare("SELECT periodo, datetime(gerado_em, '-3 hours') AS gerado_em FROM fechamento_semestral")
    .all<{ periodo: string; gerado_em: string }>();
  const mapa = new Map(gerados.results.map((g) => [g.periodo, g.gerado_em]));
  const semestres = [...new Set(meses.map((m) => semestreDe(m.competencia)))];
  return semestres.map((s) => {
    const doSemestre = meses.filter((m) => mesesDoSemestre(s).includes(m.competencia));
    return {
      semestre: s,
      fechados: doSemestre.filter((m) => m.status === "FECHADA").length,
      existentes: doSemestre.length,
      pronto: semestrePronto(s, meses),
      geradoEm: mapa.get(s) ?? null,
    };
  });
}

/** RN10: gera o PDF do semestre com todos os meses fechados (uma vez; de novo só depois de reaberto, #67). */
export async function gerarSemestral(
  env: { DB: D1Database; ARQUIVOS: R2Bucket },
  semestre: Semestre,
  usuarioId: number,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const db = env.DB;
  const meses = await mesesDoSistema(db);
  if (!semestrePronto(semestre, meses)) return { ok: false, erro: "Feche antes todos os meses do semestre." };
  const ja = await db.prepare("SELECT 1 FROM fechamento_semestral WHERE periodo = ?1").bind(semestre).first();
  if (ja) return { ok: false, erro: "O relatório deste semestre já foi gerado." };
  const competencias = meses.map((m) => m.competencia).filter((c) => mesesDoSemestre(semestre).includes(c));
  const rel = await relatorioSemestral(db, semestre, competencias);
  const pdf = await pdfSemestral(rel, hojeEmBrasilia());
  // #67: semestre reaberto gera um PDF novo; o anterior continua guardado.
  const reaberturas = await db.prepare("SELECT COUNT(*) AS n FROM reabertura_semestre WHERE periodo = ?1").bind(semestre).first<{ n: number }>();
  const caminho = caminhoPdfSemestral(semestre, (reaberturas?.n ?? 0) + 1);
  await env.ARQUIVOS.put(caminho, pdf, { httpMetadata: { contentType: "application/pdf" } });
  await db.batch([
    db.prepare("INSERT INTO fechamento_semestral (periodo, gerado_por, pdf_path) VALUES (?1, ?2, ?3)").bind(semestre, usuarioId, caminho),
    auditar(db, { usuarioId, acao: "FECHAR_SEMESTRE", entidade: "fechamento_semestral", depois: { semestre, meses: competencias, pdf: caminho } }),
  ]);
  return { ok: true };
}

export async function pdfDoSemestre(env: { DB: D1Database; ARQUIVOS: R2Bucket }, semestre: string) {
  const r = await env.DB.prepare("SELECT pdf_path FROM fechamento_semestral WHERE periodo = ?1").bind(semestre).first<{ pdf_path: string }>();
  return r ? env.ARQUIVOS.get(r.pdf_path) : null;
}

/** Próximo mês a fechar: o primeiro aberto (fechamento é em sequência). */
export function proximoAFechar(meses: MesFechamento[]): Competencia | undefined {
  return meses.find((m) => m.status === "ABERTA")?.competencia;
}

export async function pdfDoMes(env: { DB: D1Database; ARQUIVOS: R2Bucket }, c: Competencia) {
  const r = await env.DB.prepare("SELECT pdf_path FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA'").bind(c).first<{ pdf_path: string | null }>();
  return r?.pdf_path ? env.ARQUIVOS.get(r.pdf_path) : null;
}

/**
 * #67: refechamento de mês reaberto com outro saldo da aplicação. O rendimento já lançado no último dia
 * é estornado e o valor corrigido (lançado + diferença) entra no lugar. Clique duplo: a trava
 * lancamento_estorno_unico (0012) recusa o segundo estorno e o batch inteiro é desfeito.
 */
async function ajustarRendimento(
  db: D1Database,
  fim: string,
  lancado: number,
  diferenca: number,
  usuarioId: number,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const atual = await db
    .prepare(
      `SELECT id, valor_centavos AS valor FROM lancamento l
       WHERE l.conta_id = 2 AND l.origem = 'SISTEMA' AND l.data = ?1 AND l.estorno_de_id IS NULL AND l.valor_centavos = ?2
         AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)`,
    )
    .bind(fim, lancado)
    .first<{ id: number; valor: number }>();
  if (!atual) return { ok: false, erro: "O rendimento do fundo deste mês mudou enquanto você fechava. Atualize a página e confira." };
  // Valor esperado (o que a prévia somou): num clique duplo, o segundo pedido não acha o mesmo lançamento e para aqui.
  const novo = atual.valor + diferenca;
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, estorno_de_id, criado_por)
           SELECT conta_id, data, tipo, categoria_id, -valor_centavos, 'Estorno: rendimento corrigido na reabertura do mês', 'SISTEMA', id, ?2
           FROM lancamento WHERE id = ?1`,
        )
        .bind(atual.id, usuarioId),
      ...(novo !== 0 ? [db.prepare(SQL_RENDIMENTO_APLICACAO).bind(fim, novo, usuarioId)] : []),
      auditar(db, {
        usuarioId,
        acao: "CORRIGIR_RENDIMENTO",
        entidade: "lancamento",
        antes: { lancamento: atual.id, valor: atual.valor },
        depois: { data: fim, valor: novo },
      }),
    ]);
  } catch (e) {
    if (String(e).includes("estornado")) return { ok: false, erro: "Este mês já foi fechado. Atualize a página." };
    throw e;
  }
  return { ok: true };
}

export { mesVizinho };
