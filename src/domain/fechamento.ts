import type { Centavos } from "./dinheiro";
import type { Competencia } from "./calendario";
import { formatarBRL } from "./dinheiro";
import { mesVizinho } from "./lancamentos";
import { TEXTO_HISTORICO, TEXTO_LIMITE_VALOR, type ResumoSemComprovante } from "./comprovantes";

/** Último dia do mês: "2026-02" → "2026-02-28". */
export function ultimoDiaDoMes(c: Competencia): string {
  const [a, m] = c.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
}

export interface EntradaChecklist {
  competencia: Competencia;
  /** null quando é o primeiro mês do sistema */
  anteriorFechado: boolean | null;
  pendentes: number;
  /** Despesas sem comprovante, por situação (#54). */
  semComprovante: ResumoSemComprovante;
  extrato: { periodoFim: string; saldoExtrato: Centavos; saldoCalculado: Centavos } | null;
}

export interface ItemChecklist {
  ok: boolean;
  texto: string;
  /** link para resolver */
  acao?: { texto: string; href: string };
}

/** RN09: condições para fechar o mês. Contribuições em aberto não bloqueiam. */
export function checklistFechamento(e: EntradaChecklist): { itens: ItemChecklist[]; pode: boolean } {
  const c = e.competencia;
  const itens: ItemChecklist[] = [];
  if (e.anteriorFechado !== null) {
    itens.push(
      e.anteriorFechado
        ? { ok: true, texto: "Mês anterior fechado" }
        : { ok: false, texto: "Feche antes o mês anterior", acao: { texto: "Ver", href: `/sindico/fechamento?mes=${mesVizinho(c, -1)}` } },
    );
  }
  if (!e.extrato) {
    itens.push({ ok: false, texto: "Extrato do mês ainda não importado", acao: { texto: "Importar", href: "/sindico/extrato/importar" } });
  } else if (e.extrato.periodoFim < ultimoDiaDoMes(c)) {
    itens.push({
      ok: false,
      texto: `Extrato importado só até ${e.extrato.periodoFim.split("-").reverse().join("/")}: importe o mês completo`,
      acao: { texto: "Importar", href: "/sindico/extrato/importar" },
    });
  } else {
    const dif = e.extrato.saldoExtrato - e.extrato.saldoCalculado;
    itens.push(
      dif === 0
        ? { ok: true, texto: `Saldo da conta corrente confere com o extrato (${formatarBRL(e.extrato.saldoExtrato)})` }
        : { ok: false, texto: `Diferença de ${formatarBRL(dif)} entre o extrato e o sistema`, acao: { texto: "Conferir", href: `/sindico/lancamentos?mes=${c}` } },
    );
  }
  itens.push(
    e.pendentes === 0
      ? { ok: true, texto: "Nenhuma linha a classificar" }
      : { ok: false, texto: `${e.pendentes} ${e.pendentes === 1 ? "linha" : "linhas"} a classificar`, acao: { texto: "Classificar", href: "/sindico/extrato/classificar" } },
  );
  const sc = e.semComprovante;
  const plural = (n: number) => (n === 1 ? "despesa" : "despesas");
  const semComp = `/sindico/lancamentos/sem-comprovante?mes=${c}&voltar=${encodeURIComponent(`/sindico/fechamento?mes=${c}`)}`;
  if (sc.falta + sc.aJustificar + sc.historico + sc.justificadas === 0) {
    itens.push({ ok: true, texto: "Todas as despesas têm comprovante" });
  }
  if (sc.falta) itens.push({ ok: false, texto: `${sc.falta} ${plural(sc.falta)} sem comprovante`, acao: { texto: "Anexar", href: semComp } });
  if (sc.aJustificar) {
    itens.push({
      ok: false,
      texto: `${sc.aJustificar} ${plural(sc.aJustificar)} até ${TEXTO_LIMITE_VALOR} sem comprovante e sem justificativa`,
      acao: { texto: "Justificar", href: semComp },
    });
  }
  // Informativos (✔): dispensadas não bloqueiam (#54).
  if (sc.historico) itens.push({ ok: true, texto: `${sc.historico} ${plural(sc.historico)} sem comprovante (${TEXTO_HISTORICO})` });
  if (sc.justificadas) itens.push({ ok: true, texto: `${sc.justificadas} ${plural(sc.justificadas)} até ${TEXTO_LIMITE_VALOR} com justificativa` });
  return { itens, pode: itens.every((i) => i.ok) };
}

/**
 * Fundo de reserva: o rendimento da aplicação não vem no OFX. O síndico informa o saldo no fim do mês
 * e o rendimento é a diferença, descontadas aplicações e resgates do mês.
 */
export function rendimentoDaAplicacao(p: { saldoAnterior: Centavos; movimentoDoMes: Centavos; saldoInformado: Centavos }): Centavos {
  return p.saldoInformado - (p.saldoAnterior + p.movimentoDoMes);
}

/** Lê "10.523,45", "10523,45" ou "10523.45" em centavos. */
export function lerValor(texto: string): Centavos | undefined {
  const t = texto.trim().replace(/^R\$\s*/, "");
  if (!t) return undefined;
  const normal = /,\d{1,2}$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(normal)) return undefined;
  const [i, f = ""] = normal.replace("-", "").split(".");
  const v = Number(i) * 100 + Number(f.padEnd(2, "0"));
  return normal.startsWith("-") ? -v : v;
}

// ===== Fechamento semestral (RN10) =====

/** "2026-1" (jan–jun) ou "2026-2" (jul–dez). */
export type Semestre = string;

export function semestreDe(c: Competencia): Semestre {
  return `${c.slice(0, 4)}-${Number(c.slice(5, 7)) <= 6 ? 1 : 2}`;
}

export function mesesDoSemestre(s: Semestre): Competencia[] {
  const [ano, n] = s.split("-");
  const ini = n === "1" ? 1 : 7;
  return Array.from({ length: 6 }, (_, i) => `${ano}-${String(ini + i).padStart(2, "0")}`);
}

export function nomeDoSemestre(s: Semestre): string {
  const [ano, n] = s.split("-");
  return `${n === "1" ? "1º semestre (jan–jun)" : "2º semestre (jul–dez)"} de ${ano}`;
}

/**
 * Semestre pronto para o relatório: todos os meses do semestre que existem no sistema estão fechados,
 * incluindo o último (junho ou dezembro).
 */
export function semestrePronto(s: Semestre, meses: { competencia: Competencia; status: "ABERTA" | "FECHADA" }[]): boolean {
  const doSemestre = mesesDoSemestre(s);
  const existentes = meses.filter((m) => doSemestre.includes(m.competencia));
  const ultimo = existentes.find((m) => m.competencia === doSemestre[5]);
  return !!ultimo && existentes.every((m) => m.status === "FECHADA");
}
