import { describe, expect, it } from "vitest";
import { protegida, validarCategoria } from "../src/domain/categorias";

const existentes = [
  { id: 1, nome: "Limpeza" },
  { id: 2, nome: "Manutenção e reparos" },
];

describe("categorias", () => {
  it("inclui receita ou despesa com nome limpo", () => {
    expect(validarCategoria({ nome: "  Salão  de festas ", tipo: "RECEITA", exigeComprovante: false }, existentes)).toEqual({
      ok: true,
      valor: { nome: "Salão de festas", tipo: "RECEITA", exigeComprovante: false },
    });
  });

  it("recusa nome repetido (sem diferenciar acento e maiúsculas), tipo movimentação e nome curto", () => {
    expect(validarCategoria({ nome: "manutencao E REPAROS", tipo: "DESPESA", exigeComprovante: true }, existentes)).toMatchObject({ ok: false });
    expect(validarCategoria({ nome: "Transferência", tipo: "MOVIMENTACAO", exigeComprovante: false }, existentes)).toMatchObject({ ok: false });
    expect(validarCategoria({ nome: "x", tipo: "DESPESA", exigeComprovante: true }, existentes)).toMatchObject({ ok: false });
  });

  it("renomear a própria categoria não conta como repetida", () => {
    expect(validarCategoria({ nome: "LIMPEZA", tipo: "DESPESA", exigeComprovante: true }, existentes, 1)).toMatchObject({ ok: true });
  });

  it("protege as categorias que o sistema usa e as movimentações", () => {
    expect(protegida({ nome: "Contribuição mensal", tipo: "RECEITA" })).toBe(true);
    expect(protegida({ nome: "Água (áreas comuns)", tipo: "DESPESA" })).toBe(true);
    expect(protegida({ nome: "Pagamento da fatura do cartão", tipo: "MOVIMENTACAO" })).toBe(true);
    expect(protegida({ nome: "Limpeza", tipo: "DESPESA" })).toBe(false);
  });
});
