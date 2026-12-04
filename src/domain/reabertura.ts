import type { Competencia } from "./calendario";
import { semestreDe, type Semestre } from "./fechamento";

/**
 * #67: reabrir mês e semestre para correção.
 * O saldo inicial de um mês depende do saldo final do anterior: reabrir um mês reabre também
 * todos os meses fechados depois dele (do mais novo para o mais antigo).
 */

export const MOTIVO_MIN = 5;
export const MOTIVO_MAX = 300;

export function validarMotivo(motivo: string): { ok: true; motivo: string } | { ok: false; erro: string } {
  const m = motivo.trim();
  if (m.length < MOTIVO_MIN) return { ok: false, erro: `Informe o motivo da reabertura (mínimo ${MOTIVO_MIN} caracteres).` };
  if (m.length > MOTIVO_MAX) return { ok: false, erro: `Motivo longo demais (máximo ${MOTIVO_MAX} caracteres).` };
  return { ok: true, motivo: m };
}

export type PlanoReabertura = { ok: true; meses: Competencia[] } | { ok: false; erro: string };

/**
 * Quais meses voltam a abertos ao reabrir `alvo`: ele e todos os fechados depois dele, do mais novo
 * para o mais antigo. Recusa se algum deles estiver num semestre com relatório gerado.
 */
export function planejarReabertura(
  meses: { competencia: Competencia; status: "ABERTA" | "FECHADA" }[],
  alvo: Competencia,
  semestresGerados: Iterable<Semestre>,
): PlanoReabertura {
  const mes = meses.find((m) => m.competencia === alvo);
  if (!mes || mes.status !== "FECHADA") return { ok: false, erro: "Este mês não está fechado." };
  const reabrir = meses
    .filter((m) => m.status === "FECHADA" && m.competencia >= alvo)
    .map((m) => m.competencia)
    .sort()
    .reverse();
  const gerados = new Set(semestresGerados);
  const bloqueados = [...new Set(reabrir.map(semestreDe))].filter((s) => gerados.has(s)).sort();
  if (bloqueados.length) {
    return {
      ok: false,
      erro: `Reabra antes ${bloqueados.length === 1 ? "o semestre" : "os semestres"} ${bloqueados.join(", ")}: mês de semestre gerado não reabre.`,
    };
  }
  return { ok: true, meses: reabrir };
}

/** PDF do mês por versão: a primeira mantém o nome de sempre; as seguintes ganham "-vN" (a anterior nunca é sobrescrita). */
export function caminhoPdfMensal(c: Competencia, versao: number): string {
  return versao <= 1 ? `prestacao/mensal/${c}.pdf` : `prestacao/mensal/${c}-v${versao}.pdf`;
}

/** PDF do semestre por geração (1ª, 2ª…), mesma regra do mensal. */
export function caminhoPdfSemestral(s: Semestre, geracao: number): string {
  return geracao <= 1 ? `prestacao/semestral/${s}.pdf` : `prestacao/semestral/${s}-v${geracao}.pdf`;
}
