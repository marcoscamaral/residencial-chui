/**
 * #53: síndico é morador. Ser síndico é um papel a mais do morador (acesso ao painel), nunca no lugar dele.
 * Regras puras; as mesmas travas existem no banco (migration 0015).
 */
export interface PessoaCadastro {
  id: number;
  nome: string;
  unidadeId: number | null;
  ativo: boolean;
  sindico: boolean;
}

export const AVISO_NOVO_SINDICO =
  "Como síndico, a pessoa passa a ver todas as contas, os pagadores e as pendências de todas as casas, e pode lançar, classificar e fechar meses.";
export const AVISO_ACCESS =
  "O e-mail do síndico precisa estar na política do Cloudflare Access (Zero Trust › Access › Applications › Policies › Emails). Quem já é morador já está lá.";

/** Todo síndico tem casa. */
export function validarPapelSindico(p: { sindico: boolean; unidadeId: number | null }): string | undefined {
  return p.sindico && p.unidadeId === null ? "Síndico precisa ter casa: vincule a pessoa a uma casa antes." : undefined;
}

const outrosSindicosAtivos = (alvo: PessoaCadastro, todos: PessoaCadastro[]) => todos.filter((t) => t.id !== alvo.id && t.sindico && t.ativo);

export function podeTornarSindico(alvo: PessoaCadastro): string | undefined {
  if (alvo.sindico) return `${alvo.nome} já é síndico(a).`;
  if (!alvo.ativo) return "Reative o acesso da pessoa antes de torná-la síndico(a).";
  return validarPapelSindico({ sindico: true, unidadeId: alvo.unidadeId });
}

/** Nunca ficar sem síndico: o último síndico ativo não perde o papel. */
export function podeRemoverSindico(alvo: PessoaCadastro, todos: PessoaCadastro[]): string | undefined {
  if (!alvo.sindico) return `${alvo.nome} não é síndico(a).`;
  if (alvo.ativo && outrosSindicosAtivos(alvo, todos).length === 0) {
    return "É o último síndico ativo: indique outro síndico antes de deixar o papel.";
  }
  return undefined;
}

/** Desativar o acesso do último síndico ativo deixaria o condomínio sem síndico. */
export function podeDesativar(alvo: PessoaCadastro, todos: PessoaCadastro[]): string | undefined {
  if (alvo.sindico && alvo.ativo && outrosSindicosAtivos(alvo, todos).length === 0) {
    return "É o último síndico ativo: indique outro síndico antes de desativar este acesso.";
  }
  return undefined;
}

/** Erros das travas do banco (0015) em mensagem para a tela. */
export function mensagemDaTrava(e: unknown): string | undefined {
  const m = String((e as Error)?.message ?? e);
  if (m.includes("É o último síndico ativo")) return "É o último síndico ativo: indique outro síndico antes.";
  if (m.includes("Síndico precisa ter casa")) return "Síndico precisa ter casa.";
  return undefined;
}
