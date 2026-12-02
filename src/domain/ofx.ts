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
  /** Saldo da aplicação (fundo de reserva), quando o arquivo traz (#57). O OFX atual da corrente não traz. */
  saldoAplicacao: SaldoAplicacaoLido | null;
}

/** Saldo da aplicação lido do arquivo do banco (#57). */
export interface SaldoAplicacaoLido {
  /** AAAA-MM-DD */
  data: string;
  valor: Centavos;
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
    saldoAplicacao: lerSaldoAplicacao(texto),
  };
}

/** Nome de saldo que indica a aplicação (RDB, Caixinha…), e não o rendimento da conta corrente. */
const NOME_APLICACAO = /\b(RDB|CAIXINHA|CAIXINHAS|APLICACAO|APLICACOES|INVESTIMENTO|INVESTIMENTOS|RESERVA|POUPANCA|CDB)\b/;

function semAcento(t: string): string {
  return t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
}

/**
 * #57: procura o saldo da aplicação no arquivo do banco:
 * - extrato de investimento (INVSTMTRS): soma de MKTVAL das posições (INVPOS), na data DTASOF/DTPRICEASOF;
 * - saldo extra no BALLIST (BAL) cujo nome/descrição é de aplicação (RDB, Caixinha…), nunca o "RENDIMENTO LIQUIDO".
 * Retorna null quando o arquivo não traz (caso do OFX atual da conta corrente do Nubank).
 */
export function lerSaldoAplicacao(texto: string): SaldoAplicacaoLido | null {
  const inv = blocos(texto, "INVSTMTRS")[0];
  if (inv !== undefined) {
    const posicoes = blocos(inv, "INVPOS");
    const valores = posicoes.map((b) => tag(b, "MKTVAL")).filter((v): v is string => !!v);
    if (valores.length) {
      const quando = tag(inv, "DTASOF") ?? posicoes.map((b) => tag(b, "DTPRICEASOF")).filter((d): d is string => !!d).sort().at(-1);
      if (quando) return { data: data(quando), valor: valores.reduce((s, v) => s + paraCentavos(v), 0) };
    }
  }
  const ledger = blocos(texto, "LEDGERBAL")[0] ?? "";
  const lista = blocos(texto, "BANKTRANLIST")[0] ?? "";
  for (const bal of blocos(texto, "BAL")) {
    const nome = semAcento(`${tag(bal, "NAME") ?? ""} ${tag(bal, "DESC") ?? ""}`);
    if (/RENDIMENTO/.test(nome) || !NOME_APLICACAO.test(nome)) continue;
    const valor = tag(bal, "VALUE");
    const quando = tag(bal, "DTASOF") ?? tag(ledger, "DTASOF") ?? tag(lista, "DTEND");
    if (valor && quando) return { data: data(quando), valor: paraCentavos(valor) };
  }
  return null;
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
