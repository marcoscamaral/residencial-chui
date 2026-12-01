import type { Centavos } from "./dinheiro";
import type { Competencia } from "./calendario";

/**
 * Relatório de pendências por casa (RN13). Só o síndico gera; cada casa recebe só o próprio extrato.
 * Valor a acertar = meses em aberto − reembolsos que o condomínio deve à casa − créditos sem baixa.
 */
export interface PendenciaCasa {
  unidadeId: number;
  meses: { competencia: Competencia; devido: Centavos }[];
  emAberto: Centavos;
  aReembolsar: Centavos;
  credito: Centavos;
  /** > 0: a casa deve; < 0: o condomínio deve à casa */
  aAcertar: Centavos;
}

export function montarPendencias(
  casas: number[],
  meses: { unidadeId: number; competencia: Competencia; devido: Centavos }[],
  reembolsos: { unidadeId: number; saldo: Centavos }[],
  creditos: { unidadeId: number; disponivel: Centavos }[],
): PendenciaCasa[] {
  return casas.map((unidadeId) => {
    const m = meses
      .filter((x) => x.unidadeId === unidadeId && x.devido > 0)
      .sort((a, b) => a.competencia.localeCompare(b.competencia))
      .map(({ competencia, devido }) => ({ competencia, devido }));
    const emAberto = m.reduce((s, x) => s + x.devido, 0);
    const aReembolsar = reembolsos.filter((r) => r.unidadeId === unidadeId).reduce((s, r) => s + r.saldo, 0);
    const credito = creditos.filter((c) => c.unidadeId === unidadeId).reduce((s, c) => s + c.disponivel, 0);
    return { unidadeId, meses: m, emAberto, aReembolsar, credito, aAcertar: emAberto - aReembolsar - credito };
  });
}

/** Agrupa meses consecutivos para leitura: "jan/2025 a mar/2025, jun/2025". */
export function faixasDeMeses(competencias: Competencia[]): string {
  const nome = (c: string) => {
    const [a, m] = c.split("-");
    return `${["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"][Number(m) - 1]}/${a}`;
  };
  const prox = (c: string) => {
    const [a, m] = c.split("-").map(Number) as [number, number];
    return m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, "0")}`;
  };
  const ord = [...competencias].sort();
  const faixas: string[] = [];
  let i = 0;
  while (i < ord.length) {
    let j = i;
    while (j + 1 < ord.length && ord[j + 1] === prox(ord[j]!)) j++;
    faixas.push(i === j ? nome(ord[i]!) : `${nome(ord[i]!)} a ${nome(ord[j]!)}`);
    i = j + 1;
  }
  return faixas.join(", ");
}
