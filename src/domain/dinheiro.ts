/**
 * Dinheiro é sempre tratado em centavos inteiros (number inteiro).
 * Nunca usar ponto flutuante para somar ou comparar valores.
 */
export type Centavos = number;

/** Converte "120.00", "-81.24" ou "1.234,56" em centavos. */
export function paraCentavos(texto: string): Centavos {
  const limpo = texto.trim();
  const normalizado = limpo.includes(",")
    ? limpo.replace(/\./g, "").replace(",", ".")
    : limpo;
  if (!/^-?\d+(\.\d{1,2})?$/.test(normalizado)) {
    throw new Error(`Valor monetário inválido: "${texto}"`);
  }
  const negativo = normalizado.startsWith("-");
  const [inteiro, frac = ""] = normalizado.replace("-", "").split(".");
  const centavos = Number(inteiro) * 100 + Number(frac.padEnd(2, "0"));
  return negativo ? -centavos : centavos;
}

/** Formata centavos como "R$ 1.234,56". */
export function formatarBRL(valor: Centavos): string {
  const negativo = valor < 0;
  const abs = Math.abs(valor);
  const reais = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const cents = (abs % 100).toString().padStart(2, "0");
  return `${negativo ? "-" : ""}R$ ${reais},${cents}`;
}
