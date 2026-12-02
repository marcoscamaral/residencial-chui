import { describe, expect, it } from "vitest";
import { checklistFechamento, lerValor, mesesDoSemestre, nomeDoSemestre, rendimentoDaAplicacao, semestreDe, semestrePronto, ultimoDiaDoMes } from "../src/domain/fechamento";

const base = {
  competencia: "2026-06",
  anteriorFechado: true,
  pendentes: 0,
  semComprovante: { falta: 0, aJustificar: 0, historico: 0, justificadas: 0 },
  extrato: { periodoFim: "2026-06-30", saldoExtrato: 416281, saldoCalculado: 416281 },
};

describe("fechamento mensal (RN09)", () => {
  it("último dia do mês", () => {
    expect(ultimoDiaDoMes("2026-02")).toBe("2026-02-28");
    expect(ultimoDiaDoMes("2024-02")).toBe("2024-02-29");
    expect(ultimoDiaDoMes("2026-12")).toBe("2026-12-31");
  });

  it("pode fechar com tudo certo", () => {
    expect(checklistFechamento(base).pode).toBe(true);
    // primeiro mês: não exige anterior
    const r = checklistFechamento({ ...base, competencia: "2025-01", anteriorFechado: null, extrato: { ...base.extrato, periodoFim: "2025-01-31" } });
    expect(r.pode).toBe(true);
    expect(r.itens.some((i) => /anterior/.test(i.texto))).toBe(false);
  });

  it("bloqueia: anterior aberto, pendências, sem comprovante, extrato parcial, diferença, sem extrato", () => {
    expect(checklistFechamento({ ...base, anteriorFechado: false }).pode).toBe(false);
    expect(checklistFechamento({ ...base, pendentes: 2 }).pode).toBe(false);
    expect(checklistFechamento({ ...base, semComprovante: { ...base.semComprovante, falta: 1 } }).pode).toBe(false);
    const parcial = checklistFechamento({ ...base, extrato: { ...base.extrato, periodoFim: "2026-06-28" } });
    expect(parcial.pode).toBe(false);
    expect(parcial.itens.find((i) => !i.ok)!.texto).toMatch(/28\/06\/2026/);
    const dif = checklistFechamento({ ...base, extrato: { ...base.extrato, saldoCalculado: 434281 } });
    expect(dif.itens.find((i) => !i.ok)!.texto).toMatch(/Diferença de -R\$ 180,00|Diferença de R\$ -180,00|−/);
    expect(checklistFechamento({ ...base, extrato: null }).pode).toBe(false);
  });
});

describe("fundo de reserva", () => {
  it("rendimento = saldo informado − (anterior + aplicações − resgates)", () => {
    expect(rendimentoDaAplicacao({ saldoAnterior: 0, movimentoDoMes: 1000000, saldoInformado: 1000000 })).toBe(0);
    expect(rendimentoDaAplicacao({ saldoAnterior: 1000000, movimentoDoMes: 0, saldoInformado: 1008532 })).toBe(8532);
    expect(rendimentoDaAplicacao({ saldoAnterior: 1008532, movimentoDoMes: -300000, saldoInformado: 712000 })).toBe(3468);
  });

  it("lê valores em reais", () => {
    expect(lerValor("10.085,32")).toBe(1008532);
    expect(lerValor("10085,32")).toBe(1008532);
    expect(lerValor("R$ 10085.32")).toBe(1008532);
    expect(lerValor("10000")).toBe(1000000);
    expect(lerValor("")).toBeUndefined();
    expect(lerValor("abc")).toBeUndefined();
  });
});

describe("fechamento semestral (RN10)", () => {
  it("semestre do mês e seus meses", () => {
    expect(semestreDe("2025-06")).toBe("2025-1");
    expect(semestreDe("2025-07")).toBe("2025-2");
    expect(mesesDoSemestre("2026-2")).toEqual(["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(nomeDoSemestre("2025-1")).toBe("1º semestre (jan–jun) de 2025");
  });

  it("pronto só com todos os meses fechados, incluindo o último", () => {
    const meses = mesesDoSemestre("2025-1").map((c) => ({ competencia: c, status: "FECHADA" as const }));
    expect(semestrePronto("2025-1", meses)).toBe(true);
    expect(semestrePronto("2025-1", meses.map((m, i) => (i === 3 ? { ...m, status: "ABERTA" as const } : m)))).toBe(false);
    expect(semestrePronto("2025-1", meses.slice(0, 5))).toBe(false);
    // sistema começou no meio do semestre: valem os meses existentes
    expect(semestrePronto("2025-1", meses.slice(2))).toBe(true);
  });
});
