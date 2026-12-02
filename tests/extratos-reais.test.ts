/**
 * Teste "golden" com os 23 extratos reais do condomínio (jan/2025 a nov/2026),
 * anonimizados: nomes e documentos foram trocados por "MORADOR CASA n" e
 * "PRESTADOR X". Valores, datas e FITIDs são os originais.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diferencaConciliacao, lerOfx, paresDeEstorno } from "../src/domain/ofx";
import { lerPix } from "../src/domain/pix";
import { alocarContribuicoes, competencias, type Credito } from "../src/domain/contribuicoes";

const pasta = join(__dirname, "fixtures", "nubank");
const extratos = readdirSync(pasta)
  .filter((f) => f.endsWith(".ofx"))
  .sort()
  .map((f) => lerOfx(readFileSync(join(pasta, f), "utf-8")));

/** FITID do aporte inicial (saldo transferido da conta anterior), não é contribuição */
const APORTE_INICIAL = "6777c90e-f02f-499d-b0ef-d70fd5cc21a7";

describe("extratos reais (anonimizados)", () => {
  it("tem 23 meses consecutivos, de jan/2025 a nov/2026", () => {
    expect(extratos).toHaveLength(23);
    expect(extratos[0]!.inicio).toBe("2025-01-01");
    expect(extratos.at(-1)!.inicio).toBe("2026-11-01");
  });

  it("o OFX da conta corrente não traz o saldo da aplicação (#57)", () => {
    expect(extratos.every((e) => e.saldoAplicacao === null)).toBe(true);
  });

  it("todo FITID é único", () => {
    const ids = extratos.flatMap((e) => e.transacoes.map((t) => t.fitid));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("concilia com diferença zero em todos os meses (RN12)", () => {
    let saldo = 0; // conta aberta em jan/2025
    for (const e of extratos) {
      expect(diferencaConciliacao(saldo, e), `competência ${e.inicio}`).toBe(0);
      saldo = e.saldoFinal;
    }
    expect(saldo).toBe(180862);
  });

  it("reconhece o par de estorno do Pix de jan/2026", () => {
    const jan26 = extratos.find((e) => e.inicio === "2026-01-01")!;
    expect([...paresDeEstorno(jan26.transacoes)]).toEqual([
      "6964cbfc-c02a-47e6-a663-dcde5c2ad8bd",
      "6964cbfc-c02a-47e6-a663-dcde5c2ad8bd:reversal",
    ]);
  });

  it("reproduz o relatório de pendências emitido em 29/11/2026", () => {
    const creditosPorCasa = new Map<number, Credito[]>();
    for (const e of extratos) {
      for (const t of e.transacoes) {
        if (t.valor <= 0 || t.fitid === APORTE_INICIAL) continue;
        const pix = lerPix(t.memo);
        const casa = pix?.direcao === "recebido" ? /MORADOR CASA (\d)/.exec(pix.nome)?.[1] : undefined;
        if (!casa) continue;
        const lista = creditosPorCasa.get(Number(casa)) ?? [];
        lista.push({ data: t.data, valor: t.valor, origem: t.fitid });
        creditosPorCasa.set(Number(casa), lista);
      }
    }

    const meses = competencias("2025-01", "2026-11");
    const emAberto = Object.fromEntries(
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map((casa) => [
        casa,
        alocarContribuicoes(meses, () => 12000, creditosPorCasa.get(casa) ?? []).emAberto,
      ]),
    );

    expect(emAberto).toEqual({
      1: 0,
      2: 240000,
      3: 24000,
      4: 0,
      5: 0,
      6: 0,
      7: 23994,
      8: 0,
      9: 0,
    });
  });
});
