import { paraCentavos, type Centavos } from "./dinheiro";

/** Uma transação lida do extrato OFX. */
export interface TransacaoOfx {
  fitid: string;
  /** Data local no formato AAAA-MM-DD */
  data: string;
  valor: Centavos;
  memo: string;
  tipo: "CREDIT" | "DEBIT" | string;
  /** true quando o FITID termina em ":reversal" (estorno automático do Nubank) */
  estorno: boolean;
}

export interface ExtratoOfx {
  banco: string;
  conta: string;
  /** AAAA-MM-DD */
  inicio: string;
  /** AAAA-MM-DD */
  fim: string;
  saldoFinal: Centavos;
  /** Rendimento líquido informado no BALLIST (não vem como transação) */
  rendimento: Centavos;
  transacoes: TransacaoOfx[];
}

/**
 * Lê um valor de tag OFX. Aceita SGML (OFX 1.x, sem tag de fechamento)
 * e XML (com fechamento).
 */
function tag(bloco: string, nome: string): string | undefined {
  const m = new RegExp(`<${nome}>([^<\\r\\n]*)`, "i").exec(bloco);
  return m?.[1]?.trim();
}

function obrigatoria(bloco: string, nome: string): string {
  const v = tag(bloco, nome);
  if (v === undefined || v === "") throw new Error(`OFX sem a tag <${nome}>`);
  return v;
}

/** "20260601000000[-3:BRT]" -> "2026-06-01" (a data já vem no fuso local) */
function data(ofx: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(ofx);
  if (!m) throw new Error(`Data OFX inválida: "${ofx}"`);
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function blocos(texto: string, nome: string): string[] {
  // Divide pelo início de cada bloco; funciona com ou sem tag de fechamento.
  return texto
    .split(new RegExp(`<${nome}>`, "i"))
    .slice(1)
    .map((b) => b.split(new RegExp(`</${nome}>`, "i"))[0] ?? "");
}

export function lerOfx(texto: string): ExtratoOfx {
  const lista = blocos(texto, "BANKTRANLIST")[0];
  if (lista === undefined) throw new Error("OFX sem lista de transações");

  const transacoes: TransacaoOfx[] = blocos(lista, "STMTTRN").map((b) => {
    const fitid = obrigatoria(b, "FITID");
    return {
      fitid,
      data: data(obrigatoria(b, "DTPOSTED")),
      valor: paraCentavos(obrigatoria(b, "TRNAMT")),
      memo: tag(b, "MEMO") ?? "",
      tipo: tag(b, "TRNTYPE") ?? "",
      estorno: fitid.endsWith(":reversal"),
    };
  });

  const ledger = blocos(texto, "LEDGERBAL")[0] ?? "";
  let rendimento = 0;
  for (const bal of blocos(texto, "BAL")) {
    if ((tag(bal, "NAME") ?? "").toUpperCase() === "RENDIMENTO LIQUIDO") {
      rendimento = paraCentavos(tag(bal, "VALUE") ?? "0");
    }
  }

  return {
    banco: tag(texto, "ORG") ?? "",
    conta: obrigatoria(texto, "ACCTID"),
    inicio: data(obrigatoria(lista, "DTSTART")),
    fim: data(obrigatoria(lista, "DTEND")),
    saldoFinal: paraCentavos(obrigatoria(ledger, "BALAMT")),
    rendimento,
    transacoes,
  };
}

/**
 * Concilia o extrato: saldo anterior + transações + rendimento deve ser
 * igual ao saldo final do arquivo (RN12). Retorna a diferença (0 = ok).
 */
export function diferencaConciliacao(saldoAnterior: Centavos, extrato: ExtratoOfx): Centavos {
  const movimento = extrato.transacoes.reduce((s, t) => s + t.valor, 0);
  return extrato.saldoFinal - (saldoAnterior + movimento + extrato.rendimento);
}

/**
 * Pares de estorno do Nubank: a transação original (FITID X) e o estorno
 * (FITID "X:reversal"). Retorna os FITIDs que se anulam e podem ser
 * classificados automaticamente.
 */
export function paresDeEstorno(transacoes: TransacaoOfx[]): Set<string> {
  const porId = new Map(transacoes.map((t) => [t.fitid, t]));
  const anulados = new Set<string>();
  for (const t of transacoes) {
    if (!t.estorno) continue;
    const original = porId.get(t.fitid.replace(/:reversal$/, ""));
    if (original && original.valor + t.valor === 0) {
      anulados.add(original.fitid);
      anulados.add(t.fitid);
    }
  }
  return anulados;
}
