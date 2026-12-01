import type { Centavos } from "./dinheiro";
import type { Competencia } from "./calendario";
import type { TipoLancamento } from "./classificacao";

export interface LancamentoBase {
  id: number;
  conta: number;
  data: string;
  tipo: TipoLancamento;
  categoriaId: number;
  valor: Centavos;
  descricao: string;
  origem: "OFX" | "MANUAL" | "CARGA" | "SISTEMA";
  linhaExtratoId: number | null;
  unidadeId: number | null;
  estornoDeId: number | null;
  /** já tem estorno lançado */
  estornado: boolean;
}

/** Receitas, despesas e resultado do mês. Estornos entram com o sinal invertido e anulam o original. */
export function totaisDoMes(lancamentos: Pick<LancamentoBase, "tipo" | "valor">[]) {
  let receitas = 0;
  let despesas = 0;
  for (const l of lancamentos) {
    if (l.tipo === "RECEITA") receitas += l.valor;
    else if (l.tipo === "DESPESA") despesas -= l.valor;
  }
  return { receitas, despesas, resultado: receitas - despesas };
}

export interface Conciliacao {
  saldoExtrato: Centavos;
  saldoCalculado: Centavos;
  diferenca: Centavos;
  pendentes: number;
  ignoradas: number;
  /** RN12: sem diferença e sem linha a classificar */
  ok: boolean;
}

/** RN12: saldo do extrato no fim do arquivo × saldo calculado da conta corrente até a mesma data. */
export function conciliar(p: { saldoExtrato: Centavos; saldoCalculado: Centavos; pendentes: number; ignoradas: number }): Conciliacao {
  const diferenca = p.saldoExtrato - p.saldoCalculado;
  return { ...p, diferenca, ok: diferenca === 0 && p.pendentes === 0 };
}

export interface EstornoPlanejado {
  estornoDe: number;
  conta: number;
  data: string;
  tipo: TipoLancamento;
  categoriaId: number;
  valor: Centavos;
  descricao: string;
  unidadeId: number | null;
}

/**
 * RN08: estorno gera o lançamento inverso; nada é apagado.
 * - Lançamento vindo do extrato é estornado junto com a contrapartida (mesma linha do extrato),
 *   e a linha volta para a fila de classificação.
 * - Lançamento automático do sistema (rendimento) não se estorna: ele vem do extrato.
 * - Só em mês aberto (o fechamento é da Sprint 4).
 */
export function planejarEstorno(
  alvo: LancamentoBase,
  mesmaLinha: LancamentoBase[],
  mesFechado: (c: Competencia) => boolean,
): { ok: true; estornos: EstornoPlanejado[]; reabrirLinha: number | null } | { ok: false; erro: string } {
  if (alvo.estornoDeId !== null) return { ok: false, erro: "Este lançamento já é um estorno." };
  if (alvo.estornado) return { ok: false, erro: "Este lançamento já foi estornado." };
  if (alvo.origem === "SISTEMA") return { ok: false, erro: "Rendimento vem do extrato e não pode ser estornado." };
  if (mesFechado(alvo.data.slice(0, 7))) return { ok: false, erro: "O mês deste lançamento está fechado." };

  const grupo = alvo.linhaExtratoId === null ? [alvo] : mesmaLinha.filter((l) => l.estornoDeId === null && !l.estornado);
  if (!grupo.some((l) => l.id === alvo.id)) grupo.push(alvo);
  const estornos = grupo.map((l) => ({
    estornoDe: l.id,
    conta: l.conta,
    data: l.data,
    tipo: l.tipo,
    categoriaId: l.categoriaId,
    valor: -l.valor,
    descricao: `Estorno: ${l.descricao}`.slice(0, 80),
    unidadeId: l.unidadeId,
  }));
  return { ok: true, estornos, reabrirLinha: alvo.linhaExtratoId };
}

/** Mês anterior e seguinte de uma competência. */
export function mesVizinho(c: Competencia, passo: 1 | -1): Competencia {
  const [a, m] = c.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(a, m - 1 + passo, 1));
  return d.toISOString().slice(0, 7);
}
