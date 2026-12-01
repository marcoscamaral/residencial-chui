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
