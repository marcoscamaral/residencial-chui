import type { Centavos } from "./dinheiro";

/** Competência no formato AAAA-MM */
export type Competencia = string;

export interface Credito {
  /** Data do Pix (AAAA-MM-DD) */
  data: string;
  valor: Centavos;
  /** Identificador do lançamento/linha que originou o crédito */
  origem: string;
}

export interface SituacaoMes {
  competencia: Competencia;
  devido: Centavos;
  emAberto: Centavos;
  /** Origens dos créditos usados para quitar este mês */
  quitadoPor: string[];
}

export interface ResultadoAlocacao {
  meses: SituacaoMes[];
  emAberto: Centavos;
  /** Valor recebido além do devido (adiantamento/crédito da casa) */
  credito: Centavos;
}

/** Lista as competências de "inicio" a "fim", inclusive. */
export function competencias(inicio: Competencia, fim: Competencia): Competencia[] {
  const out: Competencia[] = [];
  let [a, m] = inicio.split("-").map(Number) as [number, number];
  const [af, mf] = fim.split("-").map(Number) as [number, number];
  while (a < af || (a === af && m <= mf)) {
    out.push(`${a}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      a++;
    }
  }
  return out;
}

/**
 * RN03: cada crédito quita o mês mais antigo em aberto (FIFO).
 * `valorDoMes` devolve o valor vigente da contribuição em cada competência
 * (permite reajustes com vigência).
 */
export function alocarContribuicoes(
  meses: Competencia[],
  valorDoMes: (c: Competencia) => Centavos,
  creditos: Credito[],
): ResultadoAlocacao {
  const fila = [...creditos]
    .sort((x, y) => x.data.localeCompare(y.data) || x.origem.localeCompare(y.origem))
    .map((c) => ({ ...c, restante: c.valor }));

  let i = 0;
  const resultado: SituacaoMes[] = meses.map((competencia) => {
    const devido = valorDoMes(competencia);
    let falta = devido;
    const quitadoPor: string[] = [];
    while (falta > 0 && i < fila.length) {
      const c = fila[i]!;
      const usado = Math.min(falta, c.restante);
      falta -= usado;
      c.restante -= usado;
      if (!quitadoPor.includes(c.origem)) quitadoPor.push(c.origem);
      if (c.restante === 0) i++;
    }
    return { competencia, devido, emAberto: falta, quitadoPor };
  });

  return {
    meses: resultado,
    emAberto: resultado.reduce((s, m) => s + m.emAberto, 0),
    credito: fila.slice(i).reduce((s, c) => s + c.restante, 0),
  };
}
