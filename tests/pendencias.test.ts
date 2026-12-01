import { describe, expect, it } from "vitest";
import { faixasDeMeses, montarPendencias } from "../src/domain/pendencias";

describe("relatório de pendências (RN13)", () => {
  it("soma meses, desconta reembolso e crédito da casa", () => {
    const r = montarPendencias(
      [2, 7, 8],
      [
        { unidadeId: 2, competencia: "2025-05", devido: 12000 },
        { unidadeId: 2, competencia: "2025-04", devido: 12000 },
        { unidadeId: 7, competencia: "2026-10", devido: 12000 },
        { unidadeId: 7, competencia: "2026-11", devido: 12000 },
        { unidadeId: 8, competencia: "2026-11", devido: 0 },
      ],
      [{ unidadeId: 2, saldo: 6000 }],
      [{ unidadeId: 7, disponivel: 6 }],
    );
    expect(r).toEqual([
      { unidadeId: 2, meses: [{ competencia: "2025-04", devido: 12000 }, { competencia: "2025-05", devido: 12000 }], emAberto: 24000, aReembolsar: 6000, credito: 0, aAcertar: 18000 },
      { unidadeId: 7, meses: [{ competencia: "2026-10", devido: 12000 }, { competencia: "2026-11", devido: 12000 }], emAberto: 24000, aReembolsar: 0, credito: 6, aAcertar: 23994 },
      { unidadeId: 8, meses: [], emAberto: 0, aReembolsar: 0, credito: 0, aAcertar: 0 },
    ]);
  });

  it("condomínio devendo à casa fica negativo", () => {
    expect(montarPendencias([1], [], [{ unidadeId: 1, saldo: 5000 }], [])[0]!.aAcertar).toBe(-5000);
  });

  it("agrupa meses consecutivos", () => {
    expect(faixasDeMeses(["2025-03", "2025-01", "2025-02", "2025-06", "2025-12", "2026-01"])).toBe("jan/2025 a mar/2025, jun/2025, dez/2025 a jan/2026");
    expect(faixasDeMeses([])).toBe("");
  });
});
