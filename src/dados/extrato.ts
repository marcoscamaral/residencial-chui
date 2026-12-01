import { lerOfx, type ExtratoOfx } from "../domain/ofx";
import { planejarImportacao, validarExtrato, type PlanoImportacao } from "../domain/importacao";
import { auditar } from "./auditoria";
import { CATEGORIA, CONTA } from "./categorias";

export interface ArquivoRecebido {
  nome: string;
  bytes: ArrayBuffer;
}

export type ResultadoImportacao =
  | { ok: true; nome: string; extrato: ExtratoOfx; plano: PlanoImportacao }
  | { ok: false; nome: string; erro: string };

/** Lê o arquivo enviado. O Nubank exporta em UTF-8; arquivos antigos podem vir em Latin-1. */
export function lerArquivo(a: ArquivoRecebido): { ok: true; extrato: ExtratoOfx } | { ok: false; erro: string } {
  let texto: string;
  try {
    texto = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(a.bytes);
  } catch {
    texto = new TextDecoder("windows-1252").decode(a.bytes);
  }
  try {
    return { ok: true, extrato: lerOfx(texto.replace(/^﻿/, "")) };
  } catch (e) {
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

  for (const t of plano.novas) {
    const estorno = plano.estornos.has(t.fitid);
    stmts.push(
      db
        .prepare(
          `INSERT INTO linha_extrato (importacao_id, fitid, data, valor, memo, status)
           VALUES (${ID_IMPORTACAO}, ?1, ?2, ?3, ?4, ?5)`,
        )
        .bind(t.fitid, t.data, t.valor, t.memo, estorno ? "CLASSIFICADA" : "A_CLASSIFICAR"),
    );
    if (estorno) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, linha_extrato_id, criado_por)
             VALUES (?1, ?2, 'MOVIMENTACAO', (SELECT id FROM categoria WHERE nome = ?3), ?4, ?5, 'OFX',
                     (SELECT id FROM linha_extrato WHERE fitid = ?6), ?7)`,
          )
          .bind(CONTA.CORRENTE, t.data, CATEGORIA.ESTORNO_BANCO, t.valor, "Pix devolvido pelo banco", t.fitid, usuarioId),
      );
    }
  }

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
        rendimento: plano.rendimento,
        saldoFinal: extrato.saldoFinal,
      },
    }),
  );

  await db.batch(stmts);
  return { ok: true, nome: arquivo.nome, extrato, plano };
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
