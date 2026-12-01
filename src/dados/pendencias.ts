import { montarPendencias, type PendenciaCasa } from "../domain/pendencias";
import { creditosSemBaixa } from "./baixa";
import { reembolsosAbertos } from "./reembolsos";
import type { Competencia } from "../domain/calendario";

/** Pendências de todas as casas (ou de uma), até o mês informado. */
export async function pendencias(db: D1Database, ate: Competencia, unidadeId?: number): Promise<PendenciaCasa[]> {
  const [meses, reembolsos, creditos] = await Promise.all([
    db
      .prepare(
        `SELECT c.unidade_id AS unidadeId, c.competencia,
                c.valor_centavos - COALESCE((SELECT SUM(q.valor_centavos) FROM quitacao q
                                             WHERE q.unidade_id = c.unidade_id AND q.competencia = c.competencia), 0) AS devido
         FROM contribuicao c WHERE c.competencia <= ?1 AND (?2 IS NULL OR c.unidade_id = ?2)`,
      )
      .bind(ate, unidadeId ?? null)
      .all<{ unidadeId: number; competencia: string; devido: number }>(),
    reembolsosAbertos(db, unidadeId),
    creditosSemBaixa(db, unidadeId),
  ]);
  const casas = unidadeId ? [unidadeId] : [1, 2, 3, 4, 5, 6, 7, 8, 9];
  return montarPendencias(casas, meses.results, reembolsos, creditos);
}

export interface MesPago {
  competencia: string;
  valor: number;
  status: "EM_ABERTO" | "QUITADA";
  quitadaEm: string | null;
  formas: string | null;
}

/** Histórico da casa, mês a mês, para o extrato entregue ao morador. */
export async function historicoDaCasa(db: D1Database, unidadeId: number, ate: Competencia): Promise<MesPago[]> {
  const r = await db
    .prepare(
      `SELECT c.competencia, c.valor_centavos AS valor, c.status, c.quitada_em AS quitadaEm,
              (SELECT GROUP_CONCAT(CASE WHEN q.lancamento_id IS NOT NULL THEN 'Pix' ELSE 'reembolso' END, ' + ')
               FROM quitacao q WHERE q.unidade_id = c.unidade_id AND q.competencia = c.competencia) AS formas
       FROM contribuicao c WHERE c.unidade_id = ?1 AND c.competencia <= ?2 ORDER BY c.competencia`,
    )
    .bind(unidadeId, ate)
    .all<MesPago>();
  return r.results;
}
