/** Categorias usadas pelo sistema, sempre buscadas pelo nome (nunca por id fixo). */
export const CATEGORIA = {
  CONTRIBUICAO: "Contribuição mensal",
  RENDIMENTO_CONTA: "Rendimento da conta",
  ESTORNO_BANCO: "Estorno do banco",
} as const;

export const CONTA = { CORRENTE: 1, APLICACAO: 2, CARTAO: 3, REEMBOLSOS: 4 } as const;

export interface Categoria {
  id: number;
  nome: string;
  tipo: "RECEITA" | "DESPESA" | "MOVIMENTACAO";
  exige_comprovante: number;
}

export async function listarCategorias(db: D1Database): Promise<Categoria[]> {
  const r = await db
    .prepare("SELECT id, nome, tipo, exige_comprovante FROM categoria WHERE ativa = 1 ORDER BY tipo, nome")
    .all<Categoria>();
  return r.results;
}
