import type { Competencia } from "../domain/calendario";
import { mesesDoSemestre, type Semestre } from "../domain/fechamento";
import { planejarReabertura, validarMotivo } from "../domain/reabertura";
import { auditar } from "./auditoria";
import { mesesDoSistema } from "./fechamento";

/** #67: reabre o mês `alvo` (e os fechados depois dele) para correção. */
export async function reabrirMes(
  db: D1Database,
  alvo: Competencia,
  motivoInformado: string,
  usuarioId: number,
): Promise<{ ok: true; meses: Competencia[] } | { ok: false; erro: string }> {
  const v = validarMotivo(motivoInformado);
  if (!v.ok) return v;
  const [meses, gerados] = await Promise.all([
    mesesDoSistema(db),
    db.prepare("SELECT periodo FROM fechamento_semestral").all<{ periodo: string }>(),
  ]);
  const plano = planejarReabertura(meses, alvo, gerados.results.map((g) => g.periodo));
  if (!plano.ok) return plano;

  const linhas = await db
    .prepare(
      `SELECT ano_mes, versao, pdf_path, fechada_em, publicada_em FROM competencia
       WHERE status = 'FECHADA' AND ano_mes IN (SELECT value FROM json_each(?1))`,
    )
    .bind(JSON.stringify(plano.meses))
    .all<{ ano_mes: string; versao: number; pdf_path: string | null; fechada_em: string | null; publicada_em: string | null }>();
  const saldos = await db
    .prepare("SELECT competencia, conta_id AS conta, saldo FROM saldo_fechamento WHERE competencia IN (SELECT value FROM json_each(?1))")
    .bind(JSON.stringify(plano.meses))
    .all<{ competencia: string; conta: number; saldo: number }>();
  const porMes = new Map(linhas.results.map((l) => [l.ano_mes, l]));
  if (plano.meses.some((m) => !porMes.has(m))) return { ok: false, erro: "Este mês já foi reaberto. Atualize a página." };

  // Do mais novo para o mais antigo. A versão vem da leitura acima (VALUES, e não INSERT…SELECT):
  // num clique duplo, a segunda reabertura da mesma versão bate no UNIQUE e o batch inteiro é desfeito.
  const stmts: D1PreparedStatement[] = [];
  for (const c of plano.meses) {
    const l = porMes.get(c)!;
    stmts.push(
      db
        .prepare(
          `INSERT INTO reabertura (competencia, versao, motivo, pedida_em, reaberta_por, pdf_anterior, fechada_em_anterior, estava_publicada, publicada_em_anterior)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
        )
        .bind(c, l.versao, v.motivo, alvo, usuarioId, l.pdf_path, l.fechada_em, l.publicada_em ? 1 : 0, l.publicada_em),
      db
        .prepare(
          `UPDATE competencia SET status = 'ABERTA', fechada_em = NULL, fechada_por = NULL, pdf_path = NULL,
             publicada_em = NULL, publicada_por = NULL
           WHERE ano_mes = ?1 AND status = 'FECHADA' AND versao = ?2`,
        )
        .bind(c, l.versao),
      auditar(db, {
        usuarioId,
        acao: "REABRIR_MES",
        entidade: "competencia",
        antes: {
          competencia: c,
          versao: l.versao,
          fechadaEm: l.fechada_em,
          publicadaEm: l.publicada_em,
          pdf: l.pdf_path,
          saldos: saldos.results.filter((s) => s.competencia === c).map((s) => ({ conta: s.conta, saldo: s.saldo })),
        },
        depois: { competencia: c, status: "ABERTA", motivo: v.motivo, pedidaEm: alvo },
      }),
    );
  }
  try {
    await db.batch(stmts);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return { ok: false, erro: "Este mês já foi reaberto. Atualize a página." };
    throw e;
  }
  return { ok: true, meses: plano.meses };
}

/** #67: reabre o semestre gerado. O PDF fica guardado; o semestre volta a "Gerar PDF" quando os meses estiverem fechados. */
export async function reabrirSemestre(
  db: D1Database,
  semestre: Semestre,
  motivoInformado: string,
  usuarioId: number,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const v = validarMotivo(motivoInformado);
  if (!v.ok) return v;
  const atual = await db
    .prepare("SELECT pdf_path, gerado_em FROM fechamento_semestral WHERE periodo = ?1")
    .bind(semestre)
    .first<{ pdf_path: string; gerado_em: string }>();
  if (!atual) return { ok: false, erro: "Este semestre não está gerado." };
  const ultimo = mesesDoSemestre(semestre)[5]!;
  const pub = await db
    .prepare("SELECT 1 FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA' AND publicada_em IS NOT NULL")
    .bind(ultimo)
    .first();
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO reabertura_semestre (periodo, motivo, reaberta_por, pdf_anterior, gerado_em_anterior, estava_publicado)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        )
        .bind(semestre, v.motivo, usuarioId, atual.pdf_path, atual.gerado_em, pub ? 1 : 0),
      db.prepare("DELETE FROM fechamento_semestral WHERE periodo = ?1 AND pdf_path = ?2").bind(semestre, atual.pdf_path),
      auditar(db, {
        usuarioId,
        acao: "REABRIR_SEMESTRE",
        entidade: "fechamento_semestral",
        antes: { semestre, geradoEm: atual.gerado_em, pdf: atual.pdf_path, publicado: !!pub },
        depois: { semestre, motivo: v.motivo },
      }),
    ]);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return { ok: false, erro: "Este semestre já foi reaberto. Atualize a página." };
    throw e;
  }
  return { ok: true };
}

export interface VersaoAnterior {
  id: number;
  versao: number;
  motivo: string;
  reabertaEm: string;
  fechadaEm: string | null;
  estavaPublicada: boolean;
  pdf: boolean;
}

/** Histórico de reaberturas do mês (versões anteriores), da mais nova para a mais antiga. */
export async function versoesDoMes(db: D1Database, c: Competencia): Promise<VersaoAnterior[]> {
  const r = await db
    .prepare(
      `SELECT id, versao, motivo, datetime(reaberta_em, '-3 hours') AS reaberta_em, datetime(fechada_em_anterior, '-3 hours') AS fechada_em,
              estava_publicada, pdf_anterior
       FROM reabertura WHERE competencia = ?1 ORDER BY versao DESC`,
    )
    .bind(c)
    .all<{ id: number; versao: number; motivo: string; reaberta_em: string; fechada_em: string | null; estava_publicada: number; pdf_anterior: string | null }>();
  return r.results.map((x) => ({
    id: x.id,
    versao: x.versao,
    motivo: x.motivo,
    reabertaEm: x.reaberta_em,
    fechadaEm: x.fechada_em,
    estavaPublicada: x.estava_publicada === 1,
    pdf: !!x.pdf_anterior,
  }));
}

/** PDF de uma versão anterior do mês. `publica`: só versões que os moradores chegaram a ver. */
export async function pdfVersaoAnterior(env: { DB: D1Database; ARQUIVOS: R2Bucket }, c: Competencia, id: number, publica: boolean) {
  const r = await env.DB.prepare(
    `SELECT pdf_anterior FROM reabertura WHERE id = ?1 AND competencia = ?2 AND pdf_anterior IS NOT NULL ${publica ? "AND estava_publicada = 1" : ""}`,
  )
    .bind(id, c)
    .first<{ pdf_anterior: string }>();
  return r ? env.ARQUIVOS.get(r.pdf_anterior) : null;
}

export interface VersaoSemestre {
  id: number;
  motivo: string;
  reabertaEm: string;
  geradoEm: string;
  estavaPublicado: boolean;
}

export async function versoesDoSemestre(db: D1Database, s: Semestre): Promise<VersaoSemestre[]> {
  const r = await db
    .prepare(
      `SELECT id, motivo, datetime(reaberta_em, '-3 hours') AS reaberta_em, datetime(gerado_em_anterior, '-3 hours') AS gerado_em, estava_publicado
       FROM reabertura_semestre WHERE periodo = ?1 ORDER BY id DESC`,
    )
    .bind(s)
    .all<{ id: number; motivo: string; reaberta_em: string; gerado_em: string; estava_publicado: number }>();
  return r.results.map((x) => ({ id: x.id, motivo: x.motivo, reabertaEm: x.reaberta_em, geradoEm: x.gerado_em, estavaPublicado: x.estava_publicado === 1 }));
}

export async function pdfVersaoSemestre(env: { DB: D1Database; ARQUIVOS: R2Bucket }, s: Semestre, id: number, publica: boolean) {
  const r = await env.DB.prepare(
    `SELECT pdf_anterior FROM reabertura_semestre WHERE id = ?1 AND periodo = ?2 ${publica ? "AND estava_publicado = 1" : ""}`,
  )
    .bind(id, s)
    .first<{ pdf_anterior: string }>();
  return r ? env.ARQUIVOS.get(r.pdf_anterior) : null;
}

/** Quantas vezes o semestre já foi gerado (para o nome do PDF da próxima geração). */
export async function geracoesDoSemestre(db: D1Database, s: Semestre): Promise<number> {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM reabertura_semestre WHERE periodo = ?1").bind(s).first<{ n: number }>();
  return r?.n ?? 0;
}

/**
 * Situação de correção vista pelo morador (só o que já foi publicado alguma vez):
 * - EM_CORRECAO: o mês publicado foi reaberto e ainda não foi republicado → o morador vê a versão publicada (PDF);
 * - CORRIGIDA: foi republicado depois de uma correção → mostra quando, o motivo e o link da versão anterior.
 */
export interface CorrecaoPublica {
  competencia: Competencia;
  situacao: "EM_CORRECAO" | "CORRIGIDA";
  motivo: string;
  desde: string;
  /** Republicada em (CORRIGIDA). */
  corrigidaEm: string | null;
  /** Reabertura cuja versão anterior (publicada) o morador pode baixar. */
  versaoId: number;
}

export async function correcoesPublicas(db: D1Database): Promise<CorrecaoPublica[]> {
  const r = await db
    .prepare(
      `SELECT r.id, r.competencia, r.motivo, datetime(r.reaberta_em, '-3 hours') AS reaberta_em,
              k.status, datetime(k.publicada_em, '-3 hours') AS publicada_em
       FROM reabertura r JOIN competencia k ON k.ano_mes = r.competencia
       WHERE r.estava_publicada = 1
         AND r.id = (SELECT MAX(x.id) FROM reabertura x WHERE x.competencia = r.competencia AND x.estava_publicada = 1)
       ORDER BY r.competencia DESC`,
    )
    .all<{ id: number; competencia: string; motivo: string; reaberta_em: string; status: string; publicada_em: string | null }>();
  return r.results.map((x) => {
    const republicada = x.status === "FECHADA" && !!x.publicada_em;
    return {
      competencia: x.competencia,
      situacao: republicada ? "CORRIGIDA" : "EM_CORRECAO",
      motivo: x.motivo,
      desde: x.reaberta_em,
      corrigidaEm: republicada ? x.publicada_em : null,
      versaoId: x.id,
    };
  });
}

/** Mesma ideia para os semestres: semestre publicado que foi reaberto (em correção ou já corrigido). */
export interface CorrecaoSemestre {
  periodo: Semestre;
  situacao: "EM_CORRECAO" | "CORRIGIDA";
  motivo: string;
  desde: string;
  versaoId: number;
}

export async function correcoesSemestrePublicas(db: D1Database, publicados: Set<string>): Promise<CorrecaoSemestre[]> {
  const r = await db
    .prepare(
      `SELECT r.id, r.periodo, r.motivo, datetime(r.reaberta_em, '-3 hours') AS reaberta_em FROM reabertura_semestre r
       WHERE r.estava_publicado = 1 AND r.id = (SELECT MAX(x.id) FROM reabertura_semestre x WHERE x.periodo = r.periodo AND x.estava_publicado = 1)
       ORDER BY r.periodo DESC`,
    )
    .all<{ id: number; periodo: string; motivo: string; reaberta_em: string }>();
  return r.results.map((x) => ({
    periodo: x.periodo,
    situacao: publicados.has(x.periodo) ? "CORRIGIDA" : "EM_CORRECAO",
    motivo: x.motivo,
    desde: x.reaberta_em,
    versaoId: x.id,
  }));
}

/** Reabertura mais recente de um mês aberto (para o aviso na tela de fechamento). */
export async function reaberturaPendente(db: D1Database, c: Competencia) {
  return db
    .prepare(
      `SELECT r.motivo, datetime(r.reaberta_em, '-3 hours') AS reaberta_em, r.estava_publicada, r.pedida_em
       FROM reabertura r JOIN competencia k ON k.ano_mes = r.competencia
       WHERE r.competencia = ?1 AND k.status = 'ABERTA' ORDER BY r.id DESC LIMIT 1`,
    )
    .bind(c)
    .first<{ motivo: string; reaberta_em: string; estava_publicada: number; pedida_em: string }>();
}

