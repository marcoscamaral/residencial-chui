import { TIPOS_COMPROVANTE } from "../domain/classificacao";
import { podeJustificar, situacaoSemComprovante, validarJustificativa, type SituacaoSemComprovante } from "../domain/comprovantes";
import type { Competencia } from "../domain/calendario";
import { auditar } from "./auditoria";
import type { ArquivoComprovante } from "./classificacao";

export interface DespesaSemComprovante {
  id: number;
  data: string;
  descricao: string;
  categoria: string;
  valor: number;
  justificativa: string | null;
  situacao: SituacaoSemComprovante;
}

/**
 * RN07: despesas do mês (ativas, não estornadas) de categorias que exigem comprovante e ainda sem comprovante.
 * Inclui a despesa paga por morador (conta Reembolsos a pagar). Cada uma vem com a situação do #54
 * (histórico, justificada, a justificar ou falta).
 */
export async function despesasSemComprovante(db: D1Database, competencia: Competencia): Promise<DespesaSemComprovante[]> {
  const r = await db
    .prepare(
      `SELECT l.id, l.data, l.descricao_publica AS descricao, c.nome AS categoria, l.valor_centavos AS valor,
              (SELECT j.texto FROM justificativa_sem_comprovante j WHERE j.lancamento_id = l.id) AS justificativa
       FROM lancamento l JOIN categoria c ON c.id = l.categoria_id
       WHERE l.tipo = 'DESPESA' AND c.exige_comprovante = 1 AND substr(l.data, 1, 7) = ?1
         AND l.estorno_de_id IS NULL AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)
         AND NOT EXISTS (SELECT 1 FROM comprovante p WHERE p.lancamento_id = l.id)
       ORDER BY l.data, l.id`,
    )
    .bind(competencia)
    .all<Omit<DespesaSemComprovante, "situacao">>();
  return r.results.map((d) => ({ ...d, situacao: situacaoSemComprovante(d) }));
}

/**
 * #54: justificativa para liquidar sem comprovante uma despesa de até R$ 100,00.
 * Não altera o lançamento (fica em tabela própria); grava auditoria. Mês fechado não muda.
 */
export async function justificarSemComprovante(
  db: D1Database,
  lancamentoId: number,
  texto: string,
  usuarioId: number,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const v = validarJustificativa(texto);
  if (!v.ok) return v;
  const l = await db
    .prepare(
      `SELECT l.id, l.data, l.tipo, l.valor_centavos AS valor, c.exige_comprovante AS exige,
              EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id) AS estornado, l.estorno_de_id AS estornoDe,
              EXISTS (SELECT 1 FROM comprovante p WHERE p.lancamento_id = l.id) AS temComprovante,
              EXISTS (SELECT 1 FROM competencia k WHERE k.ano_mes = substr(l.data, 1, 7) AND k.status = 'FECHADA') AS fechado,
              (SELECT j.texto FROM justificativa_sem_comprovante j WHERE j.lancamento_id = l.id) AS anterior
       FROM lancamento l JOIN categoria c ON c.id = l.categoria_id WHERE l.id = ?1`,
    )
    .bind(lancamentoId)
    .first<{ id: number; data: string; tipo: string; valor: number; exige: number; estornado: number; estornoDe: number | null; temComprovante: number; fechado: number; anterior: string | null }>();
  if (!l) return { ok: false, erro: "Lançamento não encontrado." };
  if (l.tipo !== "DESPESA") return { ok: false, erro: "Justificativa é para despesas." };
  if (l.estornado || l.estornoDe) return { ok: false, erro: "Lançamento estornado não recebe justificativa." };
  if (!l.exige) return { ok: false, erro: "A categoria desta despesa não exige comprovante: não precisa de justificativa." };
  if (l.temComprovante) return { ok: false, erro: "Esta despesa já tem comprovante: não precisa de justificativa." };
  if (!podeJustificar(l)) return { ok: false, erro: "Só despesas de até R$ 100,00 podem ficar sem comprovante com justificativa." };
  if (l.fechado) return { ok: false, erro: "O mês já está fechado: a prestação de contas não muda." };
  await db.batch([
    db
      .prepare(
        `INSERT INTO justificativa_sem_comprovante (lancamento_id, texto, criada_por) VALUES (?1, ?2, ?3)
         ON CONFLICT (lancamento_id) DO UPDATE SET texto = excluded.texto, criada_por = excluded.criada_por, criada_em = datetime('now')`,
      )
      .bind(l.id, v.valor, usuarioId),
    auditar(db, {
      usuarioId,
      acao: l.anterior ? "TROCAR_JUSTIFICATIVA" : "JUSTIFICAR_SEM_COMPROVANTE",
      entidade: "justificativa_sem_comprovante",
      antes: l.anterior ? { lancamento: l.id, texto: l.anterior } : undefined,
      depois: { lancamento: l.id, texto: v.valor },
    }),
  ]);
  return { ok: true };
}

/**
 * Estorno ou reclassificação: a justificativa acompanha o lançamento novo, como o comprovante.
 * `novoIdSql` é a expressão SQL do id do lançamento novo (ex.: "(SELECT MAX(id) FROM lancamento)").
 */
export function copiarJustificativa(db: D1Database, deId: number, novoIdSql: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO justificativa_sem_comprovante (lancamento_id, texto, criada_em, criada_por)
       SELECT ${novoIdSql}, texto, criada_em, criada_por FROM justificativa_sem_comprovante WHERE lancamento_id = ?1`,
    )
    .bind(deId);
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

/** Situação de comprovante de um lançamento, para a tela do síndico (#54). */
export async function comprovanteDoLancamento(db: D1Database, lancamentoId: number) {
  const r = await db
    .prepare(
      `SELECT c.exige_comprovante AS exige, (SELECT j.texto FROM justificativa_sem_comprovante j WHERE j.lancamento_id = l.id) AS justificativa,
              EXISTS (SELECT 1 FROM competencia k WHERE k.ano_mes = substr(l.data, 1, 7) AND k.status = 'FECHADA') AS fechado
       FROM lancamento l JOIN categoria c ON c.id = l.categoria_id WHERE l.id = ?1`,
    )
    .bind(lancamentoId)
    .first<{ exige: number; justificativa: string | null; fechado: number }>();
  return { exige: !!r?.exige, justificativa: r?.justificativa ?? null, fechado: !!r?.fechado };
}
