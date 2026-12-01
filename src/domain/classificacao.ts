import type { Centavos } from "./dinheiro";
import type { Resultado } from "./cadastro";

/** Contas do condomínio (ids fixos da migration 0002). */
export const CONTA = { CORRENTE: 1, APLICACAO: 2, CARTAO: 3, REEMBOLSOS: 4 } as const;

export type TipoLancamento = "RECEITA" | "DESPESA" | "MOVIMENTACAO";

export const CATEGORIA_CONTRIBUICAO = "Contribuição mensal";

/** Movimentações entre contas: a linha do extrato sai da Corrente e entra na conta de destino. */
export const CONTRAPARTIDA: Readonly<Record<string, number>> = {
  "Aplicação / resgate do fundo de reserva": CONTA.APLICACAO,
  "Pagamento da fatura do cartão": CONTA.CARTAO,
};

/** Dependem do controle de reembolsos (Sprint 3); não aparecem na classificação ainda. */
export const CATEGORIAS_SPRINT_3 = new Set(["Reembolso a morador", "Compensação de reembolso na contribuição"]);

export type Classificacao =
  | { tipo: "CONTRIBUICAO"; unidadeId: number }
  | { tipo: TipoLancamento; categoria: string; descricao: string }
  | { tipo: "IGNORAR"; motivo: string };

export interface LinhaParaClassificar {
  data: string;
  valor: Centavos;
}

export interface CategoriaRef {
  nome: string;
  tipo: TipoLancamento;
}

export interface LancamentoPlanejado {
  conta: number;
  data: string;
  tipo: TipoLancamento;
  categoria: string;
  valor: Centavos;
  descricao: string;
  unidadeId: number | null;
}

/**
 * Transforma a classificação do síndico nos lançamentos a gravar.
 * A descrição pública é o que o morador vai ler: nunca é copiada do MEMO do extrato.
 */
export function planejarClassificacao(
  linha: LinhaParaClassificar,
  c: Classificacao,
  categorias: CategoriaRef[],
): Resultado<LancamentoPlanejado[]> {
  if (c.tipo === "IGNORAR") {
    const motivo = c.motivo.trim();
    if (motivo.length < 3) return { ok: false, erro: "Informe o motivo para ignorar a linha." };
    return { ok: true, valor: [] };
  }

  if (c.tipo === "CONTRIBUICAO") {
    if (linha.valor <= 0) return { ok: false, erro: "Contribuição precisa ser um crédito (valor positivo)." };
    if (!Number.isInteger(c.unidadeId) || c.unidadeId < 1 || c.unidadeId > 9) {
      return { ok: false, erro: "Escolha a casa que pagou." };
    }
    return {
      ok: true,
      valor: [
        {
          conta: CONTA.CORRENTE,
          data: linha.data,
          tipo: "RECEITA",
          categoria: CATEGORIA_CONTRIBUICAO,
          valor: linha.valor,
          descricao: CATEGORIA_CONTRIBUICAO,
          unidadeId: c.unidadeId,
        },
      ],
    };
  }

  const categoria = categorias.find((k) => k.nome === c.categoria);
  if (!categoria || categoria.tipo !== c.tipo) return { ok: false, erro: "Escolha uma categoria válida." };
  if (categoria.nome === CATEGORIA_CONTRIBUICAO) return { ok: false, erro: "Use a opção Contribuição, escolhendo a casa." };
  if (CATEGORIAS_SPRINT_3.has(categoria.nome)) return { ok: false, erro: "Reembolsos entram na próxima sprint." };
  if (c.tipo === "RECEITA" && linha.valor <= 0) return { ok: false, erro: "Receita precisa ser um crédito (valor positivo)." };
  if (c.tipo === "DESPESA" && linha.valor >= 0) return { ok: false, erro: "Despesa precisa ser um débito (valor negativo)." };

  const descricao = (c.descricao.replace(/\s+/g, " ").trim() || categoria.nome).slice(0, 80);
  if (descricao.length < 2) return { ok: false, erro: "Informe a descrição." };

  const lancamentos: LancamentoPlanejado[] = [
    { conta: CONTA.CORRENTE, data: linha.data, tipo: c.tipo, categoria: categoria.nome, valor: linha.valor, descricao, unidadeId: null },
  ];
  const destino = CONTRAPARTIDA[categoria.nome];
  if (c.tipo === "MOVIMENTACAO" && destino !== undefined) {
    lancamentos.push({ ...lancamentos[0]!, conta: destino, valor: -linha.valor });
  }
  return { ok: true, valor: lancamentos };
}

/** Comprovante: PDF ou imagem, até 10 MB. */
export const TIPOS_COMPROVANTE: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
};
export const TAMANHO_MAXIMO_COMPROVANTE = 10 * 1024 * 1024;

export function validarComprovante(arquivo: { type: string; size: number }): string | undefined {
  if (!TIPOS_COMPROVANTE[arquivo.type]) return "Comprovante precisa ser PDF ou imagem (JPG, PNG, WEBP, HEIC).";
  if (arquivo.size > TAMANHO_MAXIMO_COMPROVANTE) return "Comprovante maior que 10 MB.";
  return undefined;
}
