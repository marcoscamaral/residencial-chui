import type { Centavos } from "./dinheiro";
import { formatarBRL } from "./dinheiro";

/** #54: despesa com data anterior a esta pode entrar no fechamento sem comprovante (histórico 2025–2026). */
export const DATA_LIMITE_SEM_COMPROVANTE = "2027-01-01";
/** #54: despesa de até este valor (inclusive) dispensa comprovante se o síndico justificar. */
export const VALOR_MAX_SEM_COMPROVANTE: Centavos = 10_000;
export const JUSTIFICATIVA_MIN = 5;
export const JUSTIFICATIVA_MAX = 200;

const ANO_LIMITE = DATA_LIMITE_SEM_COMPROVANTE.slice(0, 4);
/** Motivo público das despesas do histórico. */
export const MOTIVO_HISTORICO = `Histórico anterior a ${ANO_LIMITE}`;

export type MotivoDispensa = "HISTORICO" | "JUSTIFICADA";

/**
 * Situação de uma despesa (de categoria que exige comprovante) que ainda não tem comprovante:
 * - HISTORICO: anterior a 01/01/2027, dispensada;
 * - JUSTIFICADA: até R$ 100,00 com justificativa, dispensada;
 * - A_JUSTIFICAR: até R$ 100,00 sem justificativa, bloqueia (ação "Justificar");
 * - FALTA: acima de R$ 100,00, bloqueia (ação "Anexar").
 */
export type SituacaoSemComprovante = MotivoDispensa | "A_JUSTIFICAR" | "FALTA";

export interface DespesaSemComprovanteRef {
  data: string;
  /** Valor da despesa; o sinal não importa (despesa sai da conta). */
  valor: Centavos;
  justificativa?: string | null;
}

/** Até R$ 100,00 (inclusive), a despesa pode ser liquidada sem comprovante com justificativa. */
export function podeJustificar(d: { valor: Centavos }): boolean {
  return Math.abs(d.valor) <= VALOR_MAX_SEM_COMPROVANTE;
}

/** Por que a despesa pode ficar sem comprovante; null quando o comprovante é obrigatório. */
export function dispensaComprovante(d: DespesaSemComprovanteRef): MotivoDispensa | null {
  if (d.data < DATA_LIMITE_SEM_COMPROVANTE) return "HISTORICO";
  if (podeJustificar(d) && (d.justificativa ?? "").trim().length >= JUSTIFICATIVA_MIN) return "JUSTIFICADA";
  return null;
}

export function situacaoSemComprovante(d: DespesaSemComprovanteRef): SituacaoSemComprovante {
  return dispensaComprovante(d) ?? (podeJustificar(d) ? "A_JUSTIFICAR" : "FALTA");
}

/** Texto público do motivo (PDF e telas do morador): nada fica escondido. */
export function motivoSemComprovante(d: DespesaSemComprovanteRef): string {
  const m = dispensaComprovante(d);
  if (m === "HISTORICO") return MOTIVO_HISTORICO;
  if (m === "JUSTIFICADA") return d.justificativa!.trim();
  return "Comprovante pendente";
}

export function validarJustificativa(texto: string): { ok: true; valor: string } | { ok: false; erro: string } {
  const t = texto.replace(/\s+/g, " ").trim();
  if (t.length < JUSTIFICATIVA_MIN) return { ok: false, erro: `Escreva a justificativa (pelo menos ${JUSTIFICATIVA_MIN} caracteres).` };
  if (t.length > JUSTIFICATIVA_MAX) return { ok: false, erro: `A justificativa tem no máximo ${JUSTIFICATIVA_MAX} caracteres.` };
  return { ok: true, valor: t };
}

export interface ResumoSemComprovante {
  /** acima de R$ 100,00, a partir de 2027: bloqueia */
  falta: number;
  /** até R$ 100,00 sem justificativa: bloqueia */
  aJustificar: number;
  historico: number;
  justificadas: number;
}

export function resumirSemComprovante(lista: DespesaSemComprovanteRef[]): ResumoSemComprovante {
  const r: ResumoSemComprovante = { falta: 0, aJustificar: 0, historico: 0, justificadas: 0 };
  for (const d of lista) {
    const s = situacaoSemComprovante(d);
    if (s === "FALTA") r.falta++;
    else if (s === "A_JUSTIFICAR") r.aJustificar++;
    else if (s === "HISTORICO") r.historico++;
    else r.justificadas++;
  }
  return r;
}

export const TEXTO_LIMITE_VALOR = formatarBRL(VALOR_MAX_SEM_COMPROVANTE);
export const TEXTO_HISTORICO = `histórico anterior a ${ANO_LIMITE}`;
