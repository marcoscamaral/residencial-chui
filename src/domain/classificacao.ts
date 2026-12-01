import type { Centavos } from "./dinheiro";
import type { Resultado } from "./cadastro";

/** Contas do condomínio (ids fixos da migration 0002). */
export const CONTA = { CORRENTE: 1, APLICACAO: 2, CARTAO: 3, REEMBOLSOS: 4 } as const;

export type TipoLancamento = "RECEITA" | "DESPESA" | "MOVIMENTACAO";

export const CATEGORIA_CONTRIBUICAO = "Contribuição mensal";
/** Lançamento provisório: a linha do extrato já está no caixa, mas falta o síndico classificar. */
export const CATEGORIA_A_CLASSIFICAR = "A classificar";

/** Movimentações entre contas: a linha do extrato sai da Corrente e entra na conta de destino. */
export const CONTRAPARTIDA: Readonly<Record<string, number>> = {
  "Aplicação / resgate do fundo de reserva": CONTA.APLICACAO,
  "Pagamento da fatura do cartão": CONTA.CARTAO,
};

export const CATEGORIA_REEMBOLSO = "Reembolso a morador";

/** Têm fluxo próprio (pagamento de reembolso, baixa com abatimento); não aparecem como movimentação comum. */
export const CATEGORIAS_ESPECIAIS = new Set([
  CATEGORIA_REEMBOLSO,
  "Compensação de reembolso na contribuição",
  CATEGORIA_A_CLASSIFICAR,
]);

export type Classificacao =
  | { tipo: "CONTRIBUICAO"; unidadeId: number }
  | { tipo: "REEMBOLSO"; unidadeId: number }
  | { tipo: TipoLancamento; categoria: string; descricao: string }
  | { tipo: "A_CLASSIFICAR" };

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
 * Transforma a classificação nos lançamentos a gravar. Toda linha do extrato gera ao menos um lançamento
 * na conta corrente com o valor da linha (nada fica de fora do caixa).
 * A descrição pública é o que o morador vai ler: nunca é copiada do MEMO do extrato.
 */
export function planejarClassificacao(
  linha: LinhaParaClassificar,
  c: Classificacao,
  categorias: CategoriaRef[],
): Resultado<LancamentoPlanejado[]> {
  // Todo movimento entra no caixa: o que ainda não foi classificado vira lançamento provisório.
  if (c.tipo === "A_CLASSIFICAR") {
    return {
      ok: true,
      valor: [
        {
          conta: CONTA.CORRENTE,
          data: linha.data,
          tipo: "MOVIMENTACAO",
          categoria: CATEGORIA_A_CLASSIFICAR,
          valor: linha.valor,
          descricao: CATEGORIA_A_CLASSIFICAR,
          unidadeId: null,
        },
      ],
    };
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

  if (c.tipo === "REEMBOLSO") {
    if (linha.valor >= 0) return { ok: false, erro: "Pagamento de reembolso precisa ser um débito (Pix enviado)." };
    if (!Number.isInteger(c.unidadeId) || c.unidadeId < 1 || c.unidadeId > 9) return { ok: false, erro: "Escolha a casa." };
    const saida: LancamentoPlanejado = {
      conta: CONTA.CORRENTE,
      data: linha.data,
      tipo: "MOVIMENTACAO",
      categoria: CATEGORIA_REEMBOLSO,
      valor: linha.valor,
      descricao: "Reembolso de despesa",
      unidadeId: c.unidadeId,
    };
    return { ok: true, valor: [saida, { ...saida, conta: CONTA.REEMBOLSOS, valor: -linha.valor }] };
  }

  const categoria = categorias.find((k) => k.nome === c.categoria);
  if (!categoria || categoria.tipo !== c.tipo) return { ok: false, erro: "Escolha uma categoria válida." };
  if (categoria.nome === CATEGORIA_CONTRIBUICAO) return { ok: false, erro: "Use a opção Contribuição, escolhendo a casa." };
  if (CATEGORIAS_ESPECIAIS.has(categoria.nome)) return { ok: false, erro: "Use a opção Pagamento de reembolso." };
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

/** Lançamento ativo (não estornado) de uma linha do extrato. */
export interface LancamentoAtivoDaLinha {
  conta: number;
  categoria: string;
}

/**
 * Primeira classificação sem estorno (#50): o lançamento provisório "A classificar" vira o definitivo
 * (mesmo id, só muda tipo, categoria, descrição e casa) quando:
 * - a linha tem só ele ativo, na conta corrente;
 * - a nova classificação não é "A classificar";
 * - o mês está aberto (com mês fechado a correção é por estorno, na data de correção);
 * - o primeiro lançamento planejado fica na conta corrente, com a mesma data e o mesmo valor da linha.
 * Fora disso (reclassificação de algo já classificado, mês fechado), corrige-se por estorno + novo.
 * A trava do banco (migration 0011) garante o mesmo: conta, valor, data, origem e linha não mudam.
 */
export function atualizaProvisorio(
  ativos: LancamentoAtivoDaLinha[],
  c: Classificacao,
  plano: LancamentoPlanejado[],
  linha: { data: string; valor: Centavos },
  mesFechado: boolean,
): boolean {
  const [ativo] = ativos;
  const [primeiro] = plano;
  return (
    ativos.length === 1 &&
    ativo!.categoria === CATEGORIA_A_CLASSIFICAR &&
    ativo!.conta === CONTA.CORRENTE &&
    c.tipo !== "A_CLASSIFICAR" &&
    !mesFechado &&
    primeiro !== undefined &&
    primeiro.conta === CONTA.CORRENTE &&
    primeiro.data === linha.data &&
    primeiro.valor === linha.valor
  );
}
