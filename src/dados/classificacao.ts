import {
  planejarClassificacao,
  TIPOS_COMPROVANTE,
  type CategoriaRef,
  type Classificacao,
  type LancamentoPlanejado,
} from "../domain/classificacao";
import { conflitoPagador } from "../domain/cadastro";
import {
  MEMO_DEBITO_EM_CONTA,
  pagadorAprendido,
  regraAprendida,
  sugerir,
  type ContextoSugestao,
  type Sugestao,
} from "../domain/sugestao";
import { alocarPagamento } from "../domain/reembolsos";
import { auditar } from "./auditoria";
import { listarCategorias } from "./categorias";
import { reembolsosAbertos, recalcularReembolsos } from "./reembolsos";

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

/** Tudo o que o sistema precisa para sugerir (poucas consultas, reaproveitadas na fila inteira). */
export async function carregarContexto(db: D1Database): Promise<ContextoSugestao> {
  const abertos = reembolsosAbertos(db);
  const [pagadores, regras, debitos] = await db.batch([
    db.prepare("SELECT unidade_id AS unidadeId, nome_no_extrato AS nome, doc_mascarado AS documento FROM pagador"),
    db.prepare(
      `SELECT r.padrao_memo AS nome, r.doc_mascarado AS documento, r.tipo, c.nome AS categoria,
              COALESCE(r.descricao_publica, c.nome) AS descricao
       FROM regra_classificacao r JOIN categoria c ON c.id = r.categoria_id
       WHERE r.tipo <> 'CONTRIBUICAO' ORDER BY r.id`,
    ),
    db
      .prepare(
        `SELECT l.valor_centavos AS valor, c.nome AS categoria, l.descricao_publica AS descricao
         FROM lancamento l
         JOIN linha_extrato e ON e.id = l.linha_extrato_id
         JOIN categoria c ON c.id = l.categoria_id
         WHERE e.memo = ?1 AND l.tipo = 'DESPESA' AND l.estorno_de_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)
         ORDER BY l.data, l.id`,
      )
      .bind(MEMO_DEBITO_EM_CONTA),
  ]);
  return {
    pagadores: pagadores!.results as unknown as ContextoSugestao["pagadores"],
    regras: regras!.results as unknown as ContextoSugestao["regras"],
    debitosEmConta: debitos!.results as unknown as ContextoSugestao["debitosEmConta"],
    reembolsosAbertos: await abertos,
  };
}

export function sugestaoPara(linha: LinhaExtrato, ctx: ContextoSugestao): Sugestao | undefined {
  return sugerir(linha, ctx);
}

/**
 * Statements de uma classificação: lançamentos (só se a linha ainda estiver pendente), status da linha,
 * aprendizado (regra do favorecido ou pagador da casa) e auditoria.
 * `ctx` é atualizado em memória com o que foi aprendido, para a próxima linha do mesmo lote.
 */
function statementsClassificacao(
  db: D1Database,
  linha: LinhaExtrato,
  c: Classificacao,
  plano: LancamentoPlanejado[],
  usuarioId: number,
  ctx: ContextoSugestao,
  aprenderPagador: boolean,
): { stmts: D1PreparedStatement[]; aprendeu?: string } | { erro: string } {
  // Pagamento de reembolso: abate os reembolsos em aberto da casa (RN06).
  let pagamentos: { reembolsoId: number; valor: number }[] = [];
  if (c.tipo === "REEMBOLSO") {
    const abertos = (ctx.reembolsosAbertos ?? []).filter((r) => r.unidadeId === c.unidadeId);
    const aloc = alocarPagamento(linha.valor, abertos);
    if (!aloc.ok) return { erro: aloc.erro };
    pagamentos = aloc.pagamentos;
    for (const p of pagamentos) {
      const r = abertos.find((x) => x.id === p.reembolsoId)!;
      r.saldo -= p.valor;
    }
    ctx.reembolsosAbertos = (ctx.reembolsosAbertos ?? []).filter((r) => r.saldo > 0);
  }

  const pendente = "EXISTS (SELECT 1 FROM linha_extrato WHERE id = ?9 AND status = 'A_CLASSIFICAR')";
  const stmts: D1PreparedStatement[] = plano.map((l) =>
    db
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, linha_extrato_id, criado_por, unidade_id)
         SELECT ?1, ?2, ?3, (SELECT id FROM categoria WHERE nome = ?4), ?5, ?6, 'OFX', ?9, ?7, ?8
         WHERE ${pendente}`,
      )
      .bind(l.conta, l.data, l.tipo, l.categoria, l.valor, l.descricao, usuarioId, l.unidadeId, linha.id),
  );

  for (const p of pagamentos) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO reembolso_pagamento (reembolso_id, lancamento_id, valor_centavos)
           SELECT ?1, l.id, ?2 FROM lancamento l
           WHERE l.linha_extrato_id = ?3 AND l.conta_id = 1 AND l.estorno_de_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)
             AND NOT EXISTS (SELECT 1 FROM reembolso_pagamento rp WHERE rp.lancamento_id = l.id AND rp.reembolso_id = ?1)
           ORDER BY l.id DESC LIMIT 1`,
        )
        .bind(p.reembolsoId, p.valor, linha.id),
    );
  }
  if (c.tipo === "REEMBOLSO") stmts.push(recalcularReembolsos(db, c.unidadeId));

  stmts.push(
    c.tipo === "IGNORAR"
      ? db
          .prepare("UPDATE linha_extrato SET status = 'IGNORADA', motivo_ignorada = ?2 WHERE id = ?1 AND status = 'A_CLASSIFICAR'")
          .bind(linha.id, c.motivo.trim().slice(0, 200))
      : db.prepare("UPDATE linha_extrato SET status = 'CLASSIFICADA' WHERE id = ?1 AND status = 'A_CLASSIFICAR'").bind(linha.id),
    auditar(db, {
      usuarioId,
      acao: c.tipo === "IGNORAR" ? "IGNORAR" : "CLASSIFICAR",
      entidade: "linha_extrato",
      depois: { linha: linha.id, classificacao: c, lancamentos: plano, ...(pagamentos.length ? { reembolsos: pagamentos } : {}) },
    }),
  );

  let aprendeu: string | undefined;
  const regra = plano[0] ? regraAprendida(linha.memo, c, plano[0].descricao) : undefined;
  if (regra) {
    stmts.push(
      db.prepare("DELETE FROM regra_classificacao WHERE padrao_memo IS ?1 AND doc_mascarado IS ?2").bind(regra.nome, regra.documento),
      db
        .prepare(
          `INSERT INTO regra_classificacao (padrao_memo, doc_mascarado, tipo, categoria_id, descricao_publica)
           VALUES (?1, ?2, ?3, (SELECT id FROM categoria WHERE nome = ?4), ?5)`,
        )
        .bind(regra.nome, regra.documento, regra.tipo, regra.categoria, regra.descricao),
    );
    ctx.regras = ctx.regras.filter((r) => !(r.nome === regra.nome && r.documento === regra.documento)).concat(regra);
  }

  const pagador = aprenderPagador ? pagadorAprendido(linha.memo, c) : undefined;
  if (pagador && !conflitoPagador(pagador.unidadeId, pagador, ctx.pagadores)) {
    stmts.push(
      db
        .prepare("INSERT INTO pagador (unidade_id, nome_no_extrato, doc_mascarado) VALUES (?1, ?2, ?3)")
        .bind(pagador.unidadeId, pagador.nome, pagador.documento),
      auditar(db, { usuarioId, acao: "INCLUIR", entidade: "pagador", depois: { ...pagador, origem: "classificação" } }),
    );
    ctx.pagadores = ctx.pagadores.concat(pagador);
    aprendeu = `Pagador cadastrado na Casa ${pagador.unidadeId}.`;
  }
  return { stmts, aprendeu };
}

/** Classifica uma linha (tela da linha). Grava tudo num só batch. */
export async function classificarLinha(
  env: { DB: D1Database; ARQUIVOS: R2Bucket },
  linhaId: number,
  c: Classificacao,
  usuarioId: number,
  opcoes: { comprovante?: ArquivoComprovante; aprenderPagador?: boolean } = {},
): Promise<{ ok: true; aprendeu?: string } | { ok: false; erro: string }> {
  const db = env.DB;
  const linha = await obterLinha(db, linhaId);
  if (!linha) return { ok: false, erro: "Linha não encontrada." };
  if (linha.status !== "A_CLASSIFICAR") return { ok: false, erro: "Esta linha já foi classificada." };

  const plano = planejarClassificacao(linha, c, await listarCategorias(db));
  if (!plano.ok) return plano;

  const ctx = await carregarContexto(db);
  const st = statementsClassificacao(db, linha, c, plano.valor, usuarioId, ctx, opcoes.aprenderPagador ?? true);
  if ("erro" in st) return { ok: false, erro: st.erro };
  const { stmts, aprendeu } = st;

  const comprovante = opcoes.comprovante;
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

  await db.batch(stmts);
  return aprendeu ? { ok: true, aprendeu } : { ok: true };
}

export const TAMANHO_MAXIMO_LOTE = 50;

/**
 * Confirma as sugestões das linhas marcadas. A sugestão é recalculada aqui (o formulário só manda os ids),
 * e tudo vai num único batch.
 */
export async function confirmarSugestoes(
  db: D1Database,
  ids: number[],
  usuarioId: number,
): Promise<{ confirmadas: number; semSugestao: number }> {
  const unicos = [...new Set(ids)].slice(0, TAMANHO_MAXIMO_LOTE);
  if (!unicos.length) return { confirmadas: 0, semSugestao: 0 };
  const [linhas, categorias, ctx] = await Promise.all([
    db
      .prepare(
        `SELECT id, data, valor, memo, status FROM linha_extrato
         WHERE status = 'A_CLASSIFICAR' AND id IN (SELECT value FROM json_each(?1)) ORDER BY data, id`,
      )
      .bind(JSON.stringify(unicos))
      .all<LinhaExtrato>(),
    listarCategorias(db) as Promise<CategoriaRef[]>,
    carregarContexto(db),
  ]);

  const stmts: D1PreparedStatement[] = [];
  let confirmadas = 0;
  for (const linha of linhas.results) {
    const c = sugerir(linha, ctx)?.classificacao;
    const plano = c ? planejarClassificacao(linha, c, categorias) : undefined;
    if (!c || !plano?.ok) continue;
    const st = statementsClassificacao(db, linha, c, plano.valor, usuarioId, ctx, true);
    if ("erro" in st) continue;
    stmts.push(...st.stmts);
    confirmadas++;
  }
  if (stmts.length) await db.batch(stmts);
  return { confirmadas, semSugestao: unicos.length - confirmadas };
}

export async function obterComprovante(db: D1Database, lancamentoId: number) {
  return db
    .prepare("SELECT arquivo_path, content_type, nome_original FROM comprovante WHERE lancamento_id = ?1")
    .bind(lancamentoId)
    .first<{ arquivo_path: string; content_type: string; nome_original: string | null }>();
}
