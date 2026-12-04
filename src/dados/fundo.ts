import { ultimoDiaDoMes } from "../domain/fechamento";
import { dataDeReferencia, saldoDoFundo, saldoPublicadoDoFundo, type OrigemPosicao, type PosicaoFundo, type SaldoDoFundo } from "../domain/fundo";
import { auditar } from "./auditoria";

const CONTA_APLICACAO = 2;

/** Posições conhecidas do fundo: saldos dos fechamentos + posições lidas do extrato ou informadas pelo síndico. */
export async function posicoesFundo(db: D1Database, ate: string): Promise<PosicaoFundo[]> {
  const [fech, outras] = await db.batch([
    db.prepare("SELECT competencia, saldo FROM saldo_fechamento WHERE conta_id = ?1").bind(CONTA_APLICACAO),
    db.prepare("SELECT data, valor_centavos AS valor, origem FROM posicao_aplicacao WHERE data <= ?1").bind(ate),
  ]);
  return [
    ...(fech!.results as { competencia: string; saldo: number }[])
      .map((f) => ({ data: ultimoDiaDoMes(f.competencia), valor: f.saldo, origem: "FECHAMENTO" as const }))
      .filter((p) => p.data <= ate),
    ...(outras!.results as PosicaoFundo[]),
  ];
}

/** #57: saldo do fundo de reserva no último dia do mês anterior a `hoje` (painel do síndico, com prévia). */
export async function saldoFundoEmTela(db: D1Database, hoje: string): Promise<SaldoDoFundo> {
  const ref = dataDeReferencia(hoje);
  const [posicoes, [movs, fechado]] = await Promise.all([
    posicoesFundo(db, ref),
    db.batch([
      db.prepare("SELECT data, valor_centavos AS valor FROM lancamento WHERE conta_id = ?1 AND data <= ?2").bind(CONTA_APLICACAO, ref),
      db.prepare("SELECT 1 FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA'").bind(ref.slice(0, 7)),
    ]),
  ]);
  return saldoDoFundo({
    hoje,
    posicoes,
    movimentos: movs!.results as { data: string; valor: number }[],
    mesFechado: fechado!.results.length > 0,
  });
}

/** #64: card do morador (e da pré-visualização): saldo do fechamento do último mês publicado, ou nada. */
export async function saldoFundoPublicado(db: D1Database, hoje: string): Promise<SaldoDoFundo | undefined> {
  const [fech, pub] = await db.batch([
    db.prepare("SELECT competencia, saldo FROM saldo_fechamento WHERE conta_id = ?1").bind(CONTA_APLICACAO),
    db.prepare("SELECT ano_mes FROM competencia WHERE status = 'FECHADA' AND publicada_em IS NOT NULL"),
  ]);
  return saldoPublicadoDoFundo({
    hoje,
    publicados: (pub!.results as { ano_mes: string }[]).map((r) => r.ano_mes),
    fechamentos: fech!.results as { competencia: string; saldo: number }[],
  });
}

/**
 * Grava uma posição (EXTRATO ou AVULSA). Mesma data e origem: a nova substitui (o arquivo ou o valor foi corrigido).
 * Uma posição de data mais antiga nunca substitui uma mais nova: cada data é uma linha, e vale a mais nova.
 */
export function statementPosicao(
  db: D1Database,
  p: { data: string; valor: number; origem: Exclude<OrigemPosicao, "FECHAMENTO">; usuarioId: number; importacaoIdSql?: string },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO posicao_aplicacao (data, valor_centavos, origem, criada_por, importacao_id) VALUES (?1, ?2, ?3, ?4, ${p.importacaoIdSql ?? "NULL"})
       ON CONFLICT (data, origem) DO UPDATE SET valor_centavos = excluded.valor_centavos, criada_por = excluded.criada_por,
         importacao_id = excluded.importacao_id, criada_em = datetime('now')`,
    )
    .bind(p.data, p.valor, p.origem, p.usuarioId);
}

/** Posição avulsa informada pelo síndico ("Atualizar saldo do fundo"). Não gera lançamento; grava auditoria. */
export async function informarPosicao(db: D1Database, p: { data: string; valor: number; usuarioId: number }): Promise<void> {
  const anterior = await db
    .prepare("SELECT valor_centavos AS valor FROM posicao_aplicacao WHERE data = ?1 AND origem = 'AVULSA'")
    .bind(p.data)
    .first<{ valor: number }>();
  await db.batch([
    statementPosicao(db, { ...p, origem: "AVULSA" }),
    auditar(db, {
      usuarioId: p.usuarioId,
      acao: "INFORMAR_SALDO_FUNDO",
      entidade: "posicao_aplicacao",
      antes: anterior ? { data: p.data, valor: anterior.valor } : undefined,
      depois: { data: p.data, valor: p.valor },
    }),
  ]);
}

/**
 * Valor para pré-preencher o "saldo da aplicação" do fechamento: posição do último dia do mês,
 * lida do extrato do banco (ou, na falta, informada pelo síndico). O síndico só confirma.
 */
export async function saldoSugeridoNoFechamento(db: D1Database, competencia: string): Promise<{ valor: number; origem: OrigemPosicao } | null> {
  const r = await db
    .prepare(
      `SELECT valor_centavos AS valor, origem FROM posicao_aplicacao WHERE data = ?1
       ORDER BY CASE origem WHEN 'EXTRATO' THEN 0 ELSE 1 END LIMIT 1`,
    )
    .bind(ultimoDiaDoMes(competencia))
    .first<{ valor: number; origem: OrigemPosicao }>();
  return r ?? null;
}
