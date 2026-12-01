import { normalizarNome } from "./pix";

/**
 * Validação dos cadastros feitos pelo síndico (moradores e pagadores).
 * Regras puras: recebem o que veio do formulário e devolvem o dado limpo ou a mensagem de erro.
 */
export type Resultado<T> = { ok: true; valor: T } | { ok: false; erro: string };

export interface NovoMorador {
  nome: string;
  email: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validarMorador(entrada: { nome?: unknown; email?: unknown }): Resultado<NovoMorador> {
  const nome = String(entrada.nome ?? "").replace(/\s+/g, " ").trim();
  const email = String(entrada.email ?? "").trim().toLowerCase();
  if (nome.length < 2) return { ok: false, erro: "Informe o nome do morador." };
  if (nome.length > 80) return { ok: false, erro: "Nome muito longo (máximo 80 caracteres)." };
  if (!EMAIL.test(email) || email.length > 120) return { ok: false, erro: "E-mail inválido." };
  return { ok: true, valor: { nome, email } };
}

/** Identificador da casa vindo da URL: 1 a 9. */
export function lerUnidade(texto: string): number | undefined {
  const n = Number(texto);
  return Number.isInteger(n) && n >= 1 && n <= 9 ? n : undefined;
}

// ===== Pagadores =====

export interface NovoPagador {
  /** Como aparece no Pix, normalizado igual ao importador (maiúsculo, sem acento). */
  nome: string;
  /** Fragmento do CPF como vem no extrato ("•••.123.456-••") ou CNPJ completo; null se não informado. */
  documento: string | null;
}

export interface PagadorExistente {
  unidadeId: number;
  nome: string;
  documento: string | null;
}

/**
 * Aceita o documento do jeito que o síndico digitar e devolve no formato do extrato:
 * "•••.123.456-••", "***.123.456-**", "123.456" ou "123456" → "•••.123.456-••";
 * CNPJ com ou sem pontuação → "12.345.678/0001-90".
 */
export function normalizarDocumento(texto: string): string | null | undefined {
  const t = texto.trim();
  if (!t) return null;
  const cpf = /^(?:[•*xX]{3}\.?)?(\d{3})\.?(\d{3})(?:-?[•*xX]{2})?$/.exec(t);
  if (cpf) return `•••.${cpf[1]}.${cpf[2]}-••`;
  const digitos = t.replace(/[.\/-]/g, "");
  if (/^\d{14}$/.test(digitos)) {
    return `${digitos.slice(0, 2)}.${digitos.slice(2, 5)}.${digitos.slice(5, 8)}/${digitos.slice(8, 12)}-${digitos.slice(12)}`;
  }
  return undefined;
}

export function validarPagador(entrada: { nome?: unknown; documento?: unknown }): Resultado<NovoPagador> {
  const nome = normalizarNome(String(entrada.nome ?? ""));
  if (nome.length < 2) return { ok: false, erro: "Informe o nome como aparece no Pix." };
  if (nome.length > 120) return { ok: false, erro: "Nome muito longo (máximo 120 caracteres)." };
  const documento = normalizarDocumento(String(entrada.documento ?? ""));
  if (documento === undefined) {
    return { ok: false, erro: "Documento inválido: use os 6 dígitos do meio do CPF (ex.: 123.456) ou o CNPJ completo." };
  }
  return { ok: true, valor: { nome, documento } };
}

/**
 * Um pagador não pode apontar para duas casas, senão a sugestão automática fica ambígua:
 * - o mesmo nome + documento já cadastrado (em qualquer casa) é duplicidade;
 * - o mesmo documento em outra casa é conflito (a sugestão usa o documento primeiro);
 * - o mesmo nome em outra casa só é aceito se os dois tiverem documento.
 */
export function conflitoPagador(unidadeId: number, novo: NovoPagador, existentes: PagadorExistente[]): string | undefined {
  for (const p of existentes) {
    if (p.nome === novo.nome && p.documento === novo.documento) {
      return p.unidadeId === unidadeId
        ? "Este pagador já está cadastrado nesta casa."
        : `Este pagador já está cadastrado na Casa ${p.unidadeId}.`;
    }
    if (novo.documento && p.documento === novo.documento && p.unidadeId !== unidadeId) {
      return `Este documento já está ligado a um pagador da Casa ${p.unidadeId}.`;
    }
    if (p.nome === novo.nome && p.unidadeId !== unidadeId && (!p.documento || !novo.documento)) {
      return `Já existe um pagador com este nome na Casa ${p.unidadeId}; informe o documento dos dois para diferenciar.`;
    }
  }
  return undefined;
}
