import { lerOfx, lerSaldoAplicacao, type ExtratoOfx, type SaldoAplicacaoLido } from "../domain/ofx";
import { statementPosicao } from "./fundo";
import { planejarImportacao, validarExtrato, type PlanoImportacao } from "../domain/importacao";
import { auditar } from "./auditoria";
import { CATEGORIA, CONTA, listarCategorias } from "./categorias";
import { planejarClassificacao, type Classificacao, type LancamentoPlanejado } from "../domain/classificacao";
import { classificacaoAutomatica, sugerir } from "../domain/sugestao";
import { alocarPagamento } from "../domain/reembolsos";
import { carregarContexto } from "./classificacao";
import { recalcularReembolsos } from "./reembolsos";

export interface ArquivoRecebido {
  nome: string;
  bytes: ArrayBuffer;
}

export type ResultadoImportacao =
  | { ok: true; nome: string; extrato: ExtratoOfx; plano: PlanoImportacao; automaticas: number; aClassificar: number }
  | { ok: true; nome: string; somentePosicao: SaldoAplicacaoLido }
  | { ok: false; nome: string; erro: string };

/** Lê o arquivo enviado. O Nubank exporta em UTF-8; arquivos antigos podem vir em Latin-1. */
export function lerArquivo(
  a: ArquivoRecebido,
): { ok: true; extrato: ExtratoOfx } | { ok: true; somentePosicao: SaldoAplicacaoLido } | { ok: false; erro: string } {
  let texto: string;
  try {
    texto = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(a.bytes);
  } catch {
    texto = new TextDecoder("windows-1252").decode(a.bytes);
  }
  texto = texto.replace(/^\uFEFF/, "");
  try {
    return { ok: true, extrato: lerOfx(texto) };
  } catch (e) {
    // #57: extrato só da aplicação (RDB/Caixinha), sem transações da conta corrente → só a posição do fundo.
    if (!/<BANKTRANLIST>/i.test(texto)) {
      const posicao = lerSaldoAplicacao(texto);
      if (posicao) return { ok: true, somentePosicao: posicao };
    }
    return { ok: false, erro: `Não é um extrato OFX válido (${e instanceof Error ? e.message : String(e)}).` };
  }
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Importa um extrato já lido. Tudo (importação, linhas, lançamentos automáticos e auditoria) num só batch. */
export async function importarExtrato(
  env: { DB: D1Database; ARQUIVOS: R2Bucket },
  arquivo: ArquivoRecebido,
  extrato: ExtratoOfx,
  usuarioId: number,
): Promise<ResultadoImportacao> {
  const db = env.DB;
  const competencia = extrato.inicio.slice(0, 7);

  const [conta, fechada, existentes, rendimento] = await db.batch([
    db.prepare("SELECT acctid FROM importacao WHERE acctid IS NOT NULL ORDER BY id LIMIT 1"),
    db.prepare("SELECT 1 FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA'").bind(competencia),
    db
      .prepare("SELECT fitid FROM linha_extrato WHERE fitid IN (SELECT value FROM json_each(?1))")
      .bind(JSON.stringify(extrato.transacoes.map((t) => t.fitid))),
    db
      .prepare(
        `SELECT COALESCE(SUM(l.valor_centavos),0) AS total FROM lancamento l JOIN categoria c ON c.id = l.categoria_id
         WHERE l.origem = 'SISTEMA' AND c.nome = ?1 AND l.conta_id = ?2 AND substr(l.data,1,7) = ?3`,
      )
      .bind(CATEGORIA.RENDIMENTO_CONTA, CONTA.CORRENTE, competencia),
  ]);

  const acctid = (conta!.results[0] as { acctid: string } | undefined)?.acctid ?? null;
  const invalido = validarExtrato(extrato, acctid);
  if (invalido) return { ok: false, nome: arquivo.nome, erro: invalido };
  if (fechada!.results.length) return { ok: false, nome: arquivo.nome, erro: `O mês ${competencia} já está fechado.` };

  const fitids = new Set((existentes!.results as { fitid: string }[]).map((r) => r.fitid));
  const plano = planejarImportacao(extrato, fitids, (rendimento!.results[0] as { total: number }).total);

  const sha = await sha256(arquivo.bytes);
  const caminho = `ofx/${competencia}/${sha}.ofx`;
  await env.ARQUIVOS.put(caminho, arquivo.bytes, {
    httpMetadata: { contentType: "application/x-ofx" },
    customMetadata: { nomeOriginal: arquivo.nome },
  });

  const ID_IMPORTACAO = "(SELECT MAX(id) FROM importacao)";
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO importacao (conta_id, arquivo_path, periodo_inicio, periodo_fim, saldo_final_arquivo,
                                 rendimento_arquivo, importado_por, acctid, arquivo_sha256)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      )
      .bind(CONTA.CORRENTE, caminho, extrato.inicio, extrato.fim, extrato.saldoFinal, extrato.rendimento, usuarioId, extrato.conta, sha),
  ];

  // Todo movimento vira lançamento: o que o sistema reconhece com segurança já entra classificado;
  // o resto entra como "A classificar" e vai para a fila.
  const [ctx, categorias] = await Promise.all([carregarContexto(db), listarCategorias(db)]);
  const ID_LINHA = "(SELECT id FROM linha_extrato WHERE fitid = ?1)";
  let automaticas = 0;
  let aClassificar = 0;
  const casasReembolso = new Set<number>();
  for (const t of plano.novas) {
    const estorno = plano.estornos.has(t.fitid);
    let c: Classificacao = { tipo: "A_CLASSIFICAR" };
    let lancs: LancamentoPlanejado[] = [];
    let pagamentos: { reembolsoId: number; valor: number }[] = [];
    if (estorno) {
      lancs = [{ conta: CONTA.CORRENTE, data: t.data, tipo: "MOVIMENTACAO", categoria: CATEGORIA.ESTORNO_BANCO, valor: t.valor, descricao: "Pix devolvido pelo banco", unidadeId: null }];
    } else {
      const auto = classificacaoAutomatica(sugerir(t, ctx));
      const p = auto ? planejarClassificacao(t, auto, categorias) : undefined;
      if (auto && p?.ok) {
        if (auto.tipo === "REEMBOLSO") {
          const abertos = (ctx.reembolsosAbertos ?? []).filter((r) => r.unidadeId === auto.unidadeId);
          const aloc = alocarPagamento(t.valor, abertos);
          if (aloc.ok) {
            pagamentos = aloc.pagamentos;
            for (const x of pagamentos) abertos.find((r) => r.id === x.reembolsoId)!.saldo -= x.valor;
            ctx.reembolsosAbertos = (ctx.reembolsosAbertos ?? []).filter((r) => r.saldo > 0);
            casasReembolso.add(auto.unidadeId);
            c = auto;
            lancs = p.valor;
          }
        } else {
          c = auto;
          lancs = p.valor;
        }
      }
      if (c.tipo === "A_CLASSIFICAR") {
        const prov = planejarClassificacao(t, c, categorias);
        lancs = prov.ok ? prov.valor : [];
        aClassificar++;
      } else {
        automaticas++;
      }
    }

    const classificada = estorno || c.tipo !== "A_CLASSIFICAR";
    stmts.push(
      db
        .prepare(
          `INSERT INTO linha_extrato (importacao_id, fitid, data, valor, memo, status, versao)
           VALUES (${ID_IMPORTACAO}, ?1, ?2, ?3, ?4, ?5, ?6)`,
        )
        .bind(t.fitid, t.data, t.valor, t.memo, classificada ? "CLASSIFICADA" : "A_CLASSIFICAR", crypto.randomUUID()),
    );
    for (const l of lancs) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, linha_extrato_id, criado_por, unidade_id)
             VALUES (?2, ?3, ?4, (SELECT id FROM categoria WHERE nome = ?5), ?6, ?7, 'OFX', ${ID_LINHA}, ?8, ?9)`,
          )
          .bind(t.fitid, l.conta, l.data, l.tipo, l.categoria, l.valor, l.descricao, usuarioId, l.unidadeId),
      );
    }
    for (const x of pagamentos) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO reembolso_pagamento (reembolso_id, lancamento_id, valor_centavos)
             SELECT ?2, id, ?3 FROM lancamento WHERE linha_extrato_id = ${ID_LINHA} AND conta_id = 1 ORDER BY id DESC LIMIT 1`,
          )
          .bind(t.fitid, x.reembolsoId, x.valor),
      );
    }
  }
  for (const u of casasReembolso) stmts.push(recalcularReembolsos(db, u));

  if (plano.rendimento !== 0) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, criado_por)
           VALUES (?1, ?2, 'RECEITA', (SELECT id FROM categoria WHERE nome = ?3), ?4, ?5, 'SISTEMA', ?6)`,
        )
        .bind(CONTA.CORRENTE, extrato.fim, CATEGORIA.RENDIMENTO_CONTA, plano.rendimento, "Rendimento da conta", usuarioId),
    );
  }

  stmts.push(
    auditar(db, {
      usuarioId,
      acao: "IMPORTAR",
      entidade: "importacao",
      depois: {
        arquivo: caminho,
        periodo: [extrato.inicio, extrato.fim],
        novas: plano.novas.length,
        repetidas: plano.repetidas,
        estornos: plano.estornos.size,
        automaticas,
        aClassificar,
        rendimento: plano.rendimento,
        saldoFinal: extrato.saldoFinal,
        saldoAplicacao: extrato.saldoAplicacao,
      },
    }),
  );
  // #57: o arquivo trouxe o saldo da aplicação → atualiza o card do fundo sozinho.
  if (extrato.saldoAplicacao) {
    stmts.push(statementPosicao(db, { ...extrato.saldoAplicacao, origem: "EXTRATO", usuarioId, importacaoIdSql: ID_IMPORTACAO }));
  }

  await db.batch(stmts);
  return { ok: true, nome: arquivo.nome, extrato, plano, automaticas, aClassificar };
}

export async function contarPendentes(db: D1Database): Promise<number> {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM linha_extrato WHERE status = 'A_CLASSIFICAR'").first<{ n: number }>();
  return r?.n ?? 0;
}

export interface ImportacaoResumo {
  id: number;
  periodo_inicio: string;
  periodo_fim: string;
  saldo_final_arquivo: number;
  importado_em: string;
  linhas: number;
}

export async function ultimasImportacoes(db: D1Database, limite = 6): Promise<ImportacaoResumo[]> {
  const r = await db
    .prepare(
      `SELECT i.id, i.periodo_inicio, i.periodo_fim, i.saldo_final_arquivo, datetime(i.importado_em, '-3 hours') AS importado_em,
              (SELECT COUNT(*) FROM linha_extrato l WHERE l.importacao_id = i.id) AS linhas
       FROM importacao i ORDER BY i.periodo_fim DESC, i.id DESC LIMIT ?1`,
    )
    .bind(limite)
    .all<ImportacaoResumo>();
  return r.results;
}

/** #57: arquivo só da aplicação: grava a posição do fundo (origem extrato do banco) e audita. */
export async function importarPosicao(db: D1Database, nome: string, posicao: SaldoAplicacaoLido, usuarioId: number): Promise<ResultadoImportacao> {
  await db.batch([
    statementPosicao(db, { ...posicao, origem: "EXTRATO", usuarioId }),
    auditar(db, { usuarioId, acao: "IMPORTAR_SALDO_FUNDO", entidade: "posicao_aplicacao", depois: { arquivo: nome, ...posicao } }),
  ]);
  return { ok: true, nome, somentePosicao: posicao };
}
