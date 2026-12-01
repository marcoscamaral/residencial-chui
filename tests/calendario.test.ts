import { describe, expect, it } from "vitest";
import { competenciaAtual, formatarData, hojeEmBrasilia, nomeDaCompetencia } from "../src/domain/calendario";

describe("calendário (horário de Brasília)", () => {
  it("vira o mês pelo horário de Brasília, não pelo UTC", () => {
    // 01/12 às 01:00 UTC ainda é 30/11 às 22:00 em Brasília
    expect(hojeEmBrasilia(new Date("2026-12-01T01:00:00Z"))).toBe("2026-11-30");
    expect(competenciaAtual(new Date("2026-12-01T01:00:00Z"))).toBe("2026-11");
    expect(competenciaAtual(new Date("2026-12-01T03:00:00Z"))).toBe("2026-12");
  });

  it("nomeia a competência", () => {
    expect(nomeDaCompetencia("2026-11")).toBe("Novembro 2026");
    expect(nomeDaCompetencia("2025-03")).toBe("Março 2025");
    expect(() => nomeDaCompetencia("2026-13")).toThrow();
  });

  it("formata datas", () => {
    expect(formatarData("2026-11-28")).toBe("28/11/2026");
    expect(formatarData("2026-11-28", true)).toBe("28/11");
  });
});
