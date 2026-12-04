import {
  atualizaProvisorio,
  CONTA,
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
import { hojeEmBrasilia } from "../domain/calendario";
import { auditar } from "./auditoria";
import { copiarJustificativa } from "./comprovantes";
import { copiarVinculoObra } from "./obras";
import { recalcularCasa, statementsDesfazer } from "./baixa";
import { listarCategorias } from "./categorias";
import { reembolsosAbertos, recalcularReembolsos } from "./reembolsos";

export interface LinhaExtrato {
  id: number;
  data: string;
  valor: number;
  memo: string;
  status: "A_CLASSIFICAR" | "CLASSIFICADA" | "IGNORADA";
  versao: string | null;
}

export async function listarPendentes(db: D1Database, limite = 200): Promise<LinhaExtrato[]> {
  const r = await db
    .prepare("SELECT id, data, valor, memo, status, versao FROM linha_extrato WHERE status = 'A_CLASSIFICAR' ORDER BY data, id LIMIT ?1")
    .bind(limite)
    .all<LinhaExtrato>();
  return r.results;
}

export async function obterLinha(db: D1Database, id: number): Promise<LinhaExtrato | null> {
  return db.prepare("SELECT id, data, valor, memo, status, versao FROM linha_extrato WHERE id = ?1").bind(id).first<LinhaExtrato>();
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

export interface ArquivoComprovanteInfo {
  caminho: string;
  type: string;
  nome: string;
}

interface Ativo {
  id: number;
  unidadeId: number | null;
  conta: number;
  categoria: string;
}

/** Lançamentos ativos (não estornados) de uma linha, e o que depende deles (baixas, pagamentos de reembolso). */
async function dependencias(db: D1Database, linhaId: number) {
  const [ativos, baixas, pagamentos] = await db.batch([
    db
      .prepare(
        `SELECT l.id, l.unidade_id AS unidadeId, l.conta_id AS conta, c.nome AS categoria
         FROM lancamento l JOIN categoria c ON c.id = l.categoria_id
         WHERE l.linha_extrato_id = ?1 AND l.estorno_de_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)`,
      )
      .bind(linhaId),
    db
      .prepare(
        `SELECT DISTINCT q.baixa_id AS baixa, q.unidade_id AS unidade FROM quitacao q JOIN lancamento l ON l.id = q.lancamento_id
         WHERE l.linha_extrato_id = ?1`,
      )
      .bind(linhaId),
    db
      .prepare(
        `SELECT p.reembolso_id AS reembolsoId, p.valor_centavos AS valor, r.unidade_id AS unidadeId, ld.data
         FROM reembolso_pagamento p JOIN lancamento l ON l.id = p.lancamento_id
         JOIN reembolso r ON r.id = p.reembolso_id JOIN lancamento ld ON ld.id = r.lancamento_despesa_id
         WHERE l.linha_extrato_id = ?1`,
      )
      .bind(linhaId),
  ]);
  return {
    ativos: ativos!.results as unknown as Ativo[],
    baixas: baixas!.results as unknown as { baixa: number; unidade: number }[],
    pagamentos: pagamentos!.results as unknown as { reembolsoId: number; valor: number; unidadeId: number; data: string }[],
  };
}

export interface OpcoesClassificacao {
  /** Versão da linha que o síndico viu na tela (protege contra clique duplo). */
  versao: string | null;
  aprenderPagador?: boolean;
  /** Data dos lançamentos de correção quando o mês da linha já está fechado (RN08). */
  dataCorrecao?: string;
  comprovante?: ArquivoComprovanteInfo;
  automatica?: boolean;
  /** Contribuição para outra casa: move o pagador cadastrado em outra casa para esta. */
  corrigirPagador?: boolean;
}

/**
 * Define (ou redefine) a classificação de uma linha do extrato, num só batch:
 * 1. troca a versão da linha (só segue se ninguém mudou a linha antes);
 * 2. desfaz o que dependia da classificação anterior (baixas, pagamentos de reembolso);
 * 3. estorna os lançamentos anteriores (nada é apagado);
 * 4. grava os lançamentos novos;
 * 5. aprende (regra do favorecido/remetente/texto, ou pagador da casa) e audita.
 */
export async function statementsDefinir(
  db: D1Database,
  linha: LinhaExtrato & { versao: string | null },
  c: Classificacao,
  plano: LancamentoPlanejado[],
  usuarioId: number | null,
  ctx: ContextoSugestao,
  opcoes: OpcoesClassificacao,
): Promise<{ stmts: D1PreparedStatement[]; aprendeu?: string } | { erro: string }> {
  if ((linha.versao ?? "") !== (opcoes.versao ?? "")) {
    return { erro: "Esta linha foi alterada enquanto você classificava. Confira e tente de novo." };
  }
  const dep = await dependencias(db, linha.id);

  // Pagamento de reembolso: o saldo considera a devolução dos pagamentos desta linha, que serão desfeitos.
  let pagamentos: { reembolsoId: number; valor: number }[] = [];
  if (c.tipo === "REEMBOLSO") {
    const abertos = (ctx.reembolsosAbertos ?? []).filter((r) => r.unidadeId === c.unidadeId).map((r) => ({ ...r }));
    for (const p of dep.pagamentos.filter((x) => x.unidadeId === c.unidadeId)) {
      const r = abertos.find((x) => x.id === p.reembolsoId);
      if (r) r.saldo += p.valor;
      else abertos.push({ id: p.reembolsoId, unidadeId: p.unidadeId, data: p.data, saldo: p.valor });
    }
    const aloc = alocarPagamento(linha.valor, abertos);
    if (!aloc.ok) return { erro: aloc.erro };
    pagamentos = aloc.pagamentos;
    for (const p of pagamentos) abertos.find((x) => x.id === p.reembolsoId)!.saldo -= p.valor;
    ctx.reembolsosAbertos = (ctx.reembolsosAbertos ?? [])
      .filter((r) => r.unidadeId !== c.unidadeId)
      .concat(abertos.filter((r) => r.saldo > 0));
  }

  const token = crypto.randomUUID();
  const vale = "(SELECT versao FROM linha_extrato WHERE id = ?9) = ?10";
  const novoStatus = c.tipo === "A_CLASSIFICAR" ? "A_CLASSIFICAR" : "CLASSIFICADA";
  const stmts: D1PreparedStatement[] = [
    db
      .prepare("UPDATE linha_extrato SET versao = ?1, status = ?2, motivo_ignorada = NULL WHERE id = ?3 AND COALESCE(versao, '') = ?4")
      .bind(token, novoStatus, linha.id, opcoes.versao ?? ""),
  ];

  if (dep.baixas.length) stmts.push(...statementsDesfazer(db, dep.baixas.map((b) => b.baixa)));
  if (dep.pagamentos.length) {
    stmts.push(
      db
        .prepare(
          `DELETE FROM reembolso_pagamento WHERE lancamento_id IN
             (SELECT id FROM lancamento WHERE linha_extrato_id = ?1)`,
        )
        .bind(linha.id),
    );
  }

  // Primeira classificação: o lançamento provisório ("A classificar") vira o definitivo, sem estorno.
  // Já classificado: estorno dos lançamentos anteriores (mesma data, ou data de correção se o mês fechou) + novos.
  const provisorio = atualizaProvisorio(dep.ativos, c, plano, linha, !!opcoes.dataCorrecao);

  let novos = plano;
  if (provisorio) {
    const l = plano[0]!;
    stmts.push(
      db
        .prepare(
          `UPDATE lancamento SET tipo = ?2, categoria_id = (SELECT id FROM categoria WHERE nome = ?3), descricao_publica = ?4,
                  unidade_id = ?5, criado_por = ?6
           WHERE id = ?1 AND ${vale.replace("?9", "?7").replace("?10", "?8")}`,
        )
        .bind(dep.ativos[0]!.id, l.tipo, l.categoria, l.descricao, l.unidadeId, usuarioId, linha.id, token),
    );
    novos = plano.slice(1);
  } else {
    for (const a of dep.ativos) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, estorno_de_id, criado_por, unidade_id)
             SELECT l.conta_id, COALESCE(?2, l.data), l.tipo, l.categoria_id, -l.valor_centavos,
                    substr('Estorno: ' || l.descricao_publica, 1, 80), 'OFX', l.id, ?3, l.unidade_id
             FROM lancamento l WHERE l.id = ?1 AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)
               AND ${vale.replace("?9", "?4").replace("?10", "?5")}`,
          )
          .bind(a.id, opcoes.dataCorrecao ?? null, usuarioId, linha.id, token),
      );
    }
  }

  for (const l of novos) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, linha_extrato_id, criado_por, unidade_id)
           SELECT ?1, ?2, ?3, (SELECT id FROM categoria WHERE nome = ?4), ?5, ?6, 'OFX', ?9, ?7, ?8
           WHERE ${vale}`,
        )
        .bind(l.conta, opcoes.dataCorrecao ?? l.data, l.tipo, l.categoria, l.valor, l.descricao, usuarioId, l.unidadeId, linha.id, token),
    );
  }

  // #54/#55: justificativa de "sem comprovante" e vínculo com obra acompanham a despesa reclassificada (como o comprovante).
  const antigaDespesa = dep.ativos.find((a) => a.conta === CONTA.CORRENTE);
  if (!provisorio && antigaDespesa && c.tipo === "DESPESA") {
    const novo = `(SELECT id FROM lancamento WHERE linha_extrato_id = ${Number(linha.id)} AND conta_id = 1 AND estorno_de_id IS NULL ORDER BY id DESC LIMIT 1)`;
    stmts.push(copiarJustificativa(db, antigaDespesa.id, novo), copiarVinculoObra(db, antigaDespesa.id, novo));
  }

  for (const p of pagamentos) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO reembolso_pagamento (reembolso_id, lancamento_id, valor_centavos)
           SELECT ?1, l.id, ?2 FROM lancamento l
           WHERE l.linha_extrato_id = ?3 AND l.conta_id = 1 AND l.estorno_de_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)
             AND (SELECT versao FROM linha_extrato WHERE id = ?3) = ?4
           ORDER BY l.id DESC LIMIT 1`,
        )
        .bind(p.reembolsoId, p.valor, linha.id, token),
    );
  }

  if (opcoes.comprovante && c.tipo === "DESPESA") {
    stmts.push(
      db
        .prepare(
          `INSERT INTO comprovante (lancamento_id, arquivo_path, content_type, nome_original, enviado_por)
           SELECT id, ?2, ?3, ?4, ?5 FROM lancamento WHERE linha_extrato_id = ?1 AND conta_id = 1 AND estorno_de_id IS NULL
           ORDER BY id DESC LIMIT 1`,
        )
        .bind(linha.id, opcoes.comprovante.caminho, opcoes.comprovante.type, opcoes.comprovante.nome.slice(0, 120), usuarioId),
    );
  }

  // Recalcula as casas e reembolsos afetados (antes e depois).
  const casas = new Set<number>([
    ...dep.ativos.map((a) => a.unidadeId).filter((u): u is number => u !== null),
    ...dep.baixas.map((b) => b.unidade),
    ...dep.pagamentos.map((p) => p.unidadeId),
    ...plano.map((l) => l.unidadeId).filter((u): u is number => u !== null),
  ]);
  for (const u of casas) stmts.push(recalcularCasa(db, u), recalcularReembolsos(db, u));

  // Aprendizado: o sistema lembra na próxima importação.
  let aprendeu: string | undefined;
  const regra = plano[0] ? regraAprendida(linha.memo, c, plano[0].descricao) : undefined;
  if (regra && !opcoes.automatica) {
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
    aprendeu = "O sistema vai lembrar desta classificação.";
  }
  const pagador = (opcoes.aprenderPagador ?? true) || opcoes.corrigirPagador ? pagadorAprendido(linha.memo, c) : undefined;
  if (pagador && opcoes.corrigirPagador) {
    const outros = ctx.pagadores.filter(
      (p) => p.unidadeId !== pagador.unidadeId && (p.documento && pagador.documento ? p.documento === pagador.documento : p.nome === pagador.nome),
    );
    if (outros.length) {
      stmts.push(
        db
          .prepare(
            `DELETE FROM pagador WHERE unidade_id <> ?1
               AND ((?3 IS NOT NULL AND doc_mascarado = ?3) OR (?3 IS NULL AND nome_no_extrato = ?2))`,
          )
          .bind(pagador.unidadeId, pagador.nome, pagador.documento),
        auditar(db, { usuarioId, acao: "MOVER", entidade: "pagador", antes: outros, depois: pagador }),
      );
      ctx.pagadores = ctx.pagadores.filter((p) => !outros.includes(p));
    }
  }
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

  stmts.push(
    auditar(db, {
      usuarioId,
      acao: opcoes.automatica ? "CLASSIFICAR_AUTOMATICO" : provisorio || !dep.ativos.length ? "CLASSIFICAR" : "RECLASSIFICAR",
      entidade: "linha_extrato",
      antes: dep.ativos.length ? { lancamentos: dep.ativos.map((a) => a.id), baixasDesfeitas: dep.baixas.map((b) => b.baixa) } : undefined,
      depois: { linha: linha.id, classificacao: c, lancamentos: plano, ...(pagamentos.length ? { reembolsos: pagamentos } : {}) },
    }),
  );
  return { stmts, aprendeu };
}

/** Classifica ou reclassifica uma linha (tela da linha). */
export async function classificarLinha(
  env: { DB: D1Database; ARQUIVOS: R2Bucket },
  linhaId: number,
  c: Classificacao,
  usuarioId: number,
  opcoes: { versao: string | null; comprovante?: ArquivoComprovante; aprenderPagador?: boolean; corrigirPagador?: boolean },
): Promise<{ ok: true; aprendeu?: string } | { ok: false; erro: string }> {
  const db = env.DB;
  const linha = await obterLinha(db, linhaId);
  if (!linha) return { ok: false, erro: "Linha não encontrada." };

  const plano = planejarClassificacao(linha, c, await listarCategorias(db));
  if (!plano.ok) return plano;

  const fechado = await db
    .prepare("SELECT 1 FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA'")
    .bind(linha.data.slice(0, 7))
    .first();

  let comprovante: ArquivoComprovanteInfo | undefined;
  if (opcoes.comprovante && c.tipo === "DESPESA") {
    const ext = TIPOS_COMPROVANTE[opcoes.comprovante.type] ?? "bin";
    const caminho = `comprovantes/${linha.data.slice(0, 7)}/linha-${linhaId}-${crypto.randomUUID()}.${ext}`;
    await env.ARQUIVOS.put(caminho, opcoes.comprovante.bytes, { httpMetadata: { contentType: opcoes.comprovante.type } });
    comprovante = { caminho, type: opcoes.comprovante.type, nome: opcoes.comprovante.nome };
  }

  const st = await statementsDefinir(db, linha, c, plano.valor, usuarioId, await carregarContexto(db), {
    versao: opcoes.versao,
    aprenderPagador: opcoes.aprenderPagador,
    corrigirPagador: opcoes.corrigirPagador,
    dataCorrecao: fechado ? hojeEmBrasilia() : undefined,
    comprovante,
  });
  if ("erro" in st) return { ok: false, erro: st.erro };
  await db.batch(st.stmts);
  return st.aprendeu ? { ok: true, aprendeu: st.aprendeu } : { ok: true };
}

export const TAMANHO_MAXIMO_LOTE = 50;

/** Confirma as sugestões das linhas marcadas (recalculadas aqui), num único batch. */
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
        `SELECT id, data, valor, memo, status, versao FROM linha_extrato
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
    const st = await statementsDefinir(db, linha, c, plano.valor, usuarioId, ctx, { versao: linha.versao });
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

export interface LancamentoDaLinha {
  id: number;
  conta: string;
  categoria: string;
  descricao: string;
  valor: number;
  unidadeId: number | null;
}

/** Classificação atual de uma linha: seus lançamentos ativos. */
export async function lancamentosDaLinha(db: D1Database, linhaId: number): Promise<LancamentoDaLinha[]> {
  const r = await db
    .prepare(
      `SELECT l.id, k.nome AS conta, c.nome AS categoria, l.descricao_publica AS descricao, l.valor_centavos AS valor, l.unidade_id AS unidadeId
       FROM lancamento l JOIN categoria c ON c.id = l.categoria_id JOIN conta k ON k.id = l.conta_id
       WHERE l.linha_extrato_id = ?1 AND l.estorno_de_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)
       ORDER BY l.id`,
    )
    .bind(linhaId)
    .all<LancamentoDaLinha>();
  return r.results;
}
