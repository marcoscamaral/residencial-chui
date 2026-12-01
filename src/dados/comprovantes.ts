import { TIPOS_COMPROVANTE } from "../domain/classificacao";
import type { Competencia } from "../domain/calendario";
import { auditar } from "./auditoria";
import type { ArquivoComprovante } from "./classificacao";

export interface DespesaSemComprovante {
  id: number;
  data: string;
  descricao: string;
  categoria: string;
  valor: number;
}

/**
 * RN07: despesas do mês (ativas, não estornadas) de categorias que exigem comprovante e ainda sem comprovante.
 * Inclui a despesa paga por morador (conta Reembolsos a pagar).
 */
export async function despesasSemComprovante(db: D1Database, competencia: Competencia): Promise<DespesaSemComprovante[]> {
  const r = await db
    .prepare(
      `SELECT l.id, l.data, l.descricao_publica AS descricao, c.nome AS categoria, l.valor_centavos AS valor
       FROM lancamento l JOIN categoria c ON c.id = l.categoria_id
       WHERE l.tipo = 'DESPESA' AND c.exige_comprovante = 1 AND substr(l.data, 1, 7) = ?1
         AND l.estorno_de_id IS NULL AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)
         AND NOT EXISTS (SELECT 1 FROM comprovante p WHERE p.lancamento_id = l.id)
       ORDER BY l.data, l.id`,
    )
    .bind(competencia)
    .all<DespesaSemComprovante>();
  return r.results;
}

/** Anexa (ou troca) o comprovante de uma despesa já lançada. O lançamento não muda. */
export async function anexarComprovante(
  env: { DB: D1Database; ARQUIVOS: R2Bucket },
  lancamentoId: number,
  arquivo: ArquivoComprovante,
  usuarioId: number,
): Promise<{ ok: true; trocou: boolean } | { ok: false; erro: string }> {
  const db = env.DB;
  const l = await db
    .prepare(
      `SELECT l.id, l.data, l.tipo, (SELECT arquivo_path FROM comprovante WHERE lancamento_id = l.id) AS anterior,
              EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id) AS estornado, l.estorno_de_id AS estornoDe
       FROM lancamento l WHERE l.id = ?1`,
    )
    .bind(lancamentoId)
    .first<{ id: number; data: string; tipo: string; anterior: string | null; estornado: number; estornoDe: number | null }>();
  if (!l) return { ok: false, erro: "Lançamento não encontrado." };
  if (l.tipo !== "DESPESA") return { ok: false, erro: "Comprovante é para despesas." };
  if (l.estornado || l.estornoDe) return { ok: false, erro: "Lançamento estornado não recebe comprovante." };

  const ext = TIPOS_COMPROVANTE[arquivo.type] ?? "bin";
  const caminho = `comprovantes/${l.data.slice(0, 7)}/lancamento-${l.id}-${crypto.randomUUID()}.${ext}`;
  await env.ARQUIVOS.put(caminho, arquivo.bytes, { httpMetadata: { contentType: arquivo.type } });
  await db.batch([
    db
      .prepare(
        `INSERT INTO comprovante (lancamento_id, arquivo_path, content_type, nome_original, enviado_por, enviado_em)
         VALUES (?1, ?2, ?3, ?4, ?5, datetime('now'))
         ON CONFLICT (lancamento_id) DO UPDATE SET arquivo_path = excluded.arquivo_path, content_type = excluded.content_type,
           nome_original = excluded.nome_original, enviado_por = excluded.enviado_por, enviado_em = excluded.enviado_em`,
      )
      .bind(l.id, caminho, arquivo.type, arquivo.nome.slice(0, 120), usuarioId),
    auditar(db, {
      usuarioId,
      acao: l.anterior ? "TROCAR_COMPROVANTE" : "ANEXAR_COMPROVANTE",
      entidade: "comprovante",
      antes: l.anterior ? { lancamento: l.id, arquivo: l.anterior } : undefined,
      depois: { lancamento: l.id, arquivo: caminho },
    }),
  ]);
  return { ok: true, trocou: !!l.anterior };
}
