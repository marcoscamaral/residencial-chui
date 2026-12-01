import { auditar } from "./auditoria";

export interface CategoriaCadastro {
  id: number;
  nome: string;
  tipo: "RECEITA" | "DESPESA" | "MOVIMENTACAO";
  exige_comprovante: number;
  ativa: number;
  usos: number;
}

export async function listarTodas(db: D1Database): Promise<CategoriaCadastro[]> {
  const r = await db
    .prepare(
      `SELECT c.id, c.nome, c.tipo, c.exige_comprovante, c.ativa,
              (SELECT COUNT(*) FROM lancamento l WHERE l.categoria_id = c.id AND l.estorno_de_id IS NULL) AS usos
       FROM categoria c ORDER BY c.tipo, c.ativa DESC, c.nome`,
    )
    .all<CategoriaCadastro>();
  return r.results;
}

export async function incluirCategoria(
  db: D1Database,
  c: { nome: string; tipo: string; exigeComprovante: boolean },
  usuarioId: number,
): Promise<void> {
  await db.batch([
    db.prepare("INSERT INTO categoria (nome, tipo, exige_comprovante) VALUES (?1, ?2, ?3)").bind(c.nome, c.tipo, c.exigeComprovante ? 1 : 0),
    auditar(db, { usuarioId, acao: "INCLUIR", entidade: "categoria", depois: c }),
  ]);
}

export async function atualizarCategoria(
  db: D1Database,
  id: number,
  c: { nome: string; exigeComprovante: boolean; ativa: boolean },
  antes: CategoriaCadastro,
  usuarioId: number,
): Promise<void> {
  await db.batch([
    db
      .prepare("UPDATE categoria SET nome = ?2, exige_comprovante = ?3, ativa = ?4 WHERE id = ?1")
      .bind(id, c.nome, c.exigeComprovante ? 1 : 0, c.ativa ? 1 : 0),
    auditar(db, { usuarioId, acao: "ALTERAR", entidade: "categoria", antes, depois: { id, ...c } }),
  ]);
}
