import type { Resultado } from "./cadastro";
import type { TipoLancamento } from "./classificacao";

/**
 * Tipos de lançamento (categorias). O síndico pode incluir receitas e despesas novas.
 * As que o sistema usa pelo nome (contribuição, rendimento, água/energia das sugestões)
 * e todas as movimentações têm regra própria: não podem ser renomeadas nem desativadas.
 */
export const CATEGORIAS_PROTEGIDAS = new Set([
  "Contribuição mensal",
  "Rendimento da conta",
  "Água (áreas comuns)",
  "Energia (áreas comuns)",
]);

export function protegida(c: { nome: string; tipo: TipoLancamento }): boolean {
  return c.tipo === "MOVIMENTACAO" || CATEGORIAS_PROTEGIDAS.has(c.nome);
}

const chave = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

export function validarCategoria(
  e: { nome: string; tipo: string; exigeComprovante: boolean },
  existentes: { id: number; nome: string }[],
  idAtual?: number,
): Resultado<{ nome: string; tipo: "RECEITA" | "DESPESA"; exigeComprovante: boolean }> {
  const nome = e.nome.replace(/\s+/g, " ").trim();
  if (nome.length < 2 || nome.length > 60) return { ok: false, erro: "Nome precisa ter de 2 a 60 caracteres." };
  if (e.tipo !== "RECEITA" && e.tipo !== "DESPESA") return { ok: false, erro: "Escolha receita ou despesa." };
  if (existentes.some((k) => k.id !== idAtual && chave(k.nome) === chave(nome))) {
    return { ok: false, erro: "Já existe uma categoria com esse nome." };
  }
  return { ok: true, valor: { nome, tipo: e.tipo, exigeComprovante: e.exigeComprovante } };
}
