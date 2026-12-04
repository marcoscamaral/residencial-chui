import { describe, expect, it } from "vitest";
import { conciliar, mesVizinho, planejarEstorno, planejarTrocaDeCategoria, totaisDoMes, type LancamentoBase } from "../src/domain/lancamentos";

const base: LancamentoBase = {
  id: 1, conta: 1, data: "2026-06-10", tipo: "DESPESA", categoriaId: 8, valor: -17500, descricao: "Limpeza",
  origem: "OFX", linhaExtratoId: 50, unidadeId: null, estornoDeId: null, estornado: false,
};
const aberto = () => false;

describe("totais do mês", () => {
  it("soma receitas e despesas; estorno anula o original; movimentação não entra", () => {
    expect(
      totaisDoMes([
        { tipo: "RECEITA", valor: 48000 },
        { tipo: "DESPESA", valor: -17500 },
        { tipo: "DESPESA", valor: 17500 }, // estorno
        { tipo: "DESPESA", valor: -8124 },
        { tipo: "MOVIMENTACAO", valor: -1000000 },
      ]),
    ).toEqual({ receitas: 48000, despesas: 8124, resultado: 39876 });
  });
});

describe("conciliação (RN12)", () => {
  it("confere só sem diferença e sem pendência", () => {
    expect(conciliar({ saldoExtrato: 416281, saldoCalculado: 416281, pendentes: 0, ignoradas: 0 })).toMatchObject({ diferenca: 0, ok: true });
    expect(conciliar({ saldoExtrato: 416281, saldoCalculado: 434281, pendentes: 1, ignoradas: 0 })).toMatchObject({ diferenca: -18000, ok: false });
    expect(conciliar({ saldoExtrato: 1, saldoCalculado: 1, pendentes: 2, ignoradas: 0 }).ok).toBe(false);
  });
});

describe("estorno (RN08)", () => {
  it("lançamento do extrato: inverte e reabre a linha", () => {
    const r = planejarEstorno(base, [base], aberto);
    expect(r).toEqual({
      ok: true,
      reabrirLinha: 50,
      estornos: [{ estornoDe: 1, conta: 1, data: "2026-06-10", tipo: "DESPESA", categoriaId: 8, valor: 17500, descricao: "Estorno: Limpeza", unidadeId: null }],
    });
  });

  it("movimentação: estorna junto a contrapartida", () => {
    const corrente = { ...base, tipo: "MOVIMENTACAO" as const, valor: -1000000 };
    const aplicacao = { ...corrente, id: 2, conta: 2, valor: 1000000 };
    const r = planejarEstorno(aplicacao, [corrente, aplicacao], aberto);
    expect(r.ok && r.estornos.map((e) => [e.conta, e.valor])).toEqual([[1, 1000000], [2, -1000000]]);
  });

  it("manual não tem linha a reabrir", () => {
    const r = planejarEstorno({ ...base, origem: "MANUAL", linhaExtratoId: null }, [], aberto);
    expect(r).toMatchObject({ ok: true, reabrirLinha: null });
  });

  it("recusa estorno de estorno, já estornado, rendimento e mês fechado", () => {
    expect(planejarEstorno({ ...base, estornoDeId: 9 }, [], aberto)).toMatchObject({ ok: false });
    expect(planejarEstorno({ ...base, estornado: true }, [], aberto)).toMatchObject({ ok: false });
    expect(planejarEstorno({ ...base, origem: "SISTEMA" }, [], aberto)).toMatchObject({ ok: false });
    expect(planejarEstorno(base, [base], (c) => c === "2026-06")).toMatchObject({ ok: false, erro: expect.stringMatching(/fechado/) });
  });

  it("descrição do estorno não passa de 80 caracteres", () => {
    const r = planejarEstorno({ ...base, descricao: "x".repeat(80) }, [], aberto);
    expect(r.ok && r.estornos[0]!.descricao.length).toBe(80);
  });
});

describe("mês vizinho", () => {
  it("vira o ano", () => {
    expect(mesVizinho("2026-12", 1)).toBe("2027-01");
    expect(mesVizinho("2025-01", -1)).toBe("2024-12");
    expect(mesVizinho("2026-06", 1)).toBe("2026-07");
  });
});

describe("troca de categoria de lançamento manual", () => {
  const manual = { ...base, origem: "MANUAL" as const, linhaExtratoId: null, conta: 4, unidadeId: 8 };
  const cats = [
    { nome: "Limpeza", tipo: "DESPESA" as const },
    { nome: "Manutenção e reparos", tipo: "DESPESA" as const },
    { nome: "Outras receitas", tipo: "RECEITA" as const },
  ];
  it("troca categoria e descrição de despesa", () => {
    expect(planejarTrocaDeCategoria(manual, { categoria: "Manutenção e reparos", descricao: " Portão " }, cats, "Limpeza")).toEqual({ ok: true, descricao: "Portão", tipo: "DESPESA" });
  });
  it("recusa sinal incompatível com o tipo novo, nada mudou, extrato e estornado", () => {
    expect(planejarTrocaDeCategoria(manual, { categoria: "Outras receitas", descricao: "" }, cats, "Limpeza")).toMatchObject({ ok: false });
    expect(planejarTrocaDeCategoria(manual, { categoria: "Limpeza", descricao: "Limpeza" }, cats, "Limpeza")).toMatchObject({ ok: false, erro: "Nada mudou." });
    expect(planejarTrocaDeCategoria(base, { categoria: "Manutenção e reparos", descricao: "" }, cats, "Limpeza")).toMatchObject({ ok: false });
    expect(planejarTrocaDeCategoria({ ...manual, estornado: true }, { categoria: "Manutenção e reparos", descricao: "" }, cats, "Limpeza")).toMatchObject({ ok: false });
  });
});
