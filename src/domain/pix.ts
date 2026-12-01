/**
 * Interpreta o MEMO de Pix do Nubank, por exemplo:
 * "Transferência recebida pelo Pix - FULANO DE TAL - •••.123.456-•• - BANCO X (0001) Agência: 1 Conta: 2-3"
 * "Transferência enviada pelo Pix - Fulano (Transferência enviada)"
 */
export interface Pix {
  direcao: "recebido" | "enviado";
  /** Nome normalizado: maiúsculo, sem acentos e sem espaços duplicados */
  nome: string;
  /** Fragmento do CPF/CNPJ como vem no extrato, ex. "•••.123.456-••" (quando houver) */
  documento?: string;
}

export function normalizarNome(nome: string): string {
  return nome
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

export function lerPix(memo: string): Pix | undefined {
  const m = /^Transfer[eê]ncia (recebida|enviada) pelo Pix(?: - (.*))?$/i.exec(memo.trim());
  if (!m) return undefined;
  const direcao = m[1]!.toLowerCase() === "recebida" ? "recebido" : "enviado";
  const partes = (m[2] ?? "").split(" - ").map((p) => p.trim());
  const nome = normalizarNome(partes[0] ?? "");
  const doc = partes.find((p) => /^(•••\.\d{3}\.\d{3}-••|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})$/.test(p));
  return { direcao, nome, ...(doc ? { documento: doc } : {}) };
}

/** Versão curta do MEMO para listas do síndico: "Pix recebido · FULANO · •••.123.456-••". */
export function resumirMemo(memo: string): string {
  const pix = lerPix(memo);
  if (!pix) return memo.trim();
  return [pix.direcao === "recebido" ? "Pix recebido" : "Pix enviado", pix.nome || undefined, pix.documento]
    .filter(Boolean)
    .join(" · ");
}
