import { competenciaAtual, hojeEmBrasilia, type Competencia } from "../domain/calendario";
import { checklistFechamento, rendimentoDaAplicacao, ultimoDiaDoMes, type ItemChecklist } from "../domain/fechamento";
import { competencias } from "../domain/contribuicoes";
import { mesVizinho } from "../domain/lancamentos";
import { auditar } from "./auditoria";
import { despesasSemComprovante } from "./comprovantes";
import { conciliacoes } from "./lancamentos";
import { relatorioMensal, temProvisorio } from "./relatorio";
import { pdfMensal } from "../pdf/mensal";
import { garantirContribuicoes } from "./contribuicoes";
import { creditosSemBaixa } from "./baixa";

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
  saldoInicialCorrente: number;
  saldoFinalCorrente: number;
  receitas: number;
  despesas: number;
  emAberto: number;
  abertasDoMes: number;
  /** Créditos de contribuição ainda sem baixa: o PDF sairia com essas casas em aberto. */
  creditosSemBaixa: number;
}

export async function previaFechamento(db: D1Database, c: Competencia, meses: MesFechamento[]): Promise<PreviaFechamento> {
  await garantirContribuicoes(db, competenciaAtual());
  const idx = meses.findIndex((m) => m.competencia === c);
  const anterior = idx > 0 ? meses[idx - 1]! : null;
  const [[conc], sem, rel, creditos] = await Promise.all([
    conciliacoes(db, c),
    despesasSemComprovante(db, c),
    relatorioMensal(db, c),
    creditosSemBaixa(db),
  ]);
  const ap = rel.contas.find((k) => k.id === 2)!;
  const check = checklistFechamento({
    competencia: c,
    anteriorFechado: anterior ? anterior.status === "FECHADA" : null,
    pendentes: conc?.pendentes ?? 0,
    semComprovante: sem.length,
    extrato: conc ? { periodoFim: conc.periodoFim, saldoExtrato: conc.saldoExtrato, saldoCalculado: conc.saldoCalculado } : null,
  });
  const corrente = rel.contas.find((k) => k.id === 1)!;
  return {
    competencia: c,
    ...check,
    saldoAplicacaoCalculado: ap.final,
    saldoAplicacaoAnterior: ap.inicial,
    movimentoAplicacao: ap.final - ap.inicial - rel.fundo.rendimento,
    saldoInicialCorrente: corrente.inicial,
    saldoFinalCorrente: corrente.final,
    receitas: rel.receitas,
    despesas: rel.despesas,
    emAberto: rel.contribuicoes.emAberto,
    abertasDoMes: rel.contribuicoes.total - rel.contribuicoes.pagas,
    creditosSemBaixa: creditos.filter((k) => k.disponivel >= 100).length,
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
): Promise<{ ok: true; rendimento: number } | { ok: false; erro: string }> {
  const db = env.DB;
  const meses = await mesesDoSistema(db);
  const mes = meses.find((m) => m.competencia === c);
  if (!mes) return { ok: false, erro: "Mês sem movimento." };
  if (mes.status === "FECHADA") return { ok: false, erro: "Este mês já está fechado." };
  const previa = await previaFechamento(db, c, meses);
  if (!previa.pode) return { ok: false, erro: "Ainda há pendências no checklist." };
  if (await temProvisorio(db, c)) return { ok: false, erro: "Há lançamentos a classificar no mês." };

  const fim = ultimoDiaDoMes(c);
  const rendimento = rendimentoDaAplicacao({
    saldoAnterior: previa.saldoAplicacaoAnterior,
    movimentoDoMes: previa.saldoAplicacaoCalculado - previa.saldoAplicacaoAnterior,
    saldoInformado: saldoAplicacaoInformado,
  });
  if (rendimento !== 0) {
    const r = await db.prepare(SQL_RENDIMENTO_APLICACAO).bind(fim, rendimento, usuarioId).run();
    if (!r.meta.changes) {
      return { ok: false, erro: "O rendimento do fundo deste mês já foi lançado (fechamento em andamento?). Atualize a página e confira." };
    }
  }

  const hoje = hojeEmBrasilia();
  const rel = await relatorioMensal(db, c);
  const pdf = await pdfMensal(rel, hoje);
  const caminho = `prestacao/mensal/${c}.pdf`;
  await env.ARQUIVOS.put(caminho, pdf, { httpMetadata: { contentType: "application/pdf" } });

  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO competencia (ano_mes, status, fechada_em, fechada_por, pdf_path) VALUES (?1, 'FECHADA', datetime('now'), ?2, ?3)
           ON CONFLICT (ano_mes) DO UPDATE SET status = 'FECHADA', fechada_em = excluded.fechada_em,
             fechada_por = excluded.fechada_por, pdf_path = excluded.pdf_path`,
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
        depois: { competencia: c, saldos: rel.contas.map((k) => ({ conta: k.id, saldo: k.final })), rendimentoAplicacao: rendimento, pdf: caminho },
      }),
    ]);
  } catch (e) {
    // Clique duplo: o outro pedido fechou o mês antes (a trava competencia_nao_reabre recusa este).
    const ja = await db.prepare("SELECT 1 FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA'").bind(c).first();
    if (ja) return { ok: false, erro: "Este mês já foi fechado." };
    throw e;
  }
  return { ok: true, rendimento };
}

/** Próximo mês a fechar: o primeiro aberto (fechamento é em sequência). */
export function proximoAFechar(meses: MesFechamento[]): Competencia | undefined {
  return meses.find((m) => m.status === "ABERTA")?.competencia;
}

export async function pdfDoMes(env: { DB: D1Database; ARQUIVOS: R2Bucket }, c: Competencia) {
  const r = await env.DB.prepare("SELECT pdf_path FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA'").bind(c).first<{ pdf_path: string | null }>();
  return r?.pdf_path ? env.ARQUIVOS.get(r.pdf_path) : null;
}

export { mesVizinho };
