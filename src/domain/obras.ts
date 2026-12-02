import type { Centavos } from "./dinheiro";

/**
 * #55: backlog de obras e melhorias, visível a todos os moradores (o condomínio não tem conselho fiscal).
 * Regras puras: situações e transições, validação do cadastro e cálculo do custo realizado.
 */
export type Situacao = "PROPOSTA" | "APROVADA" | "EM_ANDAMENTO" | "CONCLUIDA" | "CANCELADA";
export type Prioridade = "ALTA" | "MEDIA" | "BAIXA";

export const SITUACOES: { id: Situacao; nome: string }[] = [
  { id: "EM_ANDAMENTO", nome: "Em andamento" },
  { id: "APROVADA", nome: "Aprovada" },
  { id: "PROPOSTA", nome: "Proposta" },
  { id: "CONCLUIDA", nome: "Concluída" },
  { id: "CANCELADA", nome: "Cancelada" },
];
export const NOME_SITUACAO = Object.fromEntries(SITUACOES.map((s) => [s.id, s.nome])) as Record<Situacao, string>;

export const PRIORIDADES: { id: Prioridade; nome: string }[] = [
  { id: "ALTA", nome: "Alta" },
  { id: "MEDIA", nome: "Média" },
  { id: "BAIXA", nome: "Baixa" },
];
export const NOME_PRIORIDADE = Object.fromEntries(PRIORIDADES.map((p) => [p.id, p.nome])) as Record<Prioridade, string>;

/** Concluída ou cancelada: só sai por "Reabrir", com observação. */
export function encerrada(s: Situacao): boolean {
  return s === "CONCLUIDA" || s === "CANCELADA";
}

export const OBSERVACAO_MAX = 300;

/**
 * Mudança de situação. Entre as abertas (proposta, aprovada, em andamento) a obra anda nos dois sentidos
 * e pode ser concluída ou cancelada. Concluída ou cancelada não volta, a não ser por "Reabrir" com observação.
 */
export function validarTransicao(p: { de: Situacao; para: Situacao; observacao: string; reabrir: boolean }): string | undefined {
  if (!NOME_SITUACAO[p.para]) return "Situação inválida.";
  if (p.de === p.para) return "A obra já está nesta situação.";
  if (p.observacao.length > OBSERVACAO_MAX) return `Observação com no máximo ${OBSERVACAO_MAX} caracteres.`;
  if (encerrada(p.de)) {
    if (!p.reabrir) return `Obra ${NOME_SITUACAO[p.de].toLowerCase()} não volta para uma situação anterior: use “Reabrir”, com observação.`;
    if (encerrada(p.para)) return "Ao reabrir, escolha proposta, aprovada ou em andamento.";
    if (p.observacao.trim().length < 5) return "Para reabrir, escreva o motivo na observação.";
    return undefined;
  }
  if (p.reabrir) return "Só obra concluída ou cancelada pode ser reaberta.";
  return undefined;
}

/** Custo realizado: soma das despesas vinculadas, com os estornos descontados (estorno vem com sinal invertido). */
export function custoRealizado(lancamentos: { valor: Centavos }[]): Centavos {
  return lancamentos.reduce((s, l) => s - l.valor, 0);
}

export interface DadosObra {
  titulo: string;
  descricao: string;
  local: string;
  prioridade: Prioridade;
  custoEstimado: Centavos | null;
  dataPrevista: string | null;
}

const DATA = /^\d{4}-\d{2}-\d{2}$/;

export function validarObra(
  e: { titulo?: unknown; descricao?: unknown; local?: unknown; prioridade?: unknown; dataPrevista?: unknown },
  custoEstimado: Centavos | null | undefined,
): { ok: true; valor: DadosObra } | { ok: false; erro: string } {
  const titulo = String(e.titulo ?? "").replace(/\s+/g, " ").trim();
  const descricao = String(e.descricao ?? "").trim();
  const local = String(e.local ?? "").replace(/\s+/g, " ").trim() || "Área comum";
  const prioridade = String(e.prioridade ?? "") as Prioridade;
  const dataPrevista = String(e.dataPrevista ?? "").trim() || null;
  if (titulo.length < 3 || titulo.length > 80) return { ok: false, erro: "Título com 3 a 80 caracteres." };
  if (descricao.length > 1000) return { ok: false, erro: "Descrição com no máximo 1.000 caracteres." };
  if (local.length > 80) return { ok: false, erro: "Local com no máximo 80 caracteres." };
  if (!NOME_PRIORIDADE[prioridade]) return { ok: false, erro: "Escolha a prioridade." };
  if (custoEstimado === undefined || (custoEstimado !== null && custoEstimado < 0)) return { ok: false, erro: "Custo estimado inválido (ex.: 1.500,00)." };
  if (dataPrevista && !DATA.test(dataPrevista)) return { ok: false, erro: "Data prevista inválida." };
  return { ok: true, valor: { titulo, descricao, local, prioridade, custoEstimado, dataPrevista } };
}

export interface ObraResumo {
  id: number;
  titulo: string;
  situacao: Situacao;
  prioridade: Prioridade;
  dataPrevista: string | null;
}

const ORDEM_PRIORIDADE: Record<Prioridade, number> = { ALTA: 0, MEDIA: 1, BAIXA: 2 };

/** Lista agrupada por situação (em andamento primeiro), cada grupo por prioridade e data prevista. */
export function agruparObras<T extends ObraResumo>(obras: T[]): { situacao: Situacao; nome: string; obras: T[] }[] {
  return SITUACOES.map((s) => ({
    situacao: s.id,
    nome: s.nome,
    obras: obras
      .filter((o) => o.situacao === s.id)
      .sort(
        (a, b) =>
          ORDEM_PRIORIDADE[a.prioridade] - ORDEM_PRIORIDADE[b.prioridade] ||
          (a.dataPrevista ?? "9999").localeCompare(b.dataPrevista ?? "9999") ||
          a.id - b.id,
      ),
  })).filter((g) => g.obras.length > 0);
}

/** Obras do semestre no PDF: concluídas no semestre e as em andamento. */
export function obrasDoSemestre<T extends { situacao: Situacao; dataConclusao: string | null }>(obras: T[], meses: string[]): T[] {
  return obras.filter((o) => o.situacao === "EM_ANDAMENTO" || (o.situacao === "CONCLUIDA" && !!o.dataConclusao && meses.includes(o.dataConclusao.slice(0, 7))));
}
