import { describe, expect, it } from "vitest";
import { contribuicoesDevidas, validarReajuste, valorVigente } from "../src/domain/contribuicoes";

const vig = [
  { vigenteDesde: "2025-01", valor: 12000 },
  { vigenteDesde: "2027-01", valor: 15000 },
];

describe("contribuições devidas (RN01)", () => {
  it("valor vigente com reajuste", () => {
    expect(valorVigente("2024-12", vig)).toBeUndefined();
    expect(valorVigente("2025-01", vig)).toBe(12000);
    expect(valorVigente("2026-12", vig)).toBe(12000);
    expect(valorVigente("2027-01", vig)).toBe(15000);
    expect(valorVigente("2027-06", vig)).toBe(15000);
  });

  it("gera de jan/2025 até o mês pedido, com o valor de cada mês", () => {
    const d = contribuicoesDevidas("2027-02", vig);
    expect(d).toHaveLength(26);
    expect(d[0]).toEqual({ competencia: "2025-01", valor: 12000 });
    expect(d.at(-3)).toEqual({ competencia: "2026-12", valor: 12000 });
    expect(d.at(-1)).toEqual({ competencia: "2027-02", valor: 15000 });
    expect(contribuicoesDevidas("2024-06", vig)).toEqual([]);
    expect(contribuicoesDevidas("2026-01", [])).toEqual([]);
  });
});

describe("reajuste", () => {
  it("aceita mês futuro e valor em reais", () => {
    expect(validarReajuste({ vigenteDesde: "2027-01", valor: "150,00" }, "2026-11")).toEqual({ ok: true, valor: { vigenteDesde: "2027-01", valor: 15000 } });
    expect(validarReajuste({ vigenteDesde: "2027-01", valor: "R$ 150" }, "2026-11")).toMatchObject({ ok: true, valor: { valor: 15000 } });
    expect(validarReajuste({ vigenteDesde: "2027-01", valor: "149.5" }, "2026-11")).toMatchObject({ ok: true, valor: { valor: 14950 } });
  });

  it("recusa mês atual ou passado, mês inválido e valor inválido", () => {
    expect(validarReajuste({ vigenteDesde: "2026-11", valor: "150" }, "2026-11")).toMatchObject({ ok: false });
    expect(validarReajuste({ vigenteDesde: "2026-13", valor: "150" }, "2026-11")).toMatchObject({ ok: false });
    expect(validarReajuste({ vigenteDesde: "2027-01", valor: "0" }, "2026-11")).toMatchObject({ ok: false });
    expect(validarReajuste({ vigenteDesde: "2027-01", valor: "1.500,00" }, "2026-11")).toMatchObject({ ok: false });
    expect(validarReajuste({ vigenteDesde: "2027-01", valor: "abc" }, "2026-11")).toMatchObject({ ok: false });
  });
});
