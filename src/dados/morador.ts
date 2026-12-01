import type { Competencia } from "../domain/calendario";
import { ultimoDiaDoMes } from "../domain/fechamento";
import { auditar } from "./auditoria";
import { relatorioMensal } from "./relatorio";

/**
 * Tudo o que o morador pode ver. Regras (privacidade):
 * - só meses FECHADOS e PUBLICADOS (RN14);
 * - nunca MEMO, pagador, casa de outra pessoa ou contribuição linha a linha;
 * - contribuições só em quantidade ("8 de 9") e inadimplência só em valor total.
 */
export interface MesPublicado {
  competencia: Competencia;
  fechadaEm: string;
  receitas: number;
  despesas: number;
  resultado: number;
  emAberto: number;
  pagas: number;
  total: number;
  saldoCorrente: number;
  saldoFundo: number;
}

export async function mesesPublicados(db: D1Database): Promise<Competencia[]> {
  const r = await db
    .prepare("SELECT ano_mes FROM competencia WHERE status = 'FECHADA' AND publicada_em IS NOT NULL ORDER BY ano_mes DESC")
    .all<{ ano_mes: string }>();
  return r.results.map((x) => x.ano_mes);
}

export async function publicado(db: D1Database, c: Competencia): Promise<boolean> {
  return !!(await db.prepare("SELECT 1 FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA' AND publicada_em IS NOT NULL").bind(c).first());
}

/** Resumo de um mês publicado (saldos da foto do fechamento). */
export async function resumoPublicado(db: D1Database, c: Competencia): Promise<MesPublicado> {
  const [rel, saldos] = await Promise.all([
    relatorioMensal(db, c),
    db
      .prepare(
        `SELECT conta_id, saldo FROM saldo_fechamento WHERE competencia = ?1
         UNION ALL SELECT 0, datetime(fechada_em, '-3 hours') FROM competencia WHERE ano_mes = ?1`,
      )
      .bind(c)
      .all<{ conta_id: number; saldo: number | string }>(),
  ]);
  const s = (id: number) => Number(saldos.results.find((x) => x.conta_id === id)?.saldo ?? 0);
  return {
    competencia: c,
    fechadaEm: String(saldos.results.find((x) => x.conta_id === 0)?.saldo ?? ultimoDiaDoMes(c)),
    receitas: rel.receitas,
    despesas: rel.despesas,
    resultado: rel.resultado,
    emAberto: rel.contribuicoes.emAberto,
    pagas: rel.contribuicoes.pagas,
    total: rel.contribuicoes.total,
    saldoCorrente: s(1),
    saldoFundo: s(2),
  };
}

export async function despesasPorCategoria(db: D1Database, c: Competencia) {
  return (await relatorioMensal(db, c)).despesasPorCategoria;
}

/** Despesas de um mês publicado, com indicação de comprovante (para "Ver comprovantes"). */
export async function despesasPublicadas(db: D1Database, c: Competencia) {
  return (await relatorioMensal(db, c)).listaDespesas;
}

/** Comprovante só de despesa ativa de mês publicado. */
export async function comprovantePublico(db: D1Database, lancamentoId: number) {
  return db
    .prepare(
      `SELECT p.arquivo_path, p.content_type FROM comprovante p JOIN lancamento l ON l.id = p.lancamento_id
       JOIN competencia k ON k.ano_mes = substr(l.data, 1, 7)
       WHERE p.lancamento_id = ?1 AND l.tipo = 'DESPESA' AND k.status = 'FECHADA' AND k.publicada_em IS NOT NULL`,
    )
    .bind(lancamentoId)
    .first<{ arquivo_path: string; content_type: string }>();
}

export async function semestresPublicados(db: D1Database) {
  const r = await db
    .prepare(
      `SELECT s.periodo, datetime(s.gerado_em, '-3 hours') AS gerado_em FROM fechamento_semestral s
       WHERE EXISTS (SELECT 1 FROM competencia k WHERE k.publicada_em IS NOT NULL AND k.status = 'FECHADA'
                     AND k.ano_mes = substr(s.periodo, 1, 4) || CASE substr(s.periodo, 6, 1) WHEN '1' THEN '-06' ELSE '-12' END)
       ORDER BY s.periodo DESC`,
    )
    .all<{ periodo: string; gerado_em: string }>();
  return r.results;
}

/** RN14: o síndico publica os meses fechados até `ate` (inclusive). */
export async function publicarAte(db: D1Database, ate: Competencia, usuarioId: number): Promise<number> {
  const r = await db
    .prepare(
      `UPDATE competencia SET publicada_em = datetime('now'), publicada_por = ?2
       WHERE status = 'FECHADA' AND publicada_em IS NULL AND ano_mes <= ?1`,
    )
    .bind(ate, usuarioId)
    .run();
  const n = r.meta.changes ?? 0;
  if (n) await db.batch([auditar(db, { usuarioId, acao: "PUBLICAR", entidade: "competencia", depois: { ate, meses: n } })]);
  return n;
}
