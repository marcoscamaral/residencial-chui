import { auditar } from "./auditoria";
import { conflitoPagador, type NovoMorador, type NovoPagador, type PagadorExistente } from "../domain/cadastro";
import { mensagemDaTrava, podeDesativar, podeRemoverSindico, podeTornarSindico, type PessoaCadastro } from "../domain/sindicos";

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
  sindico: number;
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
      .prepare("SELECT id, nome, email, sindico, ativo FROM usuario WHERE unidade_id = ?1 ORDER BY ativo DESC, nome")
      .bind(id),
  ]);
  const c = casa!.results[0] as { id: number; identificacao: string } | undefined;
  if (!c) return undefined;
  return { ...c, moradores: moradores!.results as unknown as Morador[] };
}

export type FalhaCadastro = "EMAIL_EXISTENTE";

/** Inclui morador; com `sindico`, já entra como síndico (#53). */
export async function incluirMorador(
  db: D1Database,
  unidadeId: number,
  m: NovoMorador,
  usuarioId: number,
  opcoes: { sindico?: boolean } = {},
): Promise<{ ok: true } | { ok: false; motivo: FalhaCadastro }> {
  const existe = await db.prepare("SELECT 1 FROM usuario WHERE lower(email) = ?1").bind(m.email).first();
  if (existe) return { ok: false, motivo: "EMAIL_EXISTENTE" };
  const sindico = opcoes.sindico ? 1 : 0;
  try {
    const stmts = [
      db
        .prepare("INSERT INTO usuario (email, nome, perfil, unidade_id, sindico) VALUES (?1, ?2, 'MORADOR', ?3, ?4)")
        .bind(m.email, m.nome, unidadeId, sindico),
      auditar(db, { usuarioId, acao: "INCLUIR", entidade: "usuario", depois: { ...m, unidade_id: unidadeId, sindico } }),
    ];
    if (sindico) {
      stmts.push(
        auditar(db, {
          usuarioId,
          acao: "CONCEDER_SINDICO",
          entidade: "usuario",
          antes: { email: m.email, sindico: 0 },
          depois: { email: m.email, nome: m.nome, unidade_id: unidadeId, sindico: 1 },
        }),
      );
    }
    await db.batch(stmts);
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
): Promise<{ unidadeId: number | null; erro?: string } | undefined> {
  const antes = await db
    .prepare("SELECT id, email, nome, unidade_id, ativo, sindico FROM usuario WHERE id = ?1")
    .bind(moradorId)
    .first<{ id: number; email: string; nome: string; unidade_id: number | null; ativo: number; sindico: number }>();
  if (!antes) return undefined;
  if (!ativo) {
    const erro = podeDesativar(pessoa(antes), await pessoas(db));
    if (erro) return { unidadeId: antes.unidade_id, erro };
  }
  if (antes.ativo === (ativo ? 1 : 0)) return { unidadeId: antes.unidade_id };
  const lote = [
    db.prepare("UPDATE usuario SET ativo = ?2 WHERE id = ?1").bind(moradorId, ativo ? 1 : 0),
    auditar(db, {
      usuarioId,
      acao: ativo ? "REATIVAR" : "DESATIVAR",
      entidade: "usuario",
      antes,
      depois: { ...antes, ativo: ativo ? 1 : 0 },
    }),
  ];
  try {
    await db.batch(lote);
  } catch (e) {
    const erro = mensagemDaTrava(e);
    if (erro) return { unidadeId: antes.unidade_id, erro };
    throw e;
  }
  return { unidadeId: antes.unidade_id };
}

// ===== Papel de síndico (#53) =====

type LinhaPessoa = { id: number; nome: string; unidade_id: number | null; ativo: number; sindico: number };
const pessoa = (r: LinhaPessoa): PessoaCadastro => ({ id: r.id, nome: r.nome, unidadeId: r.unidade_id, ativo: !!r.ativo, sindico: !!r.sindico });

async function pessoas(db: D1Database): Promise<PessoaCadastro[]> {
  const r = await db.prepare("SELECT id, nome, unidade_id, ativo, sindico FROM usuario").all<LinhaPessoa>();
  return r.results.map(pessoa);
}

export interface SindicoAtivo {
  id: number;
  nome: string;
  unidadeId: number | null;
}

/** Síndicos ativos (painel do síndico). */
export async function listarSindicos(db: D1Database): Promise<SindicoAtivo[]> {
  const r = await db
    .prepare("SELECT id, nome, unidade_id AS unidadeId FROM usuario WHERE sindico = 1 AND ativo = 1 ORDER BY unidade_id, nome")
    .all<SindicoAtivo>();
  return r.results;
}

/** Síndicos antigos ainda sem casa (cadastrados pelo workflow antes do #53). */
export async function sindicosSemCasa(db: D1Database): Promise<SindicoAtivo[]> {
  const r = await db.prepare("SELECT id, nome, unidade_id AS unidadeId FROM usuario WHERE sindico = 1 AND unidade_id IS NULL ORDER BY nome").all<SindicoAtivo>();
  return r.results;
}

/** Concede (true) ou remove (false) o papel de síndico. Grava auditoria com quem fez, quem recebeu, antes e depois. */
export async function alterarSindico(
  db: D1Database,
  alvoId: number,
  sindico: boolean,
  usuarioId: number,
): Promise<{ ok: true; unidadeId: number | null; nome: string } | { ok: false; erro: string; unidadeId?: number | null }> {
  const todos = await pessoas(db);
  const alvo = todos.find((p) => p.id === alvoId);
  if (!alvo) return { ok: false, erro: "Pessoa não encontrada." };
  const erro = sindico ? podeTornarSindico(alvo) : podeRemoverSindico(alvo, todos);
  if (erro) return { ok: false, erro, unidadeId: alvo.unidadeId };
  try {
    await db.batch([
      db.prepare("UPDATE usuario SET sindico = ?2 WHERE id = ?1").bind(alvoId, sindico ? 1 : 0),
      auditar(db, {
        usuarioId,
        acao: sindico ? "CONCEDER_SINDICO" : "REMOVER_SINDICO",
        entidade: "usuario",
        antes: { id: alvo.id, nome: alvo.nome, unidade_id: alvo.unidadeId, sindico: alvo.sindico ? 1 : 0 },
        depois: { id: alvo.id, nome: alvo.nome, unidade_id: alvo.unidadeId, sindico: sindico ? 1 : 0 },
      }),
    ]);
  } catch (e) {
    const m = mensagemDaTrava(e);
    if (m) return { ok: false, erro: m, unidadeId: alvo.unidadeId };
    throw e;
  }
  return { ok: true, unidadeId: alvo.unidadeId, nome: alvo.nome };
}

/** Vínculo à mão do síndico antigo sem casa (quando a migration 0015 não conseguiu identificar). */
export async function vincularCasa(db: D1Database, alvoId: number, unidadeId: number, usuarioId: number): Promise<{ ok: true } | { ok: false; erro: string }> {
  const alvo = await db.prepare("SELECT id, nome, unidade_id, sindico, perfil FROM usuario WHERE id = ?1").bind(alvoId).first<{ id: number; nome: string; unidade_id: number | null; sindico: number; perfil: string }>();
  if (!alvo) return { ok: false, erro: "Pessoa não encontrada." };
  if (alvo.unidade_id !== null) return { ok: false, erro: `${alvo.nome} já está na Casa ${alvo.unidade_id}.` };
  await db.batch([
    db.prepare("UPDATE usuario SET unidade_id = ?2, perfil = 'MORADOR' WHERE id = ?1 AND unidade_id IS NULL").bind(alvoId, unidadeId),
    auditar(db, {
      usuarioId,
      acao: "VINCULAR_CASA",
      entidade: "usuario",
      antes: { id: alvo.id, unidade_id: null, perfil: alvo.perfil },
      depois: { id: alvo.id, unidade_id: unidadeId, perfil: "MORADOR", sindico: alvo.sindico },
    }),
  ]);
  return { ok: true };
}

// ===== Pagadores (só o síndico vê) =====

export interface Pagador {
  id: number;
  nome: string;
  documento: string | null;
}

export async function listarPagadores(db: D1Database, unidadeId: number): Promise<Pagador[]> {
  const r = await db
    .prepare("SELECT id, nome_no_extrato AS nome, doc_mascarado AS documento FROM pagador WHERE unidade_id = ?1 ORDER BY nome_no_extrato")
    .bind(unidadeId)
    .all<Pagador>();
  return r.results;
}

/** Inclui o pagador se não houver conflito com os já cadastrados; devolve a mensagem de conflito, se houver. */
export async function incluirPagador(
  db: D1Database,
  unidadeId: number,
  p: NovoPagador,
  usuarioId: number,
): Promise<string | undefined> {
  const existentes = await db
    .prepare("SELECT unidade_id AS unidadeId, nome_no_extrato AS nome, doc_mascarado AS documento FROM pagador")
    .all<PagadorExistente>();
  const conflito = conflitoPagador(unidadeId, p, existentes.results);
  if (conflito) return conflito;
  await db.batch([
    db
      .prepare("INSERT INTO pagador (unidade_id, nome_no_extrato, doc_mascarado) VALUES (?1, ?2, ?3)")
      .bind(unidadeId, p.nome, p.documento),
    auditar(db, { usuarioId, acao: "INCLUIR", entidade: "pagador", depois: { ...p, unidade_id: unidadeId } }),
  ]);
  return undefined;
}

export async function removerPagador(db: D1Database, unidadeId: number, pagadorId: number, usuarioId: number): Promise<boolean> {
  const antes = await db
    .prepare("SELECT id, unidade_id, nome_no_extrato, doc_mascarado FROM pagador WHERE id = ?1 AND unidade_id = ?2")
    .bind(pagadorId, unidadeId)
    .first();
  if (!antes) return false;
  await db.batch([
    db.prepare("DELETE FROM pagador WHERE id = ?1").bind(pagadorId),
    auditar(db, { usuarioId, acao: "REMOVER", entidade: "pagador", antes }),
  ]);
  return true;
}
