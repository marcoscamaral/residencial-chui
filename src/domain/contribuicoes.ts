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

// ===== Geração das contribuições (RN01) e reajuste =====

export interface Vigencia {
  /** AAAA-MM */
  vigenteDesde: Competencia;
  valor: Centavos;
}

/** Valor da contribuição num mês: a vigência mais recente que já começou. */
export function valorVigente(competencia: Competencia, vigencias: Vigencia[]): Centavos | undefined {
  let atual: Vigencia | undefined;
  for (const v of vigencias) {
    if (v.vigenteDesde <= competencia && (!atual || v.vigenteDesde > atual.vigenteDesde)) atual = v;
  }
  return atual?.valor;
}

/** Contribuições devidas de cada mês, do início da primeira vigência até `ate` (inclusive). */
export function contribuicoesDevidas(ate: Competencia, vigencias: Vigencia[]): { competencia: Competencia; valor: Centavos }[] {
  if (!vigencias.length) return [];
  const inicio = vigencias.map((v) => v.vigenteDesde).sort()[0]!;
  if (ate < inicio) return [];
  return competencias(inicio, ate).map((c) => ({ competencia: c, valor: valorVigente(c, vigencias)! }));
}

/** Reajuste: só vale a partir de um mês futuro; meses já gerados mantêm o valor. */
export function validarReajuste(
  entrada: { vigenteDesde: string; valor: string },
  competenciaAtual: Competencia,
): { ok: true; valor: Vigencia } | { ok: false; erro: string } {
  const vigenteDesde = entrada.vigenteDesde.trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(vigenteDesde)) return { ok: false, erro: "Informe o mês de início (AAAA-MM)." };
  if (vigenteDesde <= competenciaAtual) return { ok: false, erro: "O reajuste precisa começar num mês futuro." };
  const texto = entrada.valor.trim().replace(/^R\$\s*/, "");
  if (!/^\d{1,5}([.,]\d{1,2})?$/.test(texto)) return { ok: false, erro: "Valor inválido." };
  const [inteiro, frac = ""] = texto.replace(",", ".").split(".");
  const valor = Number(inteiro) * 100 + Number(frac.padEnd(2, "0"));
  if (valor <= 0) return { ok: false, erro: "O valor precisa ser maior que zero." };
  return { ok: true, valor: { vigenteDesde, valor } };
}
