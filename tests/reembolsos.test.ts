import { describe, expect, it } from "vitest";
import { alocarPagamento, lancamentoDespesaDoMorador, validarDespesaDoMorador } from "../src/domain/reembolsos";
import { CONTA } from "../src/domain/classificacao";

const categorias = [
  { nome: "Manutenção e reparos", tipo: "DESPESA" as const },
  { nome: "Outras receitas", tipo: "RECEITA" as const },
];
const entrada = { unidade: "8", data: "2026-06-10", categoria: "Manutenção e reparos", valor: "180,00", descricao: " Troca da lâmpada do portão " };

describe("despesa paga por morador", () => {
  it("valida e gera a despesa na conta Reembolsos a pagar", () => {
    const v = validarDespesaDoMorador(entrada, categorias, "2026-11-30");
    expect(v).toEqual({
      ok: true,
      valor: { unidadeId: 8, data: "2026-06-10", categoria: "Manutenção e reparos", valor: 18000, descricao: "Troca da lâmpada do portão" },
    });
    expect(v.ok && lancamentoDespesaDoMorador(v.valor)).toMatchObject({ conta: CONTA.REEMBOLSOS, tipo: "DESPESA", valor: -18000, unidadeId: 8 });
  });

  it("aceita R$ 1.234,56", () => {
    expect(validarDespesaDoMorador({ ...entrada, valor: "1.234,56" }, categorias, "2026-11-30")).toMatchObject({ ok: true, valor: { valor: 123456 } });
  });

  it("recusa casa, data futura, categoria de receita e valor inválido", () => {
    expect(validarDespesaDoMorador({ ...entrada, unidade: "0" }, categorias, "2026-11-30")).toMatchObject({ ok: false });
    expect(validarDespesaDoMorador({ ...entrada, data: "2026-12-01" }, categorias, "2026-11-30")).toMatchObject({ ok: false });
    expect(validarDespesaDoMorador({ ...entrada, categoria: "Outras receitas" }, categorias, "2026-11-30")).toMatchObject({ ok: false });
    expect(validarDespesaDoMorador({ ...entrada, valor: "0" }, categorias, "2026-11-30")).toMatchObject({ ok: false });
    expect(validarDespesaDoMorador({ ...entrada, valor: "abc" }, categorias, "2026-11-30")).toMatchObject({ ok: false });
  });
});

describe("pagamento de reembolso por Pix", () => {
  const abertos = [
    { id: 2, unidadeId: 8, data: "2026-06-01", saldo: 5000 },
    { id: 1, unidadeId: 8, data: "2026-05-01", saldo: 18000 },
  ];
  it("abate do mais antigo para o mais novo, podendo ser parcial", () => {
    expect(alocarPagamento(-20000, abertos)).toEqual({ ok: true, pagamentos: [{ reembolsoId: 1, valor: 18000 }, { reembolsoId: 2, valor: 2000 }] });
    expect(alocarPagamento(-18000, abertos)).toEqual({ ok: true, pagamentos: [{ reembolsoId: 1, valor: 18000 }] });
  });
  it("recusa Pix maior que o devido ou casa sem reembolso", () => {
    expect(alocarPagamento(-30000, abertos)).toMatchObject({ ok: false });
    expect(alocarPagamento(-100, [])).toMatchObject({ ok: false, erro: expect.stringMatching(/Registre a despesa/) });
  });
});
