import type { Centavos } from "./dinheiro";
import { formatarBRL } from "./dinheiro";
import { competencias, type Competencia } from "./contribuicoes";
import { mesVizinho } from "./lancamentos";
import { montarPendencias } from "./pendencias";

/**
 * #56: relatório executivo de pagamentos por casa (só o síndico; nunca vai ao morador).
 * Os valores reaproveitam a regra do relatório de pendências (#26): montarPendencias.
 */
export type SituacaoMesCasa = "PAGO" | "ABERTO" | "ABATIDO" | "ANTES";

export const SIMBOLO: Record<SituacaoMesCasa, string> = { PAGO: "✔", ABERTO: "✖", ABATIDO: "↺", ANTES: "—" };
/** No PDF (fontes padrão, sem ✔ ✖ ↺): letra + legenda. */
export const LETRA: Record<SituacaoMesCasa, string> = { PAGO: "P", ABERTO: "A", ABATIDO: "R", ANTES: "-" };
export const NOME_SITUACAO_MES: Record<SituacaoMesCasa, string> = {
  PAGO: "pago",
  ABERTO: "em aberto",
  ABATIDO: "abatido por reembolso",
  ANTES: "antes do início",
};

export interface ContribuicaoMes {
  unidadeId: number;
  competencia: Competencia;
  valor: Centavos;
  /** valor ainda não quitado */
  devido: Centavos;
  /** alguma parte quitada por compensação de reembolso */
  porReembolso: boolean;
}

/** Situação de uma casa num mês. Pago em parte ainda é "em aberto". */
export function situacaoDoMes(m: ContribuicaoMes | undefined): SituacaoMesCasa {
  if (!m) return "ANTES";
  if (m.devido > 0) return "ABERTO";
  return m.porReembolso ? "ABATIDO" : "PAGO";
}

export interface FiltroPeriodo {
  /** ano inteiro (AAAA) */
  ano?: string;
  de?: string;
  ate?: string;
}

/**
 * Período do relatório: do início do sistema (ou do mês escolhido) até o mês anterior ao corrente.
 * O mês corrente nunca entra.
 */
export function periodoDoRelatorio(p: { hoje: string; inicioSistema: Competencia | null; filtro: FiltroPeriodo }): { de: Competencia; ate: Competencia } | { erro: string } {
  const limite = mesVizinho(p.hoje.slice(0, 7), -1);
  if (!p.inicioSistema || p.inicioSistema > limite) return { erro: "Ainda não há mês completo para o relatório." };
  const mes = /^\d{4}-(0[1-9]|1[0-2])$/;
  let de = p.inicioSistema;
  let ate = limite;
  if (p.filtro.ano) {
    if (!/^\d{4}$/.test(p.filtro.ano)) return { erro: "Ano inválido." };
    de = `${p.filtro.ano}-01`;
    ate = `${p.filtro.ano}-12`;
  } else {
    if (p.filtro.de) {
      if (!mes.test(p.filtro.de)) return { erro: "Mês inicial inválido." };
      de = p.filtro.de;
    }
    if (p.filtro.ate) {
      if (!mes.test(p.filtro.ate)) return { erro: "Mês final inválido." };
      ate = p.filtro.ate;
    }
  }
  if (de < p.inicioSistema) de = p.inicioSistema;
  if (ate > limite) ate = limite;
  if (de > ate) return { erro: "O período escolhido não tem mês completo (o mês corrente fica de fora)." };
  return { de, ate };
}

export interface LinhaCasa {
  unidadeId: number;
  responsaveis: string[];
  meses: { competencia: Competencia; situacao: SituacaoMesCasa; devido: Centavos }[];
  mesesPagos: number;
  mesesEmAberto: number;
  /** os mesmos números do relatório de pendências (#26) para o período */
  emAberto: Centavos;
  aReembolsar: Centavos;
  credito: Centavos;
  aAcertar: Centavos;
}

export interface RelatorioPagamentos {
  de: Competencia;
  ate: Competencia;
  meses: Competencia[];
  casas: LinhaCasa[];
  rodape: {
    arrecadado: Centavos;
    emAberto: Centavos;
    /** arrecadado ÷ devido no período, em % inteiro */
    adimplencia: number;
    casasEmDia: number;
    totalCasas: number;
  };
}

export function montarRelatorioPagamentos(p: {
  de: Competencia;
  ate: Competencia;
  casas: number[];
  contribuicoes: ContribuicaoMes[];
  responsaveis: Map<number, string[]>;
  reembolsos: { unidadeId: number; saldo: Centavos }[];
  creditos: { unidadeId: number; disponivel: Centavos }[];
  soComPendencia?: boolean;
}): RelatorioPagamentos {
  const meses = competencias(p.de, p.ate);
  const doPeriodo = p.contribuicoes.filter((c) => c.competencia >= p.de && c.competencia <= p.ate);
  const pend = montarPendencias(p.casas, doPeriodo, p.reembolsos, p.creditos);
  const todas = p.casas.map((unidadeId, i): LinhaCasa => {
    const porMes = new Map(doPeriodo.filter((c) => c.unidadeId === unidadeId).map((c) => [c.competencia, c]));
    const linha = meses.map((competencia) => {
      const m = porMes.get(competencia);
      return { competencia, situacao: situacaoDoMes(m), devido: m?.devido ?? 0 };
    });
    const x = pend[i]!;
    return {
      unidadeId,
      responsaveis: p.responsaveis.get(unidadeId) ?? [],
      meses: linha,
      mesesPagos: linha.filter((m) => m.situacao === "PAGO" || m.situacao === "ABATIDO").length,
      mesesEmAberto: linha.filter((m) => m.situacao === "ABERTO").length,
      emAberto: x.emAberto,
      aReembolsar: x.aReembolsar,
      credito: x.credito,
      aAcertar: x.aAcertar,
    };
  });
  const devidoTotal = doPeriodo.reduce((s, c) => s + c.valor, 0);
  const emAberto = doPeriodo.reduce((s, c) => s + c.devido, 0);
  const arrecadado = devidoTotal - emAberto;
  return {
    de: p.de,
    ate: p.ate,
    meses,
    casas: p.soComPendencia ? todas.filter((c) => c.mesesEmAberto > 0 || c.aAcertar > 0) : todas,
    rodape: {
      arrecadado,
      emAberto,
      adimplencia: devidoTotal ? Math.floor((arrecadado / devidoTotal) * 100) : 100,
      casasEmDia: todas.filter((c) => c.mesesEmAberto === 0).length,
      totalCasas: todas.length,
    },
  };
}

/** "R$ 1.234,56" → "1234,56" (CSV para planilha em português). */
const numero = (v: Centavos) => formatarBRL(v).replace("R$ ", "").replace(/\./g, "");
const campo = (t: string) => (/[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
/** Texto livre (nomes): começando com = + - @, o Excel trataria como fórmula; o apóstrofo neutraliza. */
const semFormula = (t: string) => (/^[=+\-@\t\r]/.test(t) ? `'${t}` : t);

/** Reembolsos e créditos não têm mês de referência: entram com o saldo de hoje, mesmo com filtro de período. */
export const NOTA_SALDOS_DE_HOJE =
  "Reembolsos a compensar e crédito sem baixa são os saldos de hoje, não só do período escolhido. O saldo a acertar soma os dois com o em aberto do período.";

/** CSV separado por ";" (Excel/Planilhas em português), com BOM para acentos. */
export function relatorioEmCsv(r: RelatorioPagamentos): string {
  const cab = ["Casa", "Responsáveis", ...r.meses, "Meses pagos", "Meses em aberto", "Valor em aberto", "Reembolsos a compensar", "Crédito sem baixa", "Saldo a acertar"];
  const linhas = r.casas.map((c) => [
    `Casa ${c.unidadeId}`,
    semFormula(c.responsaveis.join(", ")),
    ...c.meses.map((m) => NOME_SITUACAO_MES[m.situacao]),
    String(c.mesesPagos),
    String(c.mesesEmAberto),
    numero(c.emAberto),
    numero(c.aReembolsar),
    numero(c.credito),
    numero(c.aAcertar),
  ]);
  const rod = [
    ["Total do condomínio"],
    ["Arrecadado no período", numero(r.rodape.arrecadado)],
    ["Em aberto no período", numero(r.rodape.emAberto)],
    ["Adimplência (%)", String(r.rodape.adimplencia)],
    ["Casas em dia", `${r.rodape.casasEmDia} de ${r.rodape.totalCasas}`],
    [NOTA_SALDOS_DE_HOJE],
  ];
  return "﻿" + [cab, ...linhas, [], ...rod].map((l) => l.map(campo).join(";")).join("\r\n") + "\r\n";
}
