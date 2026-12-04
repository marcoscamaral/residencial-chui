import { TIPOS_COMPROVANTE } from "../domain/classificacao";
import { custoRealizado, validarTransicao, type DadosObra, type Prioridade, type Situacao } from "../domain/obras";
import { auditar } from "./auditoria";
import type { ArquivoComprovante } from "./classificacao";

/**
 * #55: obras e melhorias. O morador vê tudo, menos nomes: no histórico aparece "síndico";
 * despesas só dos meses publicados (RN14), sem MEMO nem pagador (só a descrição pública).
 */
export interface Visao {
  /** true = tela do morador */
  publico: boolean;
}

/**
 * Despesas vinculadas à obra (e os estornos delas) que entram na visão. Parcela do cartão a vencer (#69)
 * ainda não é custo realizado: entra quando vence.
 */
const VINCULADAS = (alias: string, obra: string, publico: boolean) => `
  (${alias}.id IN (SELECT d.lancamento_id FROM obra_despesa d WHERE d.obra_id = ${obra})
   OR ${alias}.estorno_de_id IN (SELECT d.lancamento_id FROM obra_despesa d WHERE d.obra_id = ${obra}))
  AND NOT (${alias}.data > date('now', '-3 hours')
           AND (${alias}.id IN (SELECT p.lancamento_id FROM parcela_cartao p) OR ${alias}.estorno_de_id IN (SELECT p.lancamento_id FROM parcela_cartao p)))
  ${publico ? `AND substr(${alias}.data, 1, 7) IN (SELECT ano_mes FROM competencia WHERE status = 'FECHADA' AND publicada_em IS NOT NULL)` : ""}`;

export interface ObraLista {
  id: number;
  titulo: string;
  local: string;
  situacao: Situacao;
  prioridade: Prioridade;
  dataPrevista: string | null;
  dataConclusao: string | null;
  custoEstimado: number | null;
  realizado: number;
}

export async function listarObras(db: D1Database, v: Visao): Promise<ObraLista[]> {
  const r = await db
    .prepare(
      `SELECT o.id, o.titulo, o.local, o.situacao, o.prioridade, o.data_prevista AS dataPrevista, o.data_conclusao AS dataConclusao,
              o.custo_estimado AS custoEstimado,
              (SELECT COALESCE(-SUM(l.valor_centavos), 0) FROM lancamento l WHERE ${VINCULADAS("l", "o.id", v.publico)}) AS realizado
       FROM obra o ORDER BY o.id`,
    )
    .all<ObraLista>();
  return r.results;
}

export interface ObraDetalhe extends ObraLista {
  descricao: string;
  historico: { de: Situacao | null; para: Situacao; observacao: string | null; quando: string; quem: string }[];
  anexos: { id: number; nome: string; contentType: string; enviadoEm: string }[];
  despesas: { id: number; data: string; descricao: string; categoria: string; valor: number; estorno: boolean; estornada: boolean }[];
}

export async function obterObra(db: D1Database, id: number, v: Visao): Promise<ObraDetalhe | undefined> {
  const [obra, hist, anexos, despesas] = await db.batch([
    db
      .prepare(
        `SELECT o.id, o.titulo, o.descricao, o.local, o.situacao, o.prioridade, o.data_prevista AS dataPrevista, o.data_conclusao AS dataConclusao,
                o.custo_estimado AS custoEstimado,
                (SELECT COALESCE(-SUM(l.valor_centavos), 0) FROM lancamento l WHERE ${VINCULADAS("l", "o.id", v.publico)}) AS realizado
         FROM obra o WHERE o.id = ?1`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT h.de, h.para, h.observacao, datetime(h.quando, '-3 hours') AS quando, ${v.publico ? "'síndico'" : "COALESCE(u.nome, 'sistema')"} AS quem
         FROM obra_historico h LEFT JOIN usuario u ON u.id = h.usuario_id WHERE h.obra_id = ?1 ORDER BY h.id`,
      )
      .bind(id),
    db
      .prepare("SELECT id, COALESCE(nome_original, 'arquivo') AS nome, content_type AS contentType, datetime(enviado_em, '-3 hours') AS enviadoEm FROM obra_anexo WHERE obra_id = ?1 ORDER BY id")
      .bind(id),
    db
      .prepare(
        `SELECT l.id, l.data, l.descricao_publica AS descricao, c.nome AS categoria, -l.valor_centavos AS valor,
                l.estorno_de_id IS NOT NULL AS estorno, EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id) AS estornada
         FROM lancamento l JOIN categoria c ON c.id = l.categoria_id
         WHERE ${VINCULADAS("l", "?1", v.publico)} ORDER BY l.data, l.id`,
      )
      .bind(id),
  ]);
  const o = obra!.results[0] as (ObraLista & { descricao: string }) | undefined;
  if (!o) return undefined;
  const lista = (despesas!.results as ObraDetalhe["despesas"]).map((d) => ({ ...d, estorno: !!d.estorno, estornada: !!d.estornada }));
  return {
    ...o,
    // Regra do domínio sobre os lançamentos (despesa = valor negativo); a lista usa o mesmo cálculo em SQL.
    realizado: custoRealizado(lista.map((d) => ({ valor: -d.valor }))),
    historico: hist!.results as ObraDetalhe["historico"],
    anexos: anexos!.results as ObraDetalhe["anexos"],
    despesas: lista,
  };
}

export async function criarObra(db: D1Database, d: DadosObra, usuarioId: number): Promise<number> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO obra (titulo, descricao, local, prioridade, custo_estimado, data_prevista, criada_por)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      )
      .bind(d.titulo, d.descricao, d.local, d.prioridade, d.custoEstimado, d.dataPrevista, usuarioId),
    db.prepare("INSERT INTO obra_historico (obra_id, de, para, usuario_id) VALUES ((SELECT MAX(id) FROM obra), NULL, 'PROPOSTA', ?1)").bind(usuarioId),
    auditar(db, { usuarioId, acao: "INCLUIR", entidade: "obra", depois: d }),
  ]);
  const r = await db.prepare("SELECT MAX(id) AS id FROM obra WHERE criada_por = ?1").bind(usuarioId).first<{ id: number }>();
  return r!.id;
}

export async function editarObra(db: D1Database, id: number, d: DadosObra, usuarioId: number): Promise<boolean> {
  const antes = await db
    .prepare("SELECT titulo, descricao, local, prioridade, custo_estimado AS custoEstimado, data_prevista AS dataPrevista FROM obra WHERE id = ?1")
    .bind(id)
    .first();
  if (!antes) return false;
  await db.batch([
    db
      .prepare("UPDATE obra SET titulo = ?2, descricao = ?3, local = ?4, prioridade = ?5, custo_estimado = ?6, data_prevista = ?7 WHERE id = ?1")
      .bind(id, d.titulo, d.descricao, d.local, d.prioridade, d.custoEstimado, d.dataPrevista),
    auditar(db, { usuarioId, acao: "ALTERAR", entidade: "obra", antes: { id, ...antes }, depois: { id, ...d } }),
  ]);
  return true;
}

/** Muda a situação, grava histórico (data, quem, observação) e auditoria. Concluir marca a data; reabrir limpa. */
export async function mudarSituacao(
  db: D1Database,
  id: number,
  p: { para: Situacao; observacao: string; reabrir: boolean; dataConclusao?: string | null },
  usuarioId: number,
  hoje: string,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const o = await db.prepare("SELECT situacao, data_conclusao AS dataConclusao FROM obra WHERE id = ?1").bind(id).first<{ situacao: Situacao; dataConclusao: string | null }>();
  if (!o) return { ok: false, erro: "Obra não encontrada." };
  const observacao = p.observacao.replace(/\s+/g, " ").trim();
  const erro = validarTransicao({ de: o.situacao, para: p.para, observacao, reabrir: p.reabrir });
  if (erro) return { ok: false, erro };
  const conclusao = p.para === "CONCLUIDA" ? (p.dataConclusao || hoje) : p.reabrir ? null : o.dataConclusao;
  // Tudo condicionado à situação lida: no clique duplo (ou outra aba), o segundo pedido não grava nada.
  const ainda = "(SELECT situacao FROM obra WHERE id = ?1) = ?2";
  const r = await db.batch([
    db
      .prepare(`INSERT INTO obra_historico (obra_id, de, para, observacao, usuario_id) SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${ainda}`)
      .bind(id, o.situacao, p.para, observacao || null, usuarioId),
    db
      .prepare(`INSERT INTO auditoria (usuario_id, acao, entidade, antes, depois) SELECT ?3, ?4, 'obra', ?5, ?6 WHERE ${ainda}`)
      .bind(
        id,
        o.situacao,
        usuarioId,
        p.reabrir ? "REABRIR" : "MUDAR_SITUACAO",
        JSON.stringify({ id, situacao: o.situacao, dataConclusao: o.dataConclusao }),
        JSON.stringify({ id, situacao: p.para, dataConclusao: conclusao, observacao: observacao || null }),
      ),
    db.prepare("UPDATE obra SET situacao = ?3, data_conclusao = ?4 WHERE id = ?1 AND situacao = ?2").bind(id, o.situacao, p.para, conclusao),
  ]);
  if (!(r[2] as { meta: { changes: number } }).meta.changes) return { ok: false, erro: "A obra foi alterada enquanto você editava. Confira e tente de novo." };
  return { ok: true };
}

export async function anexarArquivo(
  env: { DB: D1Database; ARQUIVOS: R2Bucket },
  obraId: number,
  arquivo: ArquivoComprovante,
  usuarioId: number,
): Promise<boolean> {
  const existe = await env.DB.prepare("SELECT 1 FROM obra WHERE id = ?1").bind(obraId).first();
  if (!existe) return false;
  const ext = TIPOS_COMPROVANTE[arquivo.type] ?? "bin";
  const caminho = `obras/${obraId}/${crypto.randomUUID()}.${ext}`;
  await env.ARQUIVOS.put(caminho, arquivo.bytes, { httpMetadata: { contentType: arquivo.type } });
  await env.DB.batch([
    env.DB
      .prepare("INSERT INTO obra_anexo (obra_id, arquivo_path, content_type, nome_original, enviado_por) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(obraId, caminho, arquivo.type, arquivo.nome.slice(0, 120), usuarioId),
    auditar(env.DB, { usuarioId, acao: "ANEXAR", entidade: "obra_anexo", depois: { obra: obraId, arquivo: caminho } }),
  ]);
  return true;
}

/** Anexo da obra; para o morador vale o mesmo (obras são públicas). */
export async function obterAnexo(db: D1Database, obraId: number, anexoId: number) {
  return db
    .prepare("SELECT arquivo_path, content_type FROM obra_anexo WHERE id = ?1 AND obra_id = ?2")
    .bind(anexoId, obraId)
    .first<{ arquivo_path: string; content_type: string }>();
}

/** Liga uma despesa já lançada à obra (o lançamento não muda). Uma despesa só pode estar em uma obra. */
export async function vincularDespesa(db: D1Database, obraId: number, lancamentoId: number, usuarioId: number): Promise<{ ok: true } | { ok: false; erro: string }> {
  const l = await db
    .prepare(
      `SELECT l.tipo, l.estorno_de_id AS estornoDe, EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id) AS estornado,
              (SELECT d.obra_id FROM obra_despesa d WHERE d.lancamento_id = l.id) AS obraAtual,
              EXISTS (SELECT 1 FROM obra WHERE id = ?2) AS obraExiste
       FROM lancamento l WHERE l.id = ?1`,
    )
    .bind(lancamentoId, obraId)
    .first<{ tipo: string; estornoDe: number | null; estornado: number; obraAtual: number | null; obraExiste: number }>();
  if (!l) return { ok: false, erro: "Despesa não encontrada." };
  if (!l.obraExiste) return { ok: false, erro: "Obra não encontrada." };
  if (l.tipo !== "DESPESA" || l.estornoDe) return { ok: false, erro: "Só despesas podem ser ligadas a uma obra." };
  if (l.estornado) return { ok: false, erro: "Despesa estornada não entra no custo da obra." };
  if (l.obraAtual !== null) return { ok: false, erro: l.obraAtual === obraId ? "Esta despesa já está nesta obra." : `Esta despesa já está ligada à obra ${l.obraAtual}.` };
  try {
    await db.batch([
      db.prepare("INSERT INTO obra_despesa (lancamento_id, obra_id, vinculada_por) VALUES (?1, ?2, ?3)").bind(lancamentoId, obraId, usuarioId),
      auditar(db, { usuarioId, acao: "VINCULAR_DESPESA", entidade: "obra_despesa", depois: { obra: obraId, lancamento: lancamentoId } }),
    ]);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return { ok: false, erro: "Esta despesa já está ligada a uma obra." };
    throw e;
  }
  return { ok: true };
}

export async function desvincularDespesa(db: D1Database, obraId: number, lancamentoId: number, usuarioId: number): Promise<boolean> {
  const r = await db.batch([
    db.prepare("DELETE FROM obra_despesa WHERE lancamento_id = ?1 AND obra_id = ?2").bind(lancamentoId, obraId),
    auditar(db, { usuarioId, acao: "DESVINCULAR_DESPESA", entidade: "obra_despesa", antes: { obra: obraId, lancamento: lancamentoId } }),
  ]);
  return (r[0] as { meta: { changes: number } }).meta.changes > 0;
}

/** Despesas ativas ainda sem obra, mais recentes primeiro (para o síndico vincular). */
export async function despesasSemObra(db: D1Database) {
  const r = await db
    .prepare(
      `SELECT l.id, l.data, l.descricao_publica AS descricao, c.nome AS categoria, -l.valor_centavos AS valor
       FROM lancamento l JOIN categoria c ON c.id = l.categoria_id
       WHERE l.tipo = 'DESPESA' AND l.estorno_de_id IS NULL AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)
         AND NOT EXISTS (SELECT 1 FROM obra_despesa d WHERE d.lancamento_id = l.id)
       ORDER BY l.data DESC, l.id DESC LIMIT 200`,
    )
    .all<{ id: number; data: string; descricao: string; categoria: string; valor: number }>();
  return r.results;
}

/** Reclassificação (estorno + novo): o vínculo com a obra acompanha o lançamento novo, como o comprovante. */
export function copiarVinculoObra(db: D1Database, deId: number, novoIdSql: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO obra_despesa (lancamento_id, obra_id, vinculada_em, vinculada_por)
       SELECT ${novoIdSql}, obra_id, vinculada_em, vinculada_por FROM obra_despesa WHERE lancamento_id = ?1`,
    )
    .bind(deId);
}
