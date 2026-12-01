import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lerOfx, type ExtratoOfx } from "../src/domain/ofx";
import { ordenarPorPeriodo, planejarImportacao, validarExtrato } from "../src/domain/importacao";

const ler = (mes: string) => lerOfx(readFileSync(join(__dirname, "fixtures", "nubank", `${mes}.ofx`), "utf-8"));

describe("importação do extrato", () => {
  it("primeira importação: tudo é novo e o rendimento entra inteiro", () => {
    const e = ler("2026-06");
    const p = planejarImportacao(e, new Set(), 0);
    expect(p.competencia).toBe("2026-06");
    expect(p.novas).toHaveLength(e.transacoes.length);
    expect(p.repetidas).toBe(0);
    expect(p.rendimento).toBe(2742);
  });

  it("reimportar o mesmo arquivo não duplica nada", () => {
    const e = ler("2026-06");
    const p = planejarImportacao(e, new Set(e.transacoes.map((t) => t.fitid)), 2742);
    expect(p.novas).toHaveLength(0);
    expect(p.repetidas).toBe(e.transacoes.length);
    expect(p.rendimento).toBe(0);
  });

  it("arquivo do mês baixado de novo, mais completo: entram só as linhas novas e a diferença do rendimento", () => {
    const completo = ler("2026-06");
    const parcial: ExtratoOfx = { ...completo, transacoes: completo.transacoes.slice(0, 5), rendimento: 1000 };
    const jaImportados = new Set(parcial.transacoes.map((t) => t.fitid));
    const p = planejarImportacao(completo, jaImportados, 1000);
    expect(p.novas).toHaveLength(completo.transacoes.length - 5);
    expect(p.rendimento).toBe(1742);
  });

  it("classifica sozinho o par de estorno de jan/2026", () => {
    const p = planejarImportacao(ler("2026-01"), new Set(), 0);
    expect(p.estornos.size).toBe(2);
  });

  it("recusa arquivo de mais de um mês, de outra conta ou com transação fora do período", () => {
    const e = ler("2026-06");
    expect(validarExtrato(e, null)).toBeUndefined();
    expect(validarExtrato(e, e.conta)).toBeUndefined();
    expect(validarExtrato({ ...e, fim: "2026-07-31" }, null)).toMatch(/um arquivo por mês/);
    expect(validarExtrato(e, "outra-conta")).toMatch(/outra conta/);
    expect(validarExtrato({ ...e, inicio: "2026-06-10" }, null)).toMatch(/fora do período/);
  });

  it("ordena vários arquivos por período", () => {
    const arquivos = ["2026-03", "2025-01", "2026-01"].map((m) => ({ nome: m, extrato: ler(m) }));
    expect(ordenarPorPeriodo(arquivos).map((a) => a.nome)).toEqual(["2025-01", "2026-01", "2026-03"]);
  });
});
