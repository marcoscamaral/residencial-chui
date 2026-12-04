import type { Centavos } from "./dinheiro";

/**
 * #69 / #74: compras no cartão de crédito do condomínio.
 * O parcelamento é feito na adquirente (maquininha do fornecedor): o síndico lança cada parcela como
 * ela aparece na fatura, com a data e o valor dela. Cada lançamento vira uma despesa na conta Cartão.
 * O pagamento da fatura (extrato da conta corrente) continua como movimentação para a conta Cartão:
 * não conta duas vezes.
 */

export const DESCRICAO_MAX = 60;

export interface CompraCartao {
  /** Data do lançamento (a da parcela na fatura). */
  dataCompra: string;
  descricao: string;
  categoria: string;
  valorTotal: Centavos;
}

const DATA = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function validarCompra(c: CompraCartao): { ok: true; compra: CompraCartao } | { ok: false; erro: string } {
  const descricao = c.descricao.replace(/\s+/g, " ").trim();
  if (descricao.length < 2) return { ok: false, erro: "Informe a descrição da compra." };
  if (descricao.length > DESCRICAO_MAX) return { ok: false, erro: `Descrição com no máximo ${DESCRICAO_MAX} caracteres.` };
  if (!DATA.test(c.dataCompra)) return { ok: false, erro: "Data da compra inválida." };
  if (!Number.isInteger(c.valorTotal) || c.valorTotal <= 0) return { ok: false, erro: "Informe o valor." };
  if (!c.categoria) return { ok: false, erro: "Escolha a categoria." };
  return { ok: true, compra: { ...c, descricao } };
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
