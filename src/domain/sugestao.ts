import type { Centavos } from "./dinheiro";
import { lerPix, normalizarNome } from "./pix";
import type { Classificacao, TipoLancamento } from "./classificacao";
import type { ReembolsoAberto } from "./reembolsos";

/**
 * Sugestão automática de classificação (o síndico sempre confirma).
 *
 * Ordem:
 * 1. Pix recebido de pagador cadastrado → contribuição da casa (documento primeiro, depois nome).
 * 2. Padrões fixos do Nubank: pagamento de fatura, aplicação e resgate RDB.
 * 3. Pix enviado a pagador cadastrado → pagamento de reembolso da casa (se houver reembolso em aberto que cubra).
 * 4. Regra aprendida pelo favorecido (nome primeiro; documento com outro nome só como "confira").
 * 5. Concessionárias conhecidas (SABESP → Água; ENEL/Eletropaulo → Energia).
 * 6. Movimento sem contraparte (ex.: tarifa) já classificado antes: pelo texto do extrato, sem números.
 * 7. "Débito em conta" (sem favorecido): mesmo valor já classificado; senão, início do mês → Água,
 *    fim → Energia, como "confira".
 * Sugestão "confira" aparece para o síndico, mas não vem marcada na confirmação em lote.
 */
export interface Sugestao {
  /** Ausente quando é só um aviso (ex.: provável reembolso). */
  classificacao?: Classificacao;
  motivo: string;
  /** Sinal fraco: aparece, mas não vem marcada na confirmação em lote. */
  conferir?: true;
}

export interface PagadorRef {
  unidadeId: number;
  nome: string;
  documento: string | null;
}

export interface Regra {
  nome: string | null;
  documento: string | null;
  tipo: TipoLancamento;
  categoria: string;
  descricao: string;
}

export interface DebitoClassificado {
  valor: Centavos;
  categoria: string;
  descricao: string;
}

export interface ContextoSugestao {
  pagadores: PagadorRef[];
  regras: Regra[];
  /** "Débito em conta" já classificados como despesa */
  debitosEmConta: DebitoClassificado[];
  /** Reembolsos em aberto (RN06) */
  reembolsosAbertos?: ReembolsoAberto[];
}

export interface LinhaSugestao {
  memo: string;
  valor: Centavos;
  data: string;
}

const AGUA = "Água (áreas comuns)";
const ENERGIA = "Energia (áreas comuns)";
const FATURA = "Pagamento da fatura do cartão";
const APLICACAO = "Aplicação / resgate do fundo de reserva";
export const MEMO_DEBITO_EM_CONTA = "Débito em conta";
/** Acima disso não sugere contribuição (ex.: aporte inicial de R$ 14.056,37 vindo de um morador). */
export const LIMITE_SUGESTAO_CONTRIBUICAO: Centavos = 200000;

/** Quem recebeu o pagamento (Pix enviado, boleto, débito automático, compra no débito). */
export function favorecido(memo: string): { nome: string; documento: string | null } | undefined {
  const pix = lerPix(memo);
  if (pix) return pix.direcao === "enviado" && pix.nome ? { nome: pix.nome, documento: pix.documento ?? null } : undefined;
  const m = /^(?:Pagamento de boleto efetuado|D[ée]bito autom[áa]tico|Compra no d[ée]bito) - (.+)$/i.exec(memo.trim());
  const nome = m ? normalizarNome(m[1]!) : "";
  return nome ? { nome, documento: null } : undefined;
}

/** Quem está do outro lado do movimento: favorecido (saídas) ou remetente de Pix recebido. */
export function contraparte(memo: string): { nome: string; documento: string | null } | undefined {
  const pix = lerPix(memo);
  if (pix?.direcao === "recebido") return pix.nome ? { nome: pix.nome, documento: pix.documento ?? null } : undefined;
  return favorecido(memo);
}

/** Chave para lembrar movimentos sem contraparte (ex.: "Tarifa de manutenção"): o texto sem números. */
export function chaveDoMemo(memo: string): string {
  return `MEMO ${normalizarNome(memo.replace(/[\d.,/:-]+/g, " "))}`;
}

/** Casa do pagador: documento primeiro (o nome muda entre bancos), depois nome. Ambíguo = sem casa. */
export function casaDoPagador(nome: string, documento: string | null, pagadores: PagadorRef[]): number | undefined {
  const unica = (lista: PagadorRef[]) => {
    const casas = new Set(lista.map((p) => p.unidadeId));
    return casas.size === 1 ? [...casas][0] : undefined;
  };
  if (documento) {
    const porDoc = unica(pagadores.filter((p) => p.documento === documento));
    if (porDoc !== undefined) return porDoc;
  }
  return unica(pagadores.filter((p) => p.nome === nome && (!documento || !p.documento || p.documento === documento)));
}

function sinalConfere(tipo: TipoLancamento, valor: Centavos): boolean {
  if (tipo === "DESPESA") return valor < 0;
  if (tipo === "RECEITA") return valor > 0;
  return true;
}

function porRegra(f: { nome: string; documento: string | null }, valor: Centavos, regras: Regra[]): Sugestao | undefined {
  const validas = regras.filter((r) => sinalConfere(r.tipo, valor));
  const pick = (lista: Regra[], motivo: string, conferir: boolean): Sugestao | undefined => {
    const chaves = new Set(lista.map((r) => `${r.tipo}|${r.categoria}`));
    if (chaves.size !== 1) return undefined;
    const r = lista[lista.length - 1]!;
    const s: Sugestao = { classificacao: { tipo: r.tipo, categoria: r.categoria, descricao: r.descricao }, motivo };
    return conferir ? { ...s, conferir: true } : s;
  };
  return (
    pick(validas.filter((r) => r.nome === f.nome), "mesmo favorecido classificado antes", false) ??
    (f.documento
      ? pick(validas.filter((r) => r.documento === f.documento), "mesmo documento, com outro nome: confira", true)
      : undefined)
  );
}

export function sugerir(linha: LinhaSugestao, ctx: ContextoSugestao): Sugestao | undefined {
  const memo = linha.memo.trim();
  const pix = lerPix(memo);

  // 1. Contribuição
  if (pix?.direcao === "recebido" && linha.valor > 0) {
    const casa = casaDoPagador(pix.nome, pix.documento ?? null, ctx.pagadores);
    if (casa !== undefined && linha.valor > LIMITE_SUGESTAO_CONTRIBUICAO) {
      return { motivo: `Pix da Casa ${casa} com valor alto: confira se é contribuição` };
    }
    if (casa !== undefined) {
      return { classificacao: { tipo: "CONTRIBUICAO", unidadeId: casa }, motivo: `pagador cadastrado na Casa ${casa}` };
    }
    // remetente que não é pagador de casa: regra aprendida (ex.: outra receita)
    return pix.nome ? porRegra({ nome: pix.nome, documento: pix.documento ?? null }, linha.valor, ctx.regras) : undefined;
  }

  // 2. Padrões fixos
  if (/^Pagamento de fatura$/i.test(memo) && linha.valor < 0) {
    return { classificacao: { tipo: "MOVIMENTACAO", categoria: FATURA, descricao: FATURA }, motivo: "pagamento de fatura" };
  }
  if (/^Aplica[çc][ãa]o RDB/i.test(memo) && linha.valor < 0) {
    return {
      classificacao: { tipo: "MOVIMENTACAO", categoria: APLICACAO, descricao: "Aplicação no fundo de reserva" },
      motivo: "aplicação RDB",
    };
  }
  if (/^Resgate RDB/i.test(memo) && linha.valor > 0) {
    return {
      classificacao: { tipo: "MOVIMENTACAO", categoria: APLICACAO, descricao: "Resgate do fundo de reserva" },
      motivo: "resgate RDB",
    };
  }

  const f = favorecido(memo);
  if (f) {
    // 3. Pix para morador: pagamento de reembolso
    if (pix?.direcao === "enviado") {
      const casa = casaDoPagador(f.nome, f.documento, ctx.pagadores);
      if (casa !== undefined) {
        const abertos = (ctx.reembolsosAbertos ?? []).filter((r) => r.unidadeId === casa);
        const total = abertos.reduce((s, r) => s + r.saldo, 0);
        const valor = -linha.valor;
        if (!abertos.length) {
          return { motivo: `Pix para pagador da Casa ${casa}: provável reembolso. Registre antes a despesa paga pelo morador.` };
        }
        if (valor > total) return { motivo: `Pix para a Casa ${casa} maior que os reembolsos em aberto: confira` };
        const exato = valor === total || abertos.some((r) => r.saldo === valor);
        const s: Sugestao = {
          classificacao: { tipo: "REEMBOLSO", unidadeId: casa },
          motivo: exato ? `reembolso em aberto da Casa ${casa}` : `reembolso da Casa ${casa}, pagamento parcial: confira`,
        };
        return exato ? s : { ...s, conferir: true };
      }
    }
    // 4. Regra aprendida
    const regra = porRegra(f, linha.valor, ctx.regras);
    if (regra) return regra;
    // 5. Concessionárias
    if (linha.valor < 0 && /SABESP/.test(f.nome)) {
      return { classificacao: { tipo: "DESPESA", categoria: AGUA, descricao: "Conta de água" }, motivo: "SABESP" };
    }
    if (linha.valor < 0 && /\bENEL\b|ELETROPAULO/.test(f.nome)) {
      return { classificacao: { tipo: "DESPESA", categoria: ENERGIA, descricao: "Conta de energia" }, motivo: "concessionária de energia" };
    }
    return undefined;
  }

  // 6. Movimento sem contraparte já classificado antes (pelo texto do extrato)
  if (memo !== MEMO_DEBITO_EM_CONTA) {
    const r = porRegra({ nome: chaveDoMemo(memo), documento: null }, linha.valor, ctx.regras);
    if (r) return { ...r, motivo: "mesmo tipo de movimento classificado antes" };
  }

  // 7. Débito em conta
  if (memo === MEMO_DEBITO_EM_CONTA && linha.valor < 0) {
    const igual = [...ctx.debitosEmConta].reverse().find((d) => d.valor === linha.valor);
    if (igual) {
      return {
        classificacao: { tipo: "DESPESA", categoria: igual.categoria, descricao: igual.descricao },
        motivo: "mesmo valor de um débito em conta anterior",
      };
    }
    const dia = Number(linha.data.slice(8, 10));
    return dia <= 15
      ? { classificacao: { tipo: "DESPESA", categoria: AGUA, descricao: "Conta de água" }, motivo: "débito no início do mês: confira a conta", conferir: true }
      : { classificacao: { tipo: "DESPESA", categoria: ENERGIA, descricao: "Conta de energia" }, motivo: "débito no fim do mês: confira a conta", conferir: true };
  }
  return undefined;
}

/** Regra a aprender quando o síndico classifica uma linha (só para favorecidos identificáveis). */
/**
 * Regra a aprender com a classificação manual, para a próxima importação:
 * pela contraparte (favorecido ou remetente) ou, sem contraparte, pelo texto do extrato.
 * "Débito em conta" aprende pelo valor (histórico), não por regra.
 */
export function regraAprendida(memo: string, c: Classificacao, descricaoGravada: string): Regra | undefined {
  if (c.tipo === "CONTRIBUICAO" || c.tipo === "REEMBOLSO" || c.tipo === "A_CLASSIFICAR") return undefined;
  const k = contraparte(memo);
  if (k) return { nome: k.nome, documento: k.documento, tipo: c.tipo, categoria: c.categoria, descricao: descricaoGravada };
  if (memo.trim() === MEMO_DEBITO_EM_CONTA) return undefined;
  return { nome: chaveDoMemo(memo), documento: null, tipo: c.tipo, categoria: c.categoria, descricao: descricaoGravada };
}

/** Sugestão segura o bastante para classificar sozinho na importação. */
export function classificacaoAutomatica(s: Sugestao | undefined): Classificacao | undefined {
  return s?.classificacao && !s.conferir ? s.classificacao : undefined;
}

/** Pagador a cadastrar quando o síndico classifica um Pix recebido como contribuição. */
export function pagadorAprendido(memo: string, c: Classificacao): PagadorRef | undefined {
  if (c.tipo !== "CONTRIBUICAO") return undefined;
  const pix = lerPix(memo);
  if (pix?.direcao !== "recebido" || !pix.nome) return undefined;
  return { unidadeId: c.unidadeId, nome: pix.nome, documento: pix.documento ?? null };
}
