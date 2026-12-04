import type { Centavos } from "./dinheiro";
import type { Competencia } from "./calendario";
import { ultimoDiaDoMes } from "./fechamento";
import { mesVizinho } from "./lancamentos";

/**
 * #57: saldo do fundo de reserva (conta Aplicação) em tela, sempre na posição do último dia do mês anterior.
 *
 * Posição = saldo conhecido da aplicação numa data:
 * - FECHAMENTO: saldo da conta Aplicação gravado no fechamento do mês (inclui o rendimento lançado);
 * - EXTRATO: saldo lido de um arquivo do banco, quando o arquivo traz;
 * - AVULSA: informado pelo síndico em "Atualizar saldo do fundo" (não gera lançamento).
 */
export type OrigemPosicao = "FECHAMENTO" | "EXTRATO" | "AVULSA";

export interface PosicaoFundo {
  data: string;
  valor: Centavos;
  origem: OrigemPosicao;
}

/** Lançamento da conta Aplicação (aplicação +, resgate −, estornos com sinal invertido). */
export interface MovimentoFundo {
  data: string;
  valor: Centavos;
}

export const NOME_ORIGEM: Record<OrigemPosicao, string> = {
  FECHAMENTO: "saldo do fechamento",
  EXTRATO: "extrato do banco",
  AVULSA: "informado pelo síndico",
};

/** Na mesma data, vale primeiro o fechamento (oficial), depois o extrato do banco, depois a avulsa. */
const PRIORIDADE: Record<OrigemPosicao, number> = { FECHAMENTO: 3, EXTRATO: 2, AVULSA: 1 };

/** Data de referência do card: último dia do mês anterior ao de hoje ("2026-12-02" → "2026-11-30"). */
export function dataDeReferencia(hoje: string): string {
  return ultimoDiaDoMes(mesVizinho(hoje.slice(0, 7), -1));
}

/** Posição mais nova até a data (inclusive). Uma posição mais antiga nunca vence uma mais nova. */
export function ultimaPosicao(posicoes: PosicaoFundo[], ate: string): PosicaoFundo | undefined {
  let melhor: PosicaoFundo | undefined;
  for (const p of posicoes) {
    if (p.data > ate) continue;
    if (!melhor || p.data > melhor.data || (p.data === melhor.data && PRIORIDADE[p.origem] > PRIORIDADE[melhor.origem])) melhor = p;
  }
  return melhor;
}

export interface SaldoDoFundo {
  /** Data da posição do card (último dia do mês anterior). */
  data: string;
  competencia: Competencia;
  valor: Centavos;
  /** Posição usada como base; undefined quando nenhuma foi informada (soma dos lançamentos). */
  base?: PosicaoFundo;
  /** Rendimento ainda não considerado desde esta data (posição anterior à data de referência). */
  semRendimentoDesde?: string;
  /** Mês de referência ainda não fechado. */
  previa: boolean;
}

/**
 * saldo = última posição conhecida até a data + aplicações − resgates lançados depois dela, até a data.
 * Sem posição: soma de todos os lançamentos da conta Aplicação até a data (sem rendimento).
 */
export function saldoDoFundo(p: { hoje: string; posicoes: PosicaoFundo[]; movimentos: MovimentoFundo[]; mesFechado: boolean }): SaldoDoFundo {
  const data = dataDeReferencia(p.hoje);
  const base = ultimaPosicao(p.posicoes, data);
  const desde = base?.data ?? "";
  const valor = (base?.valor ?? 0) + p.movimentos.filter((m) => m.data > desde && m.data <= data).reduce((s, m) => s + m.valor, 0);
  return {
    data,
    competencia: data.slice(0, 7),
    valor,
    base,
    semRendimentoDesde: base && base.data < data ? base.data : undefined,
    previa: !p.mesFechado,
  };
}

/**
 * #64: o que o morador vê. Só o saldo do fechamento do último mês publicado (RN14) até o mês anterior a hoje:
 * sem prévia e sem posições avulsas ou do extrato, que são informação de trabalho do síndico.
 * Sem mês publicado (com saldo de fechamento): undefined, e a tela não mostra o card.
 */
export function saldoPublicadoDoFundo(p: {
  hoje: string;
  publicados: Competencia[];
  fechamentos: { competencia: Competencia; saldo: Centavos }[];
}): SaldoDoFundo | undefined {
  const limite = dataDeReferencia(p.hoje).slice(0, 7);
  const comSaldo = new Set(p.fechamentos.map((f) => f.competencia));
  const ultimo = p.publicados.filter((c) => c <= limite && comSaldo.has(c)).sort().at(-1);
  if (!ultimo) return undefined;
  return saldoDoFundo({
    hoje: `${mesVizinho(ultimo, 1)}-01`,
    posicoes: p.fechamentos.map((f) => ({ data: ultimoDiaDoMes(f.competencia), valor: f.saldo, origem: "FECHAMENTO" as const })),
    movimentos: [],
    mesFechado: true,
  });
}

/** "2026-11" → "nov/2026". */
export function mesCurto(c: Competencia): string {
  const nomes = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  return `${nomes[Number(c.slice(5, 7)) - 1]}/${c.slice(0, 4)}`;
}

/** Valida a posição avulsa informada pelo síndico. */
export function validarPosicaoAvulsa(p: { data: string; valor: Centavos | undefined; hoje: string }): { ok: true } | { ok: false; erro: string } {
  if (p.valor === undefined || p.valor < 0) return { ok: false, erro: "Informe o saldo da aplicação (ex.: 10.523,45)." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.data)) return { ok: false, erro: "Informe a data do saldo." };
  if (p.data > p.hoje) return { ok: false, erro: "A data do saldo não pode ser no futuro." };
  return { ok: true };
}
