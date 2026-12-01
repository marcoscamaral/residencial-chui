import { auditar } from "./auditoria";
import type { NovoMorador } from "../domain/cadastro";

export interface ResumoCasa {
  id: number;
  identificacao: string;
  moradores: number;
  pagadores: number;
}

export interface Morador {
  id: number;
  nome: string;
  email: string;
  perfil: "SINDICO" | "MORADOR";
  ativo: number;
}

export async function listarCasas(db: D1Database): Promise<ResumoCasa[]> {
  const r = await db
    .prepare(
      `SELECT u.id, u.identificacao,
              (SELECT COUNT(*) FROM usuario m WHERE m.unidade_id = u.id AND m.ativo = 1) AS moradores,
              (SELECT COUNT(*) FROM pagador p WHERE p.unidade_id = u.id) AS pagadores
       FROM unidade u ORDER BY u.id`,
    )
    .all<ResumoCasa>();
  return r.results;
}

export async function obterCasa(db: D1Database, id: number) {
  const [casa, moradores] = await db.batch([
    db.prepare("SELECT id, identificacao FROM unidade WHERE id = ?1").bind(id),
    db
      .prepare("SELECT id, nome, email, perfil, ativo FROM usuario WHERE unidade_id = ?1 ORDER BY ativo DESC, nome")
      .bind(id),
  ]);
  const c = casa!.results[0] as { id: number; identificacao: string } | undefined;
  if (!c) return undefined;
  return { ...c, moradores: moradores!.results as unknown as Morador[] };
}

export type FalhaCadastro = "EMAIL_EXISTENTE";

export async function incluirMorador(
  db: D1Database,
  unidadeId: number,
  m: NovoMorador,
  usuarioId: number,
): Promise<{ ok: true } | { ok: false; motivo: FalhaCadastro }> {
  const existe = await db.prepare("SELECT 1 FROM usuario WHERE lower(email) = ?1").bind(m.email).first();
  if (existe) return { ok: false, motivo: "EMAIL_EXISTENTE" };
  try {
    await db.batch([
      db
        .prepare("INSERT INTO usuario (email, nome, perfil, unidade_id) VALUES (?1, ?2, 'MORADOR', ?3)")
        .bind(m.email, m.nome, unidadeId),
      auditar(db, { usuarioId, acao: "INCLUIR", entidade: "usuario", depois: { ...m, perfil: "MORADOR", unidade_id: unidadeId } }),
    ]);
  } catch (e) {
    // Corrida com outro cadastro do mesmo e-mail: a constraint UNIQUE barra.
    if (String(e).includes("UNIQUE")) return { ok: false, motivo: "EMAIL_EXISTENTE" };
    throw e;
  }
  return { ok: true };
}

/** Ativa ou desativa o acesso de um morador. Devolve a casa dele, para voltar à tela certa. */
export async function alterarAtivo(
  db: D1Database,
  moradorId: number,
  ativo: boolean,
  usuarioId: number,
): Promise<{ unidadeId: number | null } | undefined> {
  const antes = await db
    .prepare("SELECT id, email, nome, unidade_id, ativo FROM usuario WHERE id = ?1")
    .bind(moradorId)
    .first<{ id: number; email: string; nome: string; unidade_id: number | null; ativo: number }>();
  if (!antes) return undefined;
  if (antes.ativo === (ativo ? 1 : 0)) return { unidadeId: antes.unidade_id };
  await db.batch([
    db.prepare("UPDATE usuario SET ativo = ?2 WHERE id = ?1").bind(moradorId, ativo ? 1 : 0),
    auditar(db, {
      usuarioId,
      acao: ativo ? "REATIVAR" : "DESATIVAR",
      entidade: "usuario",
      antes,
      depois: { ...antes, ativo: ativo ? 1 : 0 },
    }),
  ]);
  return { unidadeId: antes.unidade_id };
}
