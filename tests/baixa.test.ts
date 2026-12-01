import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { baixaAutomatica, planejarBaixa, type Fonte, type MesDevido } from "../src/domain/baixa";
import { competencias } from "../src/domain/contribuicoes";
import { lerOfx } from "../src/domain/ofx";
import { lerPix } from "../src/domain/pix";

const mes = (c: string, devido = 12000): MesDevido => ({ competencia: c, devido });
const cred = (id: number, data: string, disponivel: number): Fonte => ({ chave: `L${id}`, data, disponivel });

describe("baixa manual (RN03)", () => {
  it("um crédito quita vários meses", () => {
    const r = planejarBaixa([mes("2026-03"), mes("2026-01"), mes("2026-02"), mes("2026-04")], [cred(1, "2026-04-05", 48000)]);
    expect(r).toEqual({
      ok: true,
      sobra: 0,
      quitacoes: ["2026-01", "2026-02", "2026-03", "2026-04"].map((c) => ({ competencia: c, chave: "L1", valor: 12000 })),
    });
  });

  it("vários créditos quitam o mesmo mês", () => {
    const r = planejarBaixa([mes("2026-05")], [cred(2, "2026-05-20", 6000), cred(1, "2026-05-10", 6000)]);
    expect(r).toMatchObject({ ok: true, quitacoes: [{ chave: "L1", valor: 6000 }, { chave: "L2", valor: 6000 }] });
  });

  it("sobra do crédito fica como crédito da casa (Pix de R$ 360,06)", () => {
    const r = planejarBaixa([mes("2025-01"), mes("2025-02"), mes("2025-03")], [cred(1, "2025-02-13", 36006)]);
    expect(r).toMatchObject({ ok: true, sobra: 6 });
  });

  it("abatimento: Pix de R$ 60,00 + reembolso completa o mês; saldo do reembolso segue", () => {
    const reembolso: Fonte = { chave: "R5", data: "2026-01-10", disponivel: 18000 };
    const r = planejarBaixa([mes("2026-03")], [reembolso, cred(1, "2026-03-05", 6000)]);
    expect(r).toEqual({
      ok: true,
      sobra: 0,
      quitacoes: [
        { competencia: "2026-03", chave: "L1", valor: 6000 },
        { competencia: "2026-03", chave: "R5", valor: 6000 },
      ],
    });
    // reembolso maior que a contribuição: só abatimento, em dois meses
    const r2 = planejarBaixa([mes("2026-04"), mes("2026-05")], [{ ...reembolso, disponivel: 30000 }]);
    expect(r2).toMatchObject({ ok: true, sobra: 0, quitacoes: [{ chave: "R5", valor: 12000 }, { chave: "R5", valor: 12000 }] });
  });

  it("recusa crédito que não cobre, crédito sobrando sem uso e mês já quitado", () => {
    expect(planejarBaixa([mes("2026-01"), mes("2026-02")], [cred(1, "2026-02-01", 12000)])).toMatchObject({ ok: false, erro: expect.stringMatching(/faltam R\$ 120,00/) });
    expect(planejarBaixa([mes("2026-01")], [cred(1, "2026-01-01", 12000), cred(2, "2026-01-02", 12000)])).toMatchObject({ ok: false, erro: expect.stringMatching(/não seria usado/) });
    expect(planejarBaixa([mes("2026-01", 0)], [cred(1, "2026-01-01", 12000)])).toMatchObject({ ok: false });
    expect(planejarBaixa([], [cred(1, "2026-01-01", 12000)])).toMatchObject({ ok: false });
  });
});

describe("baixa automática", () => {
  it("quita os mais antigos quando fecha exato e deixa o resto", () => {
    const meses = ["2026-01", "2026-02", "2026-03", "2026-04"].map((c) => mes(c));
    const r = baixaAutomatica(meses, [cred(1, "2026-02-01", 24000), cred(2, "2026-03-01", 12006), cred(3, "2026-04-01", 12000)]);
    expect(r.propostas).toEqual([
      { chave: "L1", data: "2026-02-01", valor: 24000, meses: ["2026-01", "2026-02"] },
      { chave: "L3", data: "2026-04-01", valor: 12000, meses: ["2026-03"] },
    ]);
    expect(r.naoFecham.map((c) => c.chave)).toEqual(["L2"]);
  });

  it("adiantamento usa os meses futuros oferecidos", () => {
    const r = baixaAutomatica([mes("2026-11"), mes("2026-12"), mes("2027-01", 15000)], [cred(1, "2026-11-05", 24000)]);
    expect(r.propostas[0]!.meses).toEqual(["2026-11", "2026-12"]);
    const r2 = baixaAutomatica([mes("2026-11"), mes("2026-12"), mes("2027-01", 15000)], [cred(1, "2026-11-05", 39000)]);
    expect(r2.propostas[0]!.meses).toEqual(["2026-11", "2026-12", "2027-01"]);
  });
});

/** Carga dos 23 extratos: baixa automática + baixa manual do Pix de R$ 360,06 da Casa 7. */
describe("baixa do histórico (23 extratos)", () => {
  it("reproduz as pendências de 29/11/2026", () => {
    const pasta = join(__dirname, "fixtures", "nubank");
    const APORTE = "6777c90e-f02f-499d-b0ef-d70fd5cc21a7";
    const creditos = new Map<number, Fonte[]>();
    let id = 0;
    for (const f of readdirSync(pasta).filter((x) => x.endsWith(".ofx")).sort()) {
      for (const t of lerOfx(readFileSync(join(pasta, f), "utf-8")).transacoes) {
        const pix = lerPix(t.memo);
        const casa = pix?.direcao === "recebido" && t.fitid !== APORTE ? /MORADOR CASA (\d)/.exec(pix.nome)?.[1] : undefined;
        if (casa) creditos.set(Number(casa), [...(creditos.get(Number(casa)) ?? []), cred(++id, t.data, t.valor)]);
      }
    }
    const emAberto: Record<number, number> = {};
    const sobras: Record<number, number> = {};
    for (let casa = 1; casa <= 9; casa++) {
      const meses = new Map(competencias("2025-01", "2026-11").map((c) => [c, 12000]));
      const auto = baixaAutomatica([...meses].map(([c, d]) => mes(c, d)), creditos.get(casa) ?? []);
      for (const p of auto.propostas) for (const c of p.meses) meses.set(c, 0);
      let sobra = 0;
      // baixa manual do que não fechou: o síndico escolhe os meses em aberto mais antigos que o crédito cobre
      for (const c of auto.naoFecham) {
        const abertos = [...meses].filter(([, d]) => d > 0).map(([m]) => m);
        const n = Math.floor(c.disponivel / 12000);
        const r = planejarBaixa(abertos.slice(0, n).map((m) => mes(m)), [c]);
        if (!r.ok) throw new Error(r.erro);
        for (const q of r.quitacoes) meses.set(q.competencia, 0);
        sobra += r.sobra;
      }
      emAberto[casa] = [...meses.values()].reduce((s, d) => s + d, 0);
      sobras[casa] = sobra;
    }
    // Igual ao relatório de 29/11/2026, exceto a Casa 7: os R$ 0,06 a mais ficam como crédito da casa
    // em vez de abater parte de um mês (pagamento parcial está fora do MVP).
    expect(emAberto).toEqual({ 1: 0, 2: 240000, 3: 24000, 4: 0, 5: 0, 6: 0, 7: 24000, 8: 0, 9: 0 });
    expect(sobras).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 6, 8: 0, 9: 0 });
  });
});
