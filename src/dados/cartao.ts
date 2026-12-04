import type { Competencia } from "../domain/calendario";
import { TIPOS_COMPROVANTE } from "../domain/classificacao";
import {
  conciliarCartao,
  parcelasACancelar,
  planejarParcelas,
  resumoParcelas,
  validarCompra,
  type CompraCartao,
  type ConciliacaoCartao,
} from "../domain/cartao";
import { auditar } from "./auditoria";
import { CONTA } from "./categorias";
import type { ArquivoComprovante } from "./classificacao";
import { AVISO_ALTERADO, eJaEstornado } from "./lancamentos";

/** #69: compras no cartão de crédito (despesas na conta Cartão, uma por parcela). */
export async function registrarCompra(
  env: { DB: D1Database; ARQUIVOS: R2Bucket },
  dados: CompraCartao & { chave: string; obraId: number | null },
  usuarioId: number,
  comprovante?: ArquivoComprovante,
): Promise<{ ok: true; avisos: string[] } | { ok: false; erro: string }> {
  const db = env.DB;
  const v = validarCompra(dados);
  if (!v.ok) return v;
  const c = v.compra;
  if (!/^[0-9a-f-]{16,64}$/i.test(dados.chave)) return { ok: false, erro: "Formulário inválido: recarregue a página." };
  const [cat, obra, fechadas, ja] = await db.batch([
    db.prepare("SELECT id FROM categoria WHERE nome = ?1 AND tipo = 'DESPESA' AND ativa = 1").bind(c.categoria),
    db.prepare("SELECT id FROM obra WHERE id = ?1").bind(dados.obraId),
    db.prepare("SELECT ano_mes FROM competencia WHERE status = 'FECHADA'"),
    db.prepare("SELECT 1 FROM compra_cartao WHERE chave = ?1").bind(dados.chave),
  ]);
  if (ja!.results.length) return { ok: false, erro: "Esta compra já foi registrada." };
  if (!cat!.results.length) return { ok: false, erro: "Escolha uma categoria de despesa." };
  if (dados.obraId !== null && !obra!.results.length) return { ok: false, erro: "Obra não encontrada." };
  const fechada = new Set((fechadas!.results as { ano_mes: string }[]).map((r) => r.ano_mes));
  const plano = planejarParcelas(c, (m) => fechada.has(m));

  let arquivo: { caminho: string; type: string; nome: string } | undefined;
  if (comprovante) {
    const ext = TIPOS_COMPROVANTE[comprovante.type] ?? "bin";
    const caminho = `comprovantes/cartao/${c.dataCompra.slice(0, 7)}/compra-${dados.chave}.${ext}`;
    await env.ARQUIVOS.put(caminho, comprovante.bytes, { httpMetadata: { contentType: comprovante.type } });
    arquivo = { caminho, type: comprovante.type, nome: comprovante.nome.slice(0, 120) };
  }

  const compraId = "(SELECT id FROM compra_cartao WHERE chave = ?1)";
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO compra_cartao (chave, data_compra, descricao, categoria_id, valor_total, parcelas, primeiro_vencimento, obra_id, criada_por)
         VALUES (?1, ?2, ?3, (SELECT id FROM categoria WHERE nome = ?4), ?5, ?6, ?7, ?8, ?9)`,
      )
      .bind(dados.chave, c.dataCompra, c.descricao, c.categoria, c.valorTotal, c.parcelas, c.primeiroVencimento, dados.obraId, usuarioId),
  ];
  for (const p of plano.parcelas) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, criado_por)
           VALUES (?1, ?2, 'DESPESA', (SELECT id FROM categoria WHERE nome = ?3), ?4, ?5, 'MANUAL', ?6)`,
        )
        .bind(CONTA.CARTAO, p.data, c.categoria, -p.valor, p.descricao, usuarioId),
      db
        .prepare(`INSERT INTO parcela_cartao (compra_id, numero, lancamento_id) VALUES (${compraId}, ?2, (SELECT MAX(id) FROM lancamento))`)
        .bind(dados.chave, p.numero),
    );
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
  }
  stmts.push(
    auditar(db, {
      usuarioId,
      acao: "INCLUIR",
      entidade: "compra_cartao",
      depois: { ...c, obra: dados.obraId, parcelas: plano.parcelas.map((p) => ({ numero: p.numero, data: p.data, valor: p.valor })), avisos: plano.avisos },
    }),
  );
  try {
    await db.batch(stmts);
  } catch (e) {
    if (String(e).includes("UNIQUE") && String(e).includes("chave")) return { ok: false, erro: "Esta compra já foi registrada." };
    throw e;
  }
  return { ok: true, avisos: plano.avisos };
}

export interface ParcelaTela {
  numero: number;
  lancamentoId: number;
  data: string;
  valor: number;
  estornada: boolean;
}

export interface CompraTela {
  id: number;
  dataCompra: string;
  descricao: string;
  categoria: string;
  valorTotal: number;
  parcelas: ParcelaTela[];
  obra: { id: number; titulo: string } | null;
  canceladaEm: string | null;
  motivoCancelamento: string | null;
  resumo: ReturnType<typeof resumoParcelas>;
}

export async function listarCompras(db: D1Database, hoje: string, filtro: { obraId?: number } = {}): Promise<CompraTela[]> {
  const [compras, parcelas] = await db.batch([
    db
      .prepare(
        `SELECT k.id, k.data_compra AS dataCompra, k.descricao, c.nome AS categoria, k.valor_total AS valorTotal, k.obra_id AS obraId,
                o.titulo AS obraTitulo, datetime(k.cancelada_em, '-3 hours') AS canceladaEm, k.motivo_cancelamento AS motivoCancelamento
         FROM compra_cartao k JOIN categoria c ON c.id = k.categoria_id LEFT JOIN obra o ON o.id = k.obra_id
         WHERE (?1 IS NULL OR k.obra_id = ?1)
         ORDER BY k.data_compra DESC, k.id DESC`,
      )
      .bind(filtro.obraId ?? null),
    db.prepare(
      `SELECT p.compra_id AS compraId, p.numero, l.id AS lancamentoId, l.data, -l.valor_centavos AS valor,
              EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id) AS estornada
       FROM parcela_cartao p JOIN lancamento l ON l.id = p.lancamento_id ORDER BY p.compra_id, p.numero`,
    ),
  ]);
  const porCompra = new Map<number, ParcelaTela[]>();
  for (const p of parcelas!.results as (Omit<ParcelaTela, "estornada"> & { compraId: number; estornada: number })[]) {
    const lista = porCompra.get(p.compraId) ?? [];
    lista.push({ numero: p.numero, lancamentoId: p.lancamentoId, data: p.data, valor: p.valor, estornada: Boolean(p.estornada) });
    porCompra.set(p.compraId, lista);
  }
  return (
    compras!.results as {
      id: number;
      dataCompra: string;
      descricao: string;
      categoria: string;
      valorTotal: number;
      obraId: number | null;
      obraTitulo: string | null;
      canceladaEm: string | null;
      motivoCancelamento: string | null;
    }[]
  ).map((k) => {
    const ps = porCompra.get(k.id) ?? [];
    return {
      id: k.id,
      dataCompra: k.dataCompra,
      descricao: k.descricao,
      categoria: k.categoria,
      valorTotal: k.valorTotal,
      parcelas: ps,
      obra: k.obraId !== null ? { id: k.obraId, titulo: k.obraTitulo ?? "" } : null,
      canceladaEm: k.canceladaEm,
      motivoCancelamento: k.motivoCancelamento,
      resumo: resumoParcelas(ps, hoje),
    };
  });
}

/** Cancela a compra: estorna as parcelas a vencer (na própria data, mês aberto) e marca a compra. */
export async function cancelarCompra(
  db: D1Database,
  id: number,
  motivo: string,
  usuarioId: number,
  hoje: string,
): Promise<{ ok: true; estornadas: number } | { ok: false; erro: string }> {
  const m = motivo.replace(/\s+/g, " ").trim();
  if (m.length < 3) return { ok: false, erro: "Informe o motivo do cancelamento." };
  const [compra] = await listarCompras(db, hoje).then((l) => l.filter((k) => k.id === id));
  if (!compra) return { ok: false, erro: "Compra não encontrada." };
  if (compra.canceladaEm) return { ok: false, erro: "Esta compra já foi cancelada." };
  const plano = parcelasACancelar(compra.parcelas, hoje);
  if (!plano.ok) return plano;
  // Clique duplo: o UPDATE só passa uma vez (trava compra_cartao_sem_update) e o estorno repetido cai na 0012.
  const stmts: D1PreparedStatement[] = [
    db
      .prepare("UPDATE compra_cartao SET cancelada_em = datetime('now'), cancelada_por = ?2, motivo_cancelamento = ?3 WHERE id = ?1")
      .bind(id, usuarioId, m),
    ...plano.estornar.map((lid) =>
      db
        .prepare(
          `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, estorno_de_id, criado_por)
           SELECT conta_id, data, tipo, categoria_id, -valor_centavos, substr('Estorno: ' || descricao_publica, 1, 80), 'MANUAL', id, ?2
           FROM lancamento WHERE id = ?1`,
        )
        .bind(lid, usuarioId),
    ),
    auditar(db, { usuarioId, acao: "CANCELAR", entidade: "compra_cartao", antes: { id, descricao: compra.descricao }, depois: { motivo: m, estornadas: plano.estornar } }),
  ];
  try {
    await db.batch(stmts);
  } catch (e) {
    if (eJaEstornado(e) || String(e).includes("só pode ser cancelada")) return { ok: false, erro: AVISO_ALTERADO };
    throw e;
  }
  return { ok: true, estornadas: plano.estornar.length };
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

/** Parcela de compra no cartão, para o selo nas listas: lancamento_id → "parcela 2/6" (ou "à vista"). */
export async function parcelasPorLancamento(db: D1Database, ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const r = await db
    .prepare(
      `SELECT p.lancamento_id AS id, p.numero, k.parcelas FROM parcela_cartao p JOIN compra_cartao k ON k.id = p.compra_id
       WHERE p.lancamento_id IN (SELECT value FROM json_each(?1))`,
    )
    .bind(JSON.stringify(ids))
    .all<{ id: number; numero: number; parcelas: number }>();
  return new Map(r.results.map((x) => [x.id, x.parcelas === 1 ? "à vista" : `parcela ${x.numero}/${x.parcelas}`]));
}
