/**
 * Datas do condomínio, sempre no horário de Brasília (UTC-3, sem horário de verão desde 2019).
 * Competência = mês de referência no formato "AAAA-MM".
 */
export type Competencia = string;

const FUSO_BRASILIA_MS = -3 * 60 * 60 * 1000;

const MESES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

/** Data local de Brasília no formato "AAAA-MM-DD". */
export function hojeEmBrasilia(agora: Date = new Date()): string {
  return new Date(agora.getTime() + FUSO_BRASILIA_MS).toISOString().slice(0, 10);
}

/** Competência (mês) corrente em Brasília, "AAAA-MM". */
export function competenciaAtual(agora: Date = new Date()): Competencia {
  return hojeEmBrasilia(agora).slice(0, 7);
}

/** "2026-11" → "Novembro 2026". */
export function nomeDaCompetencia(competencia: Competencia): string {
  const [ano, mes] = competencia.split("-");
  const nome = MESES[Number(mes) - 1];
  if (!ano || !nome) throw new Error(`Competência inválida: "${competencia}"`);
  return `${nome} ${ano}`;
}

/** "2026-11-28" → "28/11/2026"; com curta=true → "28/11". */
export function formatarData(data: string, curta = false): string {
  const [ano, mes, dia] = data.slice(0, 10).split("-");
  return curta ? `${dia}/${mes}` : `${dia}/${mes}/${ano}`;
}
