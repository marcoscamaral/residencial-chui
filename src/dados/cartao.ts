import type { Competencia } from "../domain/calendario";
import { TIPOS_COMPROVANTE } from "../domain/classificacao";
import { conciliarCartao, validarCompra, type CompraCartao, type ConciliacaoCartao } from "../domain/cartao";
import { auditar } from "./auditoria";
import { CONTA } from "./categorias";
import type { ArquivoComprovante } from "./classificacao";
import { AVISO_ALTERADO, eJaEstornado } from "./lancamentos";

/**
 * #69 / #74: compra no cartão de crédito, lançada parcela a parcela como aparece na fatura.
 * Cada compra é um lançamento (despesa na conta Cartão, na data e no valor informados), ligado
 * pela parcela_cartao nº 1. Comprovante e obra vão no lançamento.
 */
export async function registrarCompra(
  env: { DB: D1Database; ARQUIVOS: R2Bucket },
  dados: CompraCartao & { chave: string; obraId: number | null },
  usuarioId: number,
  comprovante?: ArquivoComprovante,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const db = env.DB;
  const v = validarCompra(dados);
  if (!v.ok) return v;
  const c = v.compra;
  if (!/^[0-9a-f-]{16,64}$/i.test(dados.chave)) return { ok: false, erro: "Formulário inválido: recarregue a página." };
  const [cat, obra, fechado, ja] = await db.batch([
    db.prepare("SELECT id FROM categoria WHERE nome = ?1 AND tipo = 'DESPESA' AND ativa = 1").bind(c.categoria),
    db.prepare("SELECT id FROM obra WHERE id = ?1").bind(dados.obraId),
    db.prepare("SELECT 1 FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA'").bind(c.dataCompra.slice(0, 7)),
    db.prepare("SELECT 1 FROM compra_cartao WHERE chave = ?1").bind(dados.chave),
  ]);
  if (ja!.results.length) return { ok: false, erro: "Esta compra já foi registrada." };
  if (!cat!.results.length) return { ok: false, erro: "Escolha uma categoria de despesa." };
  if (dados.obraId !== null && !obra!.results.length) return { ok: false, erro: "Obra não encontrada." };
  if (fechado!.results.length) return { ok: false, erro: `O mês ${c.dataCompra.slice(0, 7)} está fechado: reabra o mês para lançar nele.` };

  let arquivo: { caminho: string; type: string; nome: string } | undefined;
  if (comprovante) {
    const ext = TIPOS_COMPROVANTE[comprovante.type] ?? "bin";
    const caminho = `comprovantes/cartao/${c.dataCompra.slice(0, 7)}/compra-${dados.chave}.${ext}`;
    await env.ARQUIVOS.put(caminho, comprovante.bytes, { httpMetadata: { contentType: comprovante.type } });
    arquivo = { caminho, type: comprovante.type, nome: comprovante.nome.slice(0, 120) };
  }

  const stmts: D1PreparedStatement[] = [
    // parcelas = 1 e primeiro_vencimento = data: colunas da 0018, mantidas (trava 0019).
    db
      .prepare(
        `INSERT INTO compra_cartao (chave, data_compra, descricao, categoria_id, valor_total, parcelas, primeiro_vencimento, obra_id, criada_por)
         VALUES (?1, ?2, ?3, (SELECT id FROM categoria WHERE nome = ?4), ?5, 1, ?2, ?6, ?7)`,
      )
      .bind(dados.chave, c.dataCompra, c.descricao, c.categoria, c.valorTotal, dados.obraId, usuarioId),
    db
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, criado_por)
         VALUES (?1, ?2, 'DESPESA', (SELECT id FROM categoria WHERE nome = ?3), ?4, ?5, 'MANUAL', ?6)`,
      )
      .bind(CONTA.CARTAO, c.dataCompra, c.categoria, -c.valorTotal, c.descricao, usuarioId),
    db
      .prepare("INSERT INTO parcela_cartao (compra_id, numero, lancamento_id) VALUES ((SELECT id FROM compra_cartao WHERE chave = ?1), 1, (SELECT MAX(id) FROM lancamento))")
      .bind(dados.chave),
  ];
  if (arquivo) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO comprovante (lancamento_id, arquivo_path, content_type, nome_original, enviado_por)
           VALUES ((SELECT MAX(id) FROM lancamento), ?1, ?2, ?3, ?4)`,
        )
        .bind(arquivo.caminho, arquivo.type, arquivo.nome, usuarioId),
    );
  }
  if (dados.obraId !== null) {
    stmts.push(
      db
        .prepare("INSERT INTO obra_despesa (lancamento_id, obra_id, vinculada_por) VALUES ((SELECT MAX(id) FROM lancamento), ?1, ?2)")
        .bind(dados.obraId, usuarioId),
    );
  }
  stmts.push(auditar(db, { usuarioId, acao: "INCLUIR", entidade: "compra_cartao", depois: { ...c, obra: dados.obraId } }));
  try {
    await db.batch(stmts);
  } catch (e) {
    if (String(e).includes("UNIQUE") && String(e).includes("chave")) return { ok: false, erro: "Esta compra já foi registrada." };
    throw e;
  }
  return { ok: true };
}

export interface CompraTela {
  id: number;
  data: string;
  descricao: string;
  categoria: string;
  valor: number;
  lancamentoId: number;
  estornada: boolean;
  obra: { id: number; titulo: string } | null;
  canceladaEm: string | null;
  motivoCancelamento: string | null;
}

/** Compras do cartão (uma por lançamento). Compras parceladas antigas (staging) aparecem pela parcela nº 1. */
export async function listarCompras(db: D1Database): Promise<CompraTela[]> {
  const r = await db
    .prepare(
      `SELECT k.id, l.data, k.descricao, c.nome AS categoria, -l.valor_centavos AS valor, l.id AS lancamentoId,
              EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id) AS estornada,
              k.obra_id AS obraId, o.titulo AS obraTitulo,
              datetime(k.cancelada_em, '-3 hours') AS canceladaEm, k.motivo_cancelamento AS motivoCancelamento
       FROM compra_cartao k
       JOIN parcela_cartao p ON p.compra_id = k.id AND p.numero = 1
       JOIN lancamento l ON l.id = p.lancamento_id
       JOIN categoria c ON c.id = l.categoria_id
       LEFT JOIN obra o ON o.id = k.obra_id
       ORDER BY l.data DESC, k.id DESC`,
    )
    .all<{
      id: number;
      data: string;
      descricao: string;
      categoria: string;
      valor: number;
      lancamentoId: number;
      estornada: number;
      obraId: number | null;
      obraTitulo: string | null;
      canceladaEm: string | null;
      motivoCancelamento: string | null;
    }>();
  return r.results.map((k) => ({
    id: k.id,
    data: k.data,
    descricao: k.descricao,
    categoria: k.categoria,
    valor: k.valor,
    lancamentoId: k.lancamentoId,
    estornada: Boolean(k.estornada),
    obra: k.obraId !== null ? { id: k.obraId, titulo: k.obraTitulo ?? "" } : null,
    canceladaEm: k.canceladaEm,
    motivoCancelamento: k.motivoCancelamento,
  }));
}

/**
 * Cancela a compra: estorna o lançamento (na data dele com o mês aberto; na de hoje com o mês fechado)
 * e marca a compra com o motivo. Compra parcelada antiga (staging): estorna todas as parcelas ativas.
 */
export async function cancelarCompra(
  db: D1Database,
  id: number,
  motivo: string,
  usuarioId: number,
  hoje: string,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const m = motivo.replace(/\s+/g, " ").trim();
  if (m.length < 3) return { ok: false, erro: "Informe o motivo do cancelamento." };
  const compra = await db
    .prepare("SELECT descricao, cancelada_em FROM compra_cartao WHERE id = ?1")
    .bind(id)
    .first<{ descricao: string; cancelada_em: string | null }>();
  if (!compra) return { ok: false, erro: "Compra não encontrada." };
  if (compra.cancelada_em) return { ok: false, erro: "Esta compra já foi cancelada." };
  const ativos = await db
    .prepare(
      `SELECT l.id, l.data, EXISTS (SELECT 1 FROM competencia k WHERE k.ano_mes = substr(l.data, 1, 7) AND k.status = 'FECHADA') AS fechado
       FROM parcela_cartao p JOIN lancamento l ON l.id = p.lancamento_id
       WHERE p.compra_id = ?1 AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)`,
    )
    .bind(id)
    .all<{ id: number; data: string; fechado: number }>();
  if (!ativos.results.length) return { ok: false, erro: "O lançamento desta compra já foi estornado." };

  // Clique duplo: o UPDATE só passa uma vez (trava compra_cartao_sem_update) e o estorno repetido cai na 0012.
  const stmts: D1PreparedStatement[] = [
    db
      .prepare("UPDATE compra_cartao SET cancelada_em = datetime('now'), cancelada_por = ?2, motivo_cancelamento = ?3 WHERE id = ?1")
      .bind(id, usuarioId, m),
    ...ativos.results.map((l) =>
      db
        .prepare(
          `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, estorno_de_id, criado_por)
           SELECT conta_id, ?2, tipo, categoria_id, -valor_centavos, substr('Estorno: ' || descricao_publica, 1, 80), 'MANUAL', id, ?3
           FROM lancamento WHERE id = ?1`,
        )
        .bind(l.id, l.fechado ? hoje : l.data, usuarioId),
    ),
    auditar(db, {
      usuarioId,
      acao: "CANCELAR",
      entidade: "compra_cartao",
      antes: { id, descricao: compra.descricao },
      depois: { motivo: m, estornados: ativos.results.map((l) => l.id) },
    }),
  ];
  try {
    await db.batch(stmts);
  } catch (e) {
    if (eJaEstornado(e) || String(e).includes("só pode ser cancelada")) return { ok: false, erro: AVISO_ALTERADO };
    throw e;
  }
  return { ok: true };
}

/**
 * Conciliação do cartão no mês: entradas na conta Cartão (pagamento da fatura e estornos dele, líquido)
 * × despesas do cartão (líquido de estornos). Sem movimento no cartão: null.
 */
export async function conciliacaoCartao(db: D1Database, c: Competencia): Promise<ConciliacaoCartao | null> {
  const r = await db
    .prepare(
      `SELECT COUNT(*) AS n,
              COALESCE(SUM(CASE WHEN tipo = 'MOVIMENTACAO' THEN valor_centavos END), 0) AS pagamentos,
              COALESCE(-SUM(CASE WHEN tipo = 'DESPESA' THEN valor_centavos END), 0) AS despesas
       FROM lancamento WHERE conta_id = ?1 AND substr(data, 1, 7) = ?2`,
    )
    .bind(CONTA.CARTAO, c)
    .first<{ n: number; pagamentos: number; despesas: number }>();
  if (!r || !r.n) return null;
  return conciliarCartao({ pagamentos: r.pagamentos, despesas: r.despesas });
}

/** Meses com movimento no cartão (mais recentes primeiro), com a conciliação de cada um. */
export async function conciliacoesCartao(db: D1Database): Promise<(ConciliacaoCartao & { competencia: Competencia })[]> {
  const r = await db
    .prepare(
      `SELECT substr(data, 1, 7) AS competencia,
              COALESCE(SUM(CASE WHEN tipo = 'MOVIMENTACAO' THEN valor_centavos END), 0) AS pagamentos,
              COALESCE(-SUM(CASE WHEN tipo = 'DESPESA' THEN valor_centavos END), 0) AS despesas
       FROM lancamento WHERE conta_id = ?1 GROUP BY substr(data, 1, 7) ORDER BY competencia DESC`,
    )
    .bind(CONTA.CARTAO)
    .all<{ competencia: string; pagamentos: number; despesas: number }>();
  return r.results.map((x) => ({ competencia: x.competencia, ...conciliarCartao(x) }));
}

/** Lançamentos da conta Cartão entre os informados (selo "cartão" nas listas). */
export async function lancamentosDoCartao(db: D1Database, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const r = await db
    .prepare("SELECT id FROM lancamento WHERE conta_id = ?1 AND id IN (SELECT value FROM json_each(?2))")
    .bind(CONTA.CARTAO, JSON.stringify(ids))
    .all<{ id: number }>();
  return new Set(r.results.map((x) => x.id));
}
