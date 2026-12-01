import { describe, expect, it } from "vitest";
import { lerUnidade, validarMorador } from "../src/domain/cadastro";

describe("cadastro de morador", () => {
  it("limpa nome e e-mail", () => {
    expect(validarMorador({ nome: "  Maria   da  Silva ", email: " Maria@Exemplo.COM " })).toEqual({
      ok: true,
      valor: { nome: "Maria da Silva", email: "maria@exemplo.com" },
    });
  });

  it("exige nome", () => {
    expect(validarMorador({ nome: " ", email: "a@b.com" })).toMatchObject({ ok: false });
    expect(validarMorador({ email: "a@b.com" })).toMatchObject({ ok: false });
  });

  it("recusa e-mail inválido", () => {
    for (const email of ["", "maria", "maria@", "maria@exemplo", "ma ria@exemplo.com"]) {
      expect(validarMorador({ nome: "Maria", email })).toMatchObject({ ok: false, erro: "E-mail inválido." });
    }
  });
});

describe("casa na URL", () => {
  it("aceita só 1 a 9", () => {
    expect(lerUnidade("1")).toBe(1);
    expect(lerUnidade("9")).toBe(9);
    for (const t of ["0", "10", "2.5", "abc", ""]) expect(lerUnidade(t)).toBeUndefined();
  });
});
