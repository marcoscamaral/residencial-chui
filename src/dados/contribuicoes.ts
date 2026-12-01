import { contribuicoesDevidas, type Vigencia } from "../domain/contribuicoes";
import type { Competencia } from "../domain/calendario";
import { auditar } from "./auditoria";

export async function listarVigencias(db: D1Database): Promise<Vigencia[]> {
  const r = await db
    .prepare("SELECT vigente_desde AS vigenteDesde, valor_centavos AS valor FROM valor_contribuicao ORDER BY vigente_desde")
    .all<Vigencia>();
  return r.results;
}

/**
 * RN01: garante a contribuição de cada casa em cada mês até `ate`, com o valor vigente.
 * Idempotente (INSERT OR IGNORE): roda no agendamento diário e ao abrir o painel/cobranças.
 */
export async function garantirContribuicoes(db: D1Database, ate: Competencia): Promise<number> {
  const devidas = contribuicoesDevidas(ate, await listarVigencias(db));
  if (!devidas.length) return 0;
  const r = await db
    .prepare(
      `INSERT OR IGNORE INTO contribuicao (unidade_id, competencia, valor_centavos)
       SELECT u.id, json_extract(j.value, '$.competencia'), json_extract(j.value, '$.valor')
       FROM unidade u, json_each(?1) j`,
    )
    .bind(JSON.stringify(devidas))
    .run();
  return r.meta.changes ?? 0;
}

/** Grava o reajuste e atualiza meses futuros já gerados que ainda não têm nenhuma baixa. */
export async function registrarReajuste(db: D1Database, v: Vigencia, usuarioId: number): Promise<void> {
  const antes = await db
    .prepare("SELECT vigente_desde, valor_centavos FROM valor_contribuicao WHERE vigente_desde = ?1")
    .bind(v.vigenteDesde)
    .first();
  await db.batch([
    db
      .prepare(
        `INSERT INTO valor_contribuicao (vigente_desde, valor_centavos) VALUES (?1, ?2)
         ON CONFLICT (vigente_desde) DO UPDATE SET valor_centavos = excluded.valor_centavos`,
      )
      .bind(v.vigenteDesde, v.valor),
    db
      .prepare(
        `UPDATE contribuicao SET valor_centavos = ?2
         WHERE competencia >= ?1 AND status = 'EM_ABERTO'
           AND competencia < COALESCE((SELECT MIN(vigente_desde) FROM valor_contribuicao WHERE vigente_desde > ?1), '9999-99')
           AND NOT EXISTS (SELECT 1 FROM quitacao q WHERE q.unidade_id = contribuicao.unidade_id AND q.competencia = contribuicao.competencia)`,
      )
      .bind(v.vigenteDesde, v.valor),
    auditar(db, { usuarioId, acao: "REAJUSTAR", entidade: "valor_contribuicao", antes: antes ?? undefined, depois: v }),
  ]);
}
