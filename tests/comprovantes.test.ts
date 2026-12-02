import { describe, expect, it } from "vitest";
import {
  DATA_LIMITE_SEM_COMPROVANTE,
  VALOR_MAX_SEM_COMPROVANTE,
  dispensaComprovante,
  motivoSemComprovante,
  podeJustificar,
  resumirSemComprovante,
  situacaoSemComprovante,
  validarJustificativa,
} from "../src/domain/comprovantes";
import { checklistFechamento } from "../src/domain/fechamento";

const justificativa = "Caixinha de Natal do coletor de lixo";

describe("dispensa de comprovante (#54)", () => {
  it("limites nomeados", () => {
    expect(DATA_LIMITE_SEM_COMPROVANTE).toBe("2027-01-01");
    expect(VALOR_MAX_SEM_COMPROVANTE).toBe(10_000);
  });

  it("histórico: 31/12/2026 dispensa, 01/01/2027 não", () => {
    expect(dispensaComprovante({ data: "2026-12-31", valor: -50_000 })).toBe("HISTORICO");
    expect(dispensaComprovante({ data: "2027-01-01", valor: -50_000 })).toBeNull();
    expect(situacaoSemComprovante({ data: "2027-01-01", valor: -50_000 })).toBe("FALTA");
  });

  it("valor: R$ 100,00 dispensa com justificativa, R$ 100,01 não", () => {
    expect(podeJustificar({ valor: -10_000 })).toBe(true);
    expect(podeJustificar({ valor: -10_001 })).toBe(false);
    expect(dispensaComprovante({ data: "2027-03-10", valor: -10_000, justificativa })).toBe("JUSTIFICADA");
    expect(dispensaComprovante({ data: "2027-03-10", valor: -10_001, justificativa })).toBeNull();
    expect(situacaoSemComprovante({ data: "2027-03-10", valor: -10_001, justificativa })).toBe("FALTA");
  });

  it("justificativa é obrigatória para o valor pequeno", () => {
    expect(dispensaComprovante({ data: "2027-03-10", valor: -2_000 })).toBeNull();
    expect(situacaoSemComprovante({ data: "2027-03-10", valor: -2_000 })).toBe("A_JUSTIFICAR");
    expect(situacaoSemComprovante({ data: "2027-03-10", valor: -2_000, justificativa: "  " })).toBe("A_JUSTIFICAR");
    expect(situacaoSemComprovante({ data: "2027-03-10", valor: -2_000, justificativa })).toBe("JUSTIFICADA");
  });

  it("valida a justificativa: 5 a 200 caracteres, espaços normalizados", () => {
    expect(validarJustificativa("gás").ok).toBe(false);
    expect(validarJustificativa("x".repeat(201)).ok).toBe(false);
    expect(validarJustificativa("  Gás   da churrasqueira ")).toEqual({ ok: true, valor: "Gás da churrasqueira" });
    expect(validarJustificativa("x".repeat(200)).ok).toBe(true);
  });

  it("motivo público: histórico ou o texto do síndico", () => {
    expect(motivoSemComprovante({ data: "2025-05-02", valor: -30_000 })).toBe("Histórico anterior a 2027");
    expect(motivoSemComprovante({ data: "2027-12-20", valor: -5_000, justificativa })).toBe(justificativa);
  });
});

describe("checklist do fechamento com despesas sem comprovante (#54)", () => {
  const base = {
    competencia: "2027-01",
    anteriorFechado: true,
    pendentes: 0,
    extrato: { periodoFim: "2027-01-31", saldoExtrato: 1000, saldoCalculado: 1000 },
  };
  const checar = (lista: Parameters<typeof resumirSemComprovante>[0]) =>
    checklistFechamento({ ...base, semComprovante: resumirSemComprovante(lista) });

  it("histórico e justificadas liberam, com itens informativos", () => {
    const r = checar([
      { data: "2026-12-10", valor: -40_000 },
      { data: "2026-12-11", valor: -1_000 },
      { data: "2027-01-05", valor: -3_000, justificativa },
    ]);
    expect(r.pode).toBe(true);
    expect(r.itens.map((i) => i.texto)).toEqual(
      expect.arrayContaining(["2 despesas sem comprovante (histórico anterior a 2027)", "1 despesa até R$ 100,00 com justificativa"]),
    );
    expect(r.itens.some((i) => /Todas as despesas têm comprovante/.test(i.texto))).toBe(false);
  });

  it("acima de R$ 100,00 a partir de 2027 continua bloqueando (Anexar)", () => {
    const r = checar([{ data: "2027-01-05", valor: -10_001 }]);
    expect(r.pode).toBe(false);
    expect(r.itens.find((i) => !i.ok)).toMatchObject({ texto: "1 despesa sem comprovante", acao: { texto: "Anexar" } });
  });

  it("até R$ 100,00 sem justificativa bloqueia com a ação Justificar", () => {
    const r = checar([{ data: "2027-01-05", valor: -10_000 }]);
    expect(r.pode).toBe(false);
    expect(r.itens.find((i) => !i.ok)).toMatchObject({ acao: { texto: "Justificar" } });
  });

  it("sem nenhuma despesa pendente: todas têm comprovante", () => {
    const r = checar([]);
    expect(r.pode).toBe(true);
    expect(r.itens.some((i) => i.texto === "Todas as despesas têm comprovante")).toBe(true);
  });
});
