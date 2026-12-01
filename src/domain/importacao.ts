import type { Centavos } from "./dinheiro";
import type { Competencia } from "./calendario";
import { paresDeEstorno, type ExtratoOfx, type TransacaoOfx } from "./ofx";

/**
 * Planejamento da importação de um extrato OFX (regras puras, sem banco).
 *
 * - O arquivo precisa cobrir um único mês (a conciliação é mensal).
 * - Linhas com FITID já importado são ignoradas: reimportar não duplica.
 * - Pares de estorno do Pix (FITID X e X:reversal) do próprio arquivo se anulam
 *   e são classificados automaticamente.
 * - O rendimento líquido do BALLIST não vem como transação: vira lançamento
 *   "Rendimento da conta" no último dia do arquivo. Como o arquivo do mês pode ser
 *   baixado mais de uma vez (parcial e depois completo), lança só a diferença
 *   em relação ao que já foi lançado no mês.
 */
export interface PlanoImportacao {
  competencia: Competencia;
  novas: TransacaoOfx[];
  repetidas: number;
  /** FITIDs das linhas novas que formam par de estorno */
  estornos: Set<string>;
  /** Rendimento a lançar agora (0 = nada a lançar) */
  rendimento: Centavos;
}

export function validarExtrato(extrato: ExtratoOfx, contaEsperada: string | null): string | undefined {
  if (extrato.inicio.slice(0, 7) !== extrato.fim.slice(0, 7)) {
    return `O arquivo vai de ${extrato.inicio} a ${extrato.fim}. Exporte um arquivo por mês no app do Nubank.`;
  }
  if (contaEsperada && extrato.conta !== contaEsperada) {
    return "Este extrato é de outra conta, diferente das importações anteriores.";
  }
  for (const t of extrato.transacoes) {
    if (t.data < extrato.inicio || t.data > extrato.fim) {
      return `Transação de ${t.data} fora do período do arquivo (${extrato.inicio} a ${extrato.fim}).`;
    }
  }
  return undefined;
}

export function planejarImportacao(
  extrato: ExtratoOfx,
  fitidsJaImportados: ReadonlySet<string>,
  rendimentoJaLancadoNoMes: Centavos,
): PlanoImportacao {
  const novas = extrato.transacoes.filter((t) => !fitidsJaImportados.has(t.fitid));
  return {
    competencia: extrato.inicio.slice(0, 7),
    novas,
    repetidas: extrato.transacoes.length - novas.length,
    estornos: paresDeEstorno(novas),
    rendimento: extrato.rendimento - rendimentoJaLancadoNoMes,
  };
}

/** Ordena arquivos por período, para importar vários de uma vez na ordem certa. */
export function ordenarPorPeriodo<T extends { extrato: ExtratoOfx }>(arquivos: T[]): T[] {
  return [...arquivos].sort(
    (a, b) => a.extrato.inicio.localeCompare(b.extrato.inicio) || a.extrato.fim.localeCompare(b.extrato.fim),
  );
}
