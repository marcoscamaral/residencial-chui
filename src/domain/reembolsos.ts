import type { Centavos } from "./dinheiro";
import type { Resultado } from "./cadastro";
import { CONTA, type CategoriaRef, type LancamentoPlanejado } from "./classificacao";

/**
 * Reembolso a morador (RN06): qualquer casa pode pagar uma despesa do condomínio do próprio bolso.
 * - A despesa entra na conta "Reembolsos a pagar" (passivo): o condomínio passa a dever à casa.
 * - Quitação por Pix do condomínio (sai da corrente) e/ou por abatimento na contribuição (sem caixa).
 * - Se o reembolso for maior que a contribuição, o saldo segue para os meses seguintes.
 */
export interface ReembolsoAberto {
  id: number;
  unidadeId: number;
  data: string;
  saldo: Centavos;
}

export interface DespesaDoMorador {
  unidadeId: number;
  data: string;
  categoria: string;
  valor: Centavos;
  descricao: string;
}

export function validarDespesaDoMorador(
  e: { unidade: string; data: string; categoria: string; valor: string; descricao: string },
  categorias: CategoriaRef[],
  hoje: string,
): Resultado<DespesaDoMorador> {
  const unidadeId = Number(e.unidade);
  if (!Number.isInteger(unidadeId) || unidadeId < 1 || unidadeId > 9) return { ok: false, erro: "Escolha a casa que pagou." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.data) || e.data > hoje || e.data < "2025-01-01") return { ok: false, erro: "Data inválida." };
  const categoria = categorias.find((k) => k.nome === e.categoria && k.tipo === "DESPESA");
  if (!categoria) return { ok: false, erro: "Escolha a categoria da despesa." };
  const texto = e.valor.trim().replace(/^R\$\s*/, "").replace(/\.(?=\d{3}(\D|$))/g, "");
  if (!/^\d{1,6}([.,]\d{1,2})?$/.test(texto)) return { ok: false, erro: "Valor inválido." };
  const [inteiro, frac = ""] = texto.replace(",", ".").split(".");
  const valor = Number(inteiro) * 100 + Number(frac.padEnd(2, "0"));
  if (valor <= 0) return { ok: false, erro: "Valor inválido." };
  const descricao = (e.descricao.replace(/\s+/g, " ").trim() || categoria.nome).slice(0, 80);
  return { ok: true, valor: { unidadeId, data: e.data, categoria: categoria.nome, valor, descricao } };
}

/** Lançamento da despesa paga pelo morador: na conta "Reembolsos a pagar", com a casa (só o síndico vê). */
export function lancamentoDespesaDoMorador(d: DespesaDoMorador): LancamentoPlanejado {
  return {
    conta: CONTA.REEMBOLSOS,
    data: d.data,
    tipo: "DESPESA",
    categoria: d.categoria,
    valor: -d.valor,
    descricao: d.descricao,
    unidadeId: d.unidadeId,
  };
}

/** Pix do condomínio para a casa: abate os reembolsos em aberto, do mais antigo para o mais novo. */
export function alocarPagamento(
  valorPix: Centavos,
  abertos: ReembolsoAberto[],
): { ok: true; pagamentos: { reembolsoId: number; valor: Centavos }[] } | { ok: false; erro: string } {
  const valor = Math.abs(valorPix);
  const total = abertos.reduce((s, r) => s + r.saldo, 0);
  if (!abertos.length) return { ok: false, erro: "Esta casa não tem reembolso em aberto. Registre a despesa paga pelo morador antes." };
  if (valor > total) return { ok: false, erro: "O Pix é maior que os reembolsos em aberto da casa." };
  const pagamentos: { reembolsoId: number; valor: Centavos }[] = [];
  let falta = valor;
  for (const r of [...abertos].sort((a, b) => a.data.localeCompare(b.data) || a.id - b.id)) {
    if (falta === 0) break;
    const usado = Math.min(falta, r.saldo);
    if (usado > 0) pagamentos.push({ reembolsoId: r.id, valor: usado });
    falta -= usado;
  }
  return { ok: true, pagamentos };
}
