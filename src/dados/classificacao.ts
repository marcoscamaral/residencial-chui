import { planejarClassificacao, TIPOS_COMPROVANTE, type Classificacao } from "../domain/classificacao";
import { auditar } from "./auditoria";
import { listarCategorias } from "./categorias";

export interface LinhaExtrato {
  id: number;
  data: string;
  valor: number;
  memo: string;
  status: "A_CLASSIFICAR" | "CLASSIFICADA" | "IGNORADA";
}

export async function listarPendentes(db: D1Database, limite = 200): Promise<LinhaExtrato[]> {
  const r = await db
    .prepare("SELECT id, data, valor, memo, status FROM linha_extrato WHERE status = 'A_CLASSIFICAR' ORDER BY data, id LIMIT ?1")
    .bind(limite)
    .all<LinhaExtrato>();
  return r.results;
}

export async function obterLinha(db: D1Database, id: number): Promise<LinhaExtrato | null> {
  return db.prepare("SELECT id, data, valor, memo, status FROM linha_extrato WHERE id = ?1").bind(id).first<LinhaExtrato>();
}

export async function proximaPendente(db: D1Database, depoisDe: { data: string; id: number }): Promise<number | null> {
  const r = await db
    .prepare(
      `SELECT id FROM linha_extrato WHERE status = 'A_CLASSIFICAR'
       ORDER BY (data > ?1 OR (data = ?1 AND id > ?2)) DESC, data, id LIMIT 1`,
    )
    .bind(depoisDe.data, depoisDe.id)
    .first<{ id: number }>();
  return r?.id ?? null;
}

export interface ArquivoComprovante {
  nome: string;
  type: string;
  bytes: ArrayBuffer;
}

/**
 * Grava a classificação: lançamentos + status da linha + comprovante + auditoria, num só batch.
 * Os INSERTs só acontecem se a linha ainda estiver A_CLASSIFICAR (evita classificar duas vezes).
 */
export async function classificarLinha(
  env: { DB: D1Database; ARQUIVOS: R2Bucket },
  linhaId: number,
  c: Classificacao,
  usuarioId: number,
  comprovante?: ArquivoComprovante,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const db = env.DB;
  const linha = await obterLinha(db, linhaId);
  if (!linha) return { ok: false, erro: "Linha não encontrada." };
  if (linha.status !== "A_CLASSIFICAR") return { ok: false, erro: "Esta linha já foi classificada." };

  const plano = planejarClassificacao(linha, c, await listarCategorias(db));
  if (!plano.ok) return plano;

  const pendente = "EXISTS (SELECT 1 FROM linha_extrato WHERE id = ?9 AND status = 'A_CLASSIFICAR')";
  const stmts: D1PreparedStatement[] = plano.valor.map((l) =>
    db
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, linha_extrato_id, criado_por, unidade_id)
         SELECT ?1, ?2, ?3, (SELECT id FROM categoria WHERE nome = ?4), ?5, ?6, 'OFX', ?9, ?7, ?8
         WHERE ${pendente}`,
      )
      .bind(l.conta, l.data, l.tipo, l.categoria, l.valor, l.descricao, usuarioId, l.unidadeId, linhaId),
  );

  if (comprovante && c.tipo === "DESPESA") {
    const ext = TIPOS_COMPROVANTE[comprovante.type] ?? "bin";
    const caminho = `comprovantes/${linha.data.slice(0, 7)}/linha-${linhaId}-${crypto.randomUUID()}.${ext}`;
    await env.ARQUIVOS.put(caminho, comprovante.bytes, { httpMetadata: { contentType: comprovante.type } });
    stmts.push(
      db
        .prepare(
          `INSERT INTO comprovante (lancamento_id, arquivo_path, content_type, nome_original, enviado_por)
           SELECT id, ?2, ?3, ?4, ?5 FROM lancamento WHERE linha_extrato_id = ?1 AND conta_id = 1 AND estorno_de_id IS NULL
           ORDER BY id DESC LIMIT 1`,
        )
        .bind(linhaId, caminho, comprovante.type, comprovante.nome.slice(0, 120), usuarioId),
    );
  }

  stmts.push(
    c.tipo === "IGNORAR"
      ? db
          .prepare("UPDATE linha_extrato SET status = 'IGNORADA', motivo_ignorada = ?2 WHERE id = ?1 AND status = 'A_CLASSIFICAR'")
          .bind(linhaId, c.motivo.trim().slice(0, 200))
      : db.prepare("UPDATE linha_extrato SET status = 'CLASSIFICADA' WHERE id = ?1 AND status = 'A_CLASSIFICAR'").bind(linhaId),
    auditar(db, {
      usuarioId,
      acao: c.tipo === "IGNORAR" ? "IGNORAR" : "CLASSIFICAR",
      entidade: "linha_extrato",
      depois: { linha: linhaId, classificacao: c, lancamentos: plano.valor },
    }),
  );

  await db.batch(stmts);
  return { ok: true };
}

export async function obterComprovante(db: D1Database, lancamentoId: number) {
  return db
    .prepare("SELECT arquivo_path, content_type, nome_original FROM comprovante WHERE lancamento_id = ?1")
    .bind(lancamentoId)
    .first<{ arquivo_path: string; content_type: string; nome_original: string | null }>();
}
