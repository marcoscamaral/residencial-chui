import { hojeEmBrasilia } from "../domain/calendario";
import {
  CATEGORIA_A_CLASSIFICAR,
  CATEGORIA_CONTRIBUICAO,
  CATEGORIAS_ESPECIAIS,
  CONTRAPARTIDA,
  planejarClassificacao,
} from "../domain/classificacao";
import { CONTA, listarCategorias } from "./categorias";
import { carregarContexto, obterLinha, statementsDefinir } from "./classificacao";
import { AVISO_ALTERADO, eJaEstornado, obterLancamento, statementsTrocarCategoria } from "./lancamentos";

export const TAMANHO_MAXIMO_LOTE_RECATEGORIZAR = 50;

export interface ResultadoLote {
  alterados: number;
  ignorados: { id: number; motivo: string }[];
}

/** Categoria com fluxo próprio: não entra (nem sai) por re-categorização em lote. */
function fluxoProprio(nome: string): boolean {
  return CATEGORIAS_ESPECIAIS.has(nome) || CONTRAPARTIDA[nome] !== undefined || nome === CATEGORIA_CONTRIBUICAO;
}

/**
 * #68: re-categoriza vários lançamentos de uma vez. Cada item vira estorno + novo (manual) ou
 * reclassificação da linha do extrato, tudo num único batch, com auditoria por item.
 * Mês aberto (inclusive reaberto, #67): na data original. Mês fechado: na data de hoje, como sempre.
 * Item que já está na categoria escolhida é ignorado: um clique duplo não refaz nada, e a trava
 * lancamento_estorno_unico (0012) desfaz o batch se dois pedidos correrem ao mesmo tempo.
 */
export async function recategorizarLote(
  db: D1Database,
  ids: number[],
  categoria: string,
  usuarioId: number,
  hoje = hojeEmBrasilia(),
): Promise<({ ok: true } & ResultadoLote) | { ok: false; erro: string }> {
  const unicos = [...new Set(ids.filter((x) => Number.isInteger(x) && x > 0))];
  if (!unicos.length) return { ok: false, erro: "Marque ao menos um lançamento." };
  if (unicos.length > TAMANHO_MAXIMO_LOTE_RECATEGORIZAR) {
    return { ok: false, erro: `No máximo ${TAMANHO_MAXIMO_LOTE_RECATEGORIZAR} lançamentos por vez.` };
  }
  const categorias = await listarCategorias(db);
  const cat = categorias.find((k) => k.nome === categoria);
  if (!cat || cat.nome === CATEGORIA_A_CLASSIFICAR) return { ok: false, erro: "Escolha uma categoria." };
  if (fluxoProprio(cat.nome)) return { ok: false, erro: `"${cat.nome}" tem fluxo próprio: use a tela do lançamento ou da linha do extrato.` };

  const fechadas = new Set(
    (await db.prepare("SELECT ano_mes FROM competencia WHERE status = 'FECHADA'").all<{ ano_mes: string }>()).results.map((r) => r.ano_mes),
  );
  const ctx = await carregarContexto(db);
  const stmts: D1PreparedStatement[] = [];
  const ignorados: { id: number; motivo: string }[] = [];
  const linhasNoLote = new Set<number>();
  let alterados = 0;

  for (const id of unicos) {
    const dados = await obterLancamento(db, id);
    if (!dados) {
      ignorados.push({ id, motivo: "não encontrado" });
      continue;
    }
    const l = dados.lancamento;
    if (l.estornoDeId !== null || l.estornado) {
      ignorados.push({ id, motivo: "estornado" });
      continue;
    }
    if (l.origem === "SISTEMA") {
      ignorados.push({ id, motivo: "lançamento automático" });
      continue;
    }
    if (l.categoria === cat.nome) {
      ignorados.push({ id, motivo: "já está nesta categoria" });
      continue;
    }
    if (fluxoProprio(l.categoria) || l.categoria === CATEGORIA_A_CLASSIFICAR) {
      ignorados.push({ id, motivo: l.categoria === CATEGORIA_A_CLASSIFICAR ? "a classificar: use a fila" : "fluxo próprio: use a tela do lançamento" });
      continue;
    }
    // Descrição: a atual, a não ser que seja só o nome da categoria antiga (aí vira o nome da nova).
    const descricao = l.descricao === l.categoria ? "" : l.descricao;

    if (l.linhaExtratoId === null) {
      const st = await statementsTrocarCategoria(db, id, { categoria: cat.nome, descricao }, usuarioId, hoje);
      if (!st.ok) {
        ignorados.push({ id, motivo: st.erro });
        continue;
      }
      stmts.push(...st.stmts);
      alterados++;
      continue;
    }

    // Linha do extrato: só a classificação simples (um lançamento ativo, na conta corrente).
    if (linhasNoLote.has(l.linhaExtratoId)) {
      ignorados.push({ id, motivo: "mesma linha do extrato de outro item" });
      continue;
    }
    const ativos = dados.mesmaLinha.filter((x) => x.estornoDeId === null && !x.estornado);
    if (ativos.length !== 1 || ativos[0]!.conta !== CONTA.CORRENTE) {
      ignorados.push({ id, motivo: "linha com mais de um lançamento: use a tela da linha" });
      continue;
    }
    const linha = await obterLinha(db, l.linhaExtratoId);
    if (!linha) {
      ignorados.push({ id, motivo: "linha do extrato não encontrada" });
      continue;
    }
    const c = { tipo: cat.tipo, categoria: cat.nome, descricao } as const;
    const plano = planejarClassificacao(linha, c, categorias);
    if (!plano.ok) {
      ignorados.push({ id, motivo: plano.erro });
      continue;
    }
    const st = await statementsDefinir(db, linha, c, plano.valor, usuarioId, ctx, {
      versao: linha.versao,
      dataCorrecao: fechadas.has(linha.data.slice(0, 7)) ? hoje : undefined,
    });
    if ("erro" in st) {
      ignorados.push({ id, motivo: st.erro });
      continue;
    }
    stmts.push(...st.stmts);
    linhasNoLote.add(l.linhaExtratoId);
    alterados++;
  }

  if (stmts.length) {
    try {
      await db.batch(stmts);
    } catch (e) {
      if (eJaEstornado(e)) return { ok: false, erro: AVISO_ALTERADO };
      throw e;
    }
  }
  return { ok: true, alterados, ignorados };
}
