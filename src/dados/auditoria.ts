/**
 * Registro de auditoria (somente inserção, garantido por trigger).
 * Devolve o statement para ir no mesmo db.batch() da alteração: grava os dois ou nenhum.
 */
export function auditar(
  db: D1Database,
  registro: { usuarioId: number | null; acao: string; entidade: string; antes?: unknown; depois?: unknown },
): D1PreparedStatement {
  return db
    .prepare("INSERT INTO auditoria (usuario_id, acao, entidade, antes, depois) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(
      registro.usuarioId,
      registro.acao,
      registro.entidade,
      registro.antes === undefined ? null : JSON.stringify(registro.antes),
      registro.depois === undefined ? null : JSON.stringify(registro.depois),
    );
}
