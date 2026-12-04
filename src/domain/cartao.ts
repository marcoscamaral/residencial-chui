import type { Competencia } from "./calendario";
import type { Centavos } from "./dinheiro";
import { mesVizinho } from "./lancamentos";

/**
 * #69: compras no cartão de crédito do condomínio.
 * Cada parcela vira uma despesa na conta Cartão, no mês da fatura em que vence. O pagamento da fatura
 * (extrato da conta corrente) continua como movimentação para a conta Cartão: não conta duas vezes.
 */

export const PARCELAS_MAX = 24;
export const DESCRICAO_MAX = 60;

export interface CompraCartao {
  dataCompra: string;
  descricao: string;
  categoria: string;
  valorTotal: Centavos;
  parcelas: number;
  /** Data de vencimento da fatura da 1ª parcela (AAAA-MM-DD); as seguintes vencem no mesmo dia dos meses seguintes. */
  primeiroVencimento: string;
}

const DATA = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function validarCompra(c: CompraCartao): { ok: true; compra: CompraCartao } | { ok: false; erro: string } {
  const descricao = c.descricao.replace(/\s+/g, " ").trim();
  if (descricao.length < 2) return { ok: false, erro: "Informe a descrição da compra." };
  if (descricao.length > DESCRICAO_MAX) return { ok: false, erro: `Descrição com no máximo ${DESCRICAO_MAX} caracteres.` };
  if (!DATA.test(c.dataCompra)) return { ok: false, erro: "Data da compra inválida." };
  if (!DATA.test(c.primeiroVencimento)) return { ok: false, erro: "Vencimento da 1ª parcela inválido." };
  if (c.primeiroVencimento < c.dataCompra) return { ok: false, erro: "A 1ª parcela não pode vencer antes da compra." };
  if (!Number.isInteger(c.parcelas) || c.parcelas < 1 || c.parcelas > PARCELAS_MAX) {
    return { ok: false, erro: `Número de parcelas entre 1 e ${PARCELAS_MAX}.` };
  }
  if (!Number.isInteger(c.valorTotal) || c.valorTotal <= 0) return { ok: false, erro: "Informe o valor total da compra." };
  if (c.valorTotal < c.parcelas) return { ok: false, erro: "Valor menor que um centavo por parcela." };
  if (!c.categoria) return { ok: false, erro: "Escolha a categoria." };
  return { ok: true, compra: { ...c, descricao } };
}

/** Valores das parcelas em centavos inteiros: a diferença do arredondamento vai na última. */
export function valoresDasParcelas(total: Centavos, n: number): Centavos[] {
  const base = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? total - base * (n - 1) : base));
}

/** Mesmo dia em outro mês, limitado ao último dia (31/01 → 28/02). */
export function mesmoDiaNoMes(data: string, c: Competencia): string {
  const [a, m] = c.split("-").map(Number) as [number, number];
  const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
  const dia = Math.min(Number(data.slice(8, 10)), ultimo);
  return `${c}-${String(dia).padStart(2, "0")}`;
}

export interface ParcelaPlanejada {
  numero: number;
  data: string;
  valor: Centavos;
  descricao: string;
}

/**
 * Parcelas da compra. Parcela cujo mês já está fechado não entra nesse mês: vai para o próximo mês
 * aberto (mesmo dia do vencimento), com aviso. Descrição pública: "Compra — parcela 2/6".
 */
export function planejarParcelas(
  c: CompraCartao,
  mesFechado: (m: Competencia) => boolean,
): { parcelas: ParcelaPlanejada[]; avisos: string[] } {
  const valores = valoresDasParcelas(c.valorTotal, c.parcelas);
  const avisos: string[] = [];
  let mes = c.primeiroVencimento.slice(0, 7);
  const parcelas = valores.map((valor, i) => {
    const numero = i + 1;
    let destino = mes;
    for (let n = 0; mesFechado(destino) && n < 600; n++) destino = mesVizinho(destino, 1);
    if (destino !== mes) avisos.push(`Parcela ${numero}/${c.parcelas}: ${mes} está fechado, entra em ${destino}.`);
    mes = mesVizinho(mes, 1);
    return {
      numero,
      data: mesmoDiaNoMes(c.primeiroVencimento, destino),
      valor,
      descricao: c.parcelas === 1 ? c.descricao : `${c.descricao} — parcela ${numero}/${c.parcelas}`,
    };
  });
  return { parcelas, avisos };
}

/**
 * Conciliação do cartão no mês: o que entrou na conta Cartão pelo pagamento da fatura menos as
 * despesas do cartão lançadas. Diferença positiva: pagou mais do que lançou (faltam compras).
 */
export interface ConciliacaoCartao {
  pagamentos: Centavos;
  despesas: Centavos;
  diferenca: Centavos;
  ok: boolean;
}

export function conciliarCartao(p: { pagamentos: Centavos; despesas: Centavos }): ConciliacaoCartao {
  const diferenca = p.pagamentos - p.despesas;
  return { pagamentos: p.pagamentos, despesas: p.despesas, diferenca, ok: diferenca === 0 };
}

/**
 * Cancelar a compra estorna as parcelas que ainda não venceram (data depois de hoje) e não foram estornadas.
 * As vencidas já estão na fatura paga: corrigem-se uma a uma, pelo estorno do lançamento.
 */
export function parcelasACancelar(
  parcelas: { numero: number; lancamentoId: number; data: string; estornada: boolean }[],
  hoje: string,
): { ok: true; estornar: number[] } | { ok: false; erro: string } {
  const estornar = parcelas.filter((p) => !p.estornada && p.data > hoje).map((p) => p.lancamentoId);
  if (!estornar.length) return { ok: false, erro: "Nenhuma parcela a vencer: as vencidas se corrigem pelo estorno de cada lançamento." };
  return { ok: true, estornar };
}

/** Situação da compra parcelada para a tela e para a obra: "parcelado em 6 vezes: 2 pagas, 4 a vencer". */
export function resumoParcelas(parcelas: { data: string; estornada: boolean }[], hoje: string) {
  const ativas = parcelas.filter((p) => !p.estornada);
  const pagas = ativas.filter((p) => p.data <= hoje).length;
  return { total: parcelas.length, pagas, aVencer: ativas.length - pagas, canceladas: parcelas.length - ativas.length };
}
