import { lancamentoDespesaDoMorador, type DespesaDoMorador, type ReembolsoAberto } from "../domain/reembolsos";
import { TIPOS_COMPROVANTE } from "../domain/classificacao";
import { auditar } from "./auditoria";
import type { ArquivoComprovante } from "./classificacao";

/** Saldo do reembolso = valor − pagamentos por Pix − compensações na contribuição. */
const saldo = (r: string) => `${r}.valor_centavos
  - COALESCE((SELECT SUM(p.valor_centavos) FROM reembolso_pagamento p WHERE p.reembolso_id = ${r}.id), 0)
  - COALESCE((SELECT SUM(q.valor_centavos) FROM quitacao q WHERE q.reembolso_id = ${r}.id), 0)`;
const SALDO = saldo("r");

export interface ReembolsoTela {
  id: number;
  unidadeId: number;
  data: string;
  valor: number;
  saldo: number;
  descricao: string;
  categoria: string;
  lancamentoId: number;
  pago: number;
  compensado: number;
}

export async function listarReembolsos(db: D1Database, unidadeId?: number): Promise<ReembolsoTela[]> {
  const r = await db
    .prepare(
      `SELECT r.id, r.unidade_id AS unidadeId, l.data, r.valor_centavos AS valor, ${SALDO} AS saldo,
              l.descricao_publica AS descricao, c.nome AS categoria, l.id AS lancamentoId,
              COALESCE((SELECT SUM(p.valor_centavos) FROM reembolso_pagamento p WHERE p.reembolso_id = r.id), 0) AS pago,
              COALESCE((SELECT SUM(q.valor_centavos) FROM quitacao q WHERE q.reembolso_id = r.id), 0) AS compensado
       FROM reembolso r JOIN lancamento l ON l.id = r.lancamento_despesa_id JOIN categoria c ON c.id = l.categoria_id
       WHERE (?1 IS NULL OR r.unidade_id = ?1)
       ORDER BY (${SALDO}) > 0 DESC, l.data DESC, r.id DESC`,
    )
    .bind(unidadeId ?? null)
    .all<ReembolsoTela>();
  return r.results;
}

export async function reembolsosAbertos(db: D1Database, unidadeId?: number): Promise<ReembolsoAberto[]> {
  const r = await db
    .prepare(
      `SELECT r.id, r.unidade_id AS unidadeId, l.data, ${SALDO} AS saldo
       FROM reembolso r JOIN lancamento l ON l.id = r.lancamento_despesa_id
       WHERE (?1 IS NULL OR r.unidade_id = ?1) AND ${SALDO} > 0
       ORDER BY l.data, r.id`,
    )
    .bind(unidadeId ?? null)
    .all<ReembolsoAberto>();
  return r.results;
}

/** Atualiza o status (A_REEMBOLSAR/QUITADO) dos reembolsos de uma casa. */
export function recalcularReembolsos(db: D1Database, unidadeId: number): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE reembolso SET status = CASE WHEN ${saldo("reembolso")} <= 0 THEN 'QUITADO' ELSE 'A_REEMBOLSAR' END
       WHERE unidade_id = ?1`,
    )
    .bind(unidadeId);
}

/** Despesa paga do bolso de um morador: despesa na conta Reembolsos a pagar + reembolso em aberto. */
export async function registrarDespesaDoMorador(
  env: { DB: D1Database; ARQUIVOS: R2Bucket },
  d: DespesaDoMorador,
  usuarioId: number,
  comprovante?: ArquivoComprovante,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const db = env.DB;
  const fechado = await db.prepare("SELECT 1 FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA'").bind(d.data.slice(0, 7)).first();
  if (fechado) return { ok: false, erro: "O mês dessa despesa está fechado." };
  const l = lancamentoDespesaDoMorador(d);
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, criado_por, unidade_id)
         VALUES (?1, ?2, ?3, (SELECT id FROM categoria WHERE nome = ?4), ?5, ?6, 'MANUAL', ?7, ?8)`,
      )
      .bind(l.conta, l.data, l.tipo, l.categoria, l.valor, l.descricao, usuarioId, l.unidadeId),
    db
      .prepare(
        `INSERT INTO reembolso (unidade_id, lancamento_despesa_id, valor_centavos, criado_em)
         VALUES (?1, (SELECT MAX(id) FROM lancamento), ?2, datetime('now'))`,
      )
      .bind(d.unidadeId, d.valor),
  ];
  if (comprovante) {
    const ext = TIPOS_COMPROVANTE[comprovante.type] ?? "bin";
    const caminho = `comprovantes/${d.data.slice(0, 7)}/reembolso-casa${d.unidadeId}-${crypto.randomUUID()}.${ext}`;
    await env.ARQUIVOS.put(caminho, comprovante.bytes, { httpMetadata: { contentType: comprovante.type } });
    stmts.push(
      db
        .prepare(
          `INSERT INTO comprovante (lancamento_id, arquivo_path, content_type, nome_original, enviado_por)
           VALUES ((SELECT lancamento_despesa_id FROM reembolso ORDER BY id DESC LIMIT 1), ?1, ?2, ?3, ?4)`,
        )
        .bind(caminho, comprovante.type, comprovante.nome.slice(0, 120), usuarioId),
    );
  }
  stmts.push(auditar(db, { usuarioId, acao: "INCLUIR", entidade: "reembolso", depois: d }));
  await db.batch(stmts);
  return { ok: true };
}
