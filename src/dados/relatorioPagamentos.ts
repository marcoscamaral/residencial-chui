import { montarRelatorioPagamentos, periodoDoRelatorio, type ContribuicaoMes, type FiltroPeriodo, type RelatorioPagamentos } from "../domain/relatorioPagamentos";
import { auditar } from "./auditoria";
import { creditosSemBaixa } from "./baixa";
import { reembolsosAbertos } from "./reembolsos";

const CASAS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/**
 * #56: relatório executivo de pagamentos por casa. SÓ O SÍNDICO: tem nomes de responsáveis e atrasos.
 * Nenhuma rota, API ou PDF do morador usa esta função; ela não entra na publicação da prestação de contas.
 * Cada geração grava auditoria (quem gerou e quando).
 */
export async function gerarRelatorioPagamentos(
  db: D1Database,
  p: { hoje: string; filtro: FiltroPeriodo; soComPendencia: boolean; usuarioId: number; formato: "TELA" | "PDF" | "CSV" },
): Promise<RelatorioPagamentos | { erro: string }> {
  const inicio = await db.prepare("SELECT MIN(competencia) AS c FROM contribuicao").first<{ c: string | null }>();
  const periodo = periodoDoRelatorio({ hoje: p.hoje, inicioSistema: inicio?.c ?? null, filtro: p.filtro });
  if ("erro" in periodo) return periodo;

  const [contrib, pagadores, moradores] = await db.batch([
    db
      .prepare(
        `SELECT c.unidade_id AS unidadeId, c.competencia, c.valor_centavos AS valor,
                c.valor_centavos - COALESCE((SELECT SUM(q.valor_centavos) FROM quitacao q
                                             WHERE q.unidade_id = c.unidade_id AND q.competencia = c.competencia), 0) AS devido,
                EXISTS (SELECT 1 FROM quitacao q WHERE q.unidade_id = c.unidade_id AND q.competencia = c.competencia AND q.reembolso_id IS NOT NULL) AS porReembolso
         FROM contribuicao c WHERE c.competencia BETWEEN ?1 AND ?2`,
      )
      .bind(periodo.de, periodo.ate),
    db.prepare("SELECT unidade_id AS unidadeId, nome_no_extrato AS nome FROM pagador ORDER BY nome_no_extrato"),
    db.prepare("SELECT unidade_id AS unidadeId, nome FROM usuario WHERE ativo = 1 AND unidade_id IS NOT NULL ORDER BY nome"),
  ]);
  const [reembolsos, creditos] = await Promise.all([reembolsosAbertos(db), creditosSemBaixa(db)]);

  // Responsáveis: os pagadores da casa; sem pagador, os moradores ativos.
  const responsaveis = new Map<number, string[]>();
  for (const u of CASAS) {
    const pg = (pagadores!.results as { unidadeId: number; nome: string }[]).filter((x) => x.unidadeId === u).map((x) => x.nome);
    const mo = (moradores!.results as { unidadeId: number; nome: string }[]).filter((x) => x.unidadeId === u).map((x) => x.nome);
    responsaveis.set(u, pg.length ? pg : mo);
  }

  const rel = montarRelatorioPagamentos({
    de: periodo.de,
    ate: periodo.ate,
    casas: CASAS,
    contribuicoes: (contrib!.results as (Omit<ContribuicaoMes, "porReembolso"> & { porReembolso: number })[]).map((c) => ({ ...c, porReembolso: !!c.porReembolso })),
    responsaveis,
    reembolsos,
    creditos,
    soComPendencia: p.soComPendencia,
  });
  await auditar(db, {
    usuarioId: p.usuarioId,
    acao: "GERAR_RELATORIO_PAGAMENTOS",
    entidade: "relatorio",
    depois: { formato: p.formato, de: rel.de, ate: rel.ate, soComPendencia: p.soComPendencia },
  }).run();
  return rel;
}
