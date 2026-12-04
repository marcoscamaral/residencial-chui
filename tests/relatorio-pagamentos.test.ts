import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { montarRelatorioPagamentos, NOTA_SALDOS_DE_HOJE, periodoDoRelatorio, relatorioEmCsv, situacaoDoMes } from "../src/domain/relatorioPagamentos";
import { gerarRelatorioPagamentos } from "../src/dados/relatorioPagamentos";
import { pendencias } from "../src/dados/pendencias";
import { d1DeTeste, lancar, morador, sindico } from "./apoio/d1";
import { pedir } from "./apoio/app";
import type { DatabaseSync } from "node:sqlite";

describe("relatório de pagamentos por casa: regras (#56)", () => {
  it("o mês corrente fica de fora; filtros por ano e intervalo", () => {
    expect(periodoDoRelatorio({ hoje: "2026-12-02", inicioSistema: "2025-01", filtro: {} })).toEqual({ de: "2025-01", ate: "2026-11" });
    expect(periodoDoRelatorio({ hoje: "2026-12-02", inicioSistema: "2025-01", filtro: { ano: "2026" } })).toEqual({ de: "2026-01", ate: "2026-11" });
    expect(periodoDoRelatorio({ hoje: "2026-12-02", inicioSistema: "2025-01", filtro: { de: "2024-06", ate: "2027-03" } })).toEqual({ de: "2025-01", ate: "2026-11" });
    expect(periodoDoRelatorio({ hoje: "2026-12-02", inicioSistema: "2025-01", filtro: { de: "2025-03", ate: "2025-05" } })).toEqual({ de: "2025-03", ate: "2025-05" });
    expect(periodoDoRelatorio({ hoje: "2026-12-02", inicioSistema: "2025-01", filtro: { de: "2026-12" } })).toHaveProperty("erro");
    expect(periodoDoRelatorio({ hoje: "2025-01-15", inicioSistema: "2025-01", filtro: {} })).toHaveProperty("erro");
  });

  it("situação de cada mês: pago, em aberto (inclusive parcial), abatido por reembolso, antes do início", () => {
    const m = (devido: number, porReembolso = false) => ({ unidadeId: 1, competencia: "2026-01", valor: 12_000, devido, porReembolso });
    expect(situacaoDoMes(m(0))).toBe("PAGO");
    expect(situacaoDoMes(m(12_000))).toBe("ABERTO");
    expect(situacaoDoMes(m(2_000, true))).toBe("ABERTO");
    expect(situacaoDoMes(m(0, true))).toBe("ABATIDO");
    expect(situacaoDoMes(undefined)).toBe("ANTES");
  });

  it("totais pela regra do #26, rodapé e filtro de pendência", () => {
    const c = (unidadeId: number, competencia: string, devido: number, porReembolso = false) => ({ unidadeId, competencia, valor: 12_000, devido, porReembolso });
    const r = montarRelatorioPagamentos({
      de: "2026-01",
      ate: "2026-02",
      casas: [1, 2, 3],
      contribuicoes: [c(1, "2026-01", 0), c(1, "2026-02", 0), c(2, "2026-01", 0, true), c(2, "2026-02", 12_000), c(3, "2026-02", 0), c(1, "2025-12", 12_000)],
      responsaveis: new Map([[1, ["MORADOR CASA 1"]]]),
      reembolsos: [{ unidadeId: 2, saldo: 5_000 }],
      creditos: [{ unidadeId: 3, disponivel: 1_000 }],
    });
    expect(r.casas.map((x) => [x.unidadeId, x.meses.map((m) => m.situacao), x.mesesPagos, x.mesesEmAberto, x.emAberto, x.aAcertar])).toEqual([
      [1, ["PAGO", "PAGO"], 2, 0, 0, 0],
      [2, ["ABATIDO", "ABERTO"], 1, 1, 12_000, 7_000],
      [3, ["ANTES", "PAGO"], 1, 0, 0, -1_000],
    ]);
    expect(r.rodape).toEqual({ arrecadado: 48_000, emAberto: 12_000, adimplencia: 80, casasEmDia: 2, totalCasas: 3 });
    const so = montarRelatorioPagamentos({ de: "2026-01", ate: "2026-02", casas: [1, 2, 3], contribuicoes: [c(2, "2026-02", 12_000)], responsaveis: new Map(), reembolsos: [], creditos: [], soComPendencia: true });
    expect(so.casas.map((x) => x.unidadeId)).toEqual([2]);
    expect(so.rodape.totalCasas).toBe(3);
  });

  it("CSV com ; e vírgula decimal", () => {
    const r = montarRelatorioPagamentos({
      de: "2026-01",
      ate: "2026-01",
      casas: [1],
      contribuicoes: [{ unidadeId: 1, competencia: "2026-01", valor: 123_456, devido: 123_456, porReembolso: false }],
      responsaveis: new Map([[1, ["A; B"]]]),
      reembolsos: [],
      creditos: [],
    });
    const csv = relatorioEmCsv(r).replace(/^﻿/, "").split("\r\n");
    expect(csv[0]).toBe("Casa;Responsáveis;2026-01;Meses pagos;Meses em aberto;Valor em aberto;Reembolsos a compensar;Crédito sem baixa;Saldo a acertar");
    expect(csv[1]).toBe('Casa 1;"A; B";em aberto;0;1;1234,56;0,00;0,00;1234,56');
  });

  it("CSV: nome que começa com = + - @ não vira fórmula na planilha; nota dos saldos de hoje no rodapé", () => {
    const r = montarRelatorioPagamentos({
      de: "2026-01",
      ate: "2026-01",
      casas: [1, 2],
      contribuicoes: [],
      responsaveis: new Map([
        [1, ["=HYPERLINK(\"x\")"]],
        [2, ["@SOMA(A1)"]],
      ]),
      reembolsos: [],
      creditos: [],
    });
    const csv = relatorioEmCsv(r).replace(/^\uFEFF/, "").split("\r\n");
    expect(csv[1]!.split(";")[1]).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csv[2]!.split(";")[1]).toBe("'@SOMA(A1)");
    expect(csv).toContain(NOTA_SALDOS_DE_HOJE);
  });
});

/** Contribuições de nov/2026 e dez/2026 (corrente): Casa 1 paga por Pix, Casa 2 em aberto, Casa 3 abatida por reembolso. */
function cenario(sqlite: DatabaseSync) {
  const meses = ["2026-10", "2026-11", "2026-12"];
  for (const m of meses) for (let u = 1; u <= 9; u++) sqlite.prepare("INSERT INTO contribuicao (unidade_id, competencia, valor_centavos) VALUES (?1, ?2, 12000)").run(u, m);
  const pix = lancar(sqlite, { data: "2026-11-05", tipo: "RECEITA", categoria: "Contribuição mensal", valor: 24_000 });
  const despesa = lancar(sqlite, { conta: 4, data: "2026-10-03", categoria: "Manutenção e reparos", valor: -30_000 });
  const reemb = Number(sqlite.prepare("INSERT INTO reembolso (unidade_id, lancamento_despesa_id, valor_centavos) VALUES (3, ?1, 30000)").run(despesa).lastInsertRowid);
  const quitar = (u: number, m: string, campo: "lancamento_id" | "reembolso_id", id: number) => {
    sqlite.prepare(`INSERT INTO quitacao (unidade_id, competencia, ${campo}, valor_centavos) VALUES (?1, ?2, ?3, 12000)`).run(u, m, id);
    sqlite.prepare("UPDATE contribuicao SET status = 'QUITADA' WHERE unidade_id = ?1 AND competencia = ?2").run(u, m);
  };
  quitar(1, "2026-10", "lancamento_id", pix);
  quitar(1, "2026-11", "lancamento_id", pix);
  quitar(3, "2026-10", "reembolso_id", reemb);
  quitar(3, "2026-11", "reembolso_id", reemb);
  sqlite.prepare("INSERT INTO pagador (unidade_id, nome_no_extrato) VALUES (1, 'MORADOR CASA 1')").run();
}

describe("relatório de pagamentos no banco (#56)", () => {
  it("bate com o relatório de pendências (#26) até o mês anterior; o mês corrente fica de fora; grava auditoria", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite, 2, "s@teste.invalid", "Síndica");
    cenario(sqlite);
    const r = await gerarRelatorioPagamentos(db, { hoje: "2026-12-02", filtro: {}, soComPendencia: false, usuarioId: u, formato: "TELA" });
    if ("erro" in r) throw new Error(r.erro);
    expect(r.meses).toEqual(["2026-10", "2026-11"]);
    const p26 = await pendencias(db, "2026-11");
    for (const c of r.casas) {
      const x = p26.find((p) => p.unidadeId === c.unidadeId)!;
      expect([c.emAberto, c.aReembolsar, c.credito, c.aAcertar]).toEqual([x.emAberto, x.aReembolsar, x.credito, x.aAcertar]);
    }
    const por = new Map(r.casas.map((c) => [c.unidadeId, c]));
    expect(por.get(1)!.meses.map((m) => m.situacao)).toEqual(["PAGO", "PAGO"]);
    expect(por.get(1)!.responsaveis).toEqual(["MORADOR CASA 1"]);
    expect(por.get(2)!.meses.map((m) => m.situacao)).toEqual(["ABERTO", "ABERTO"]);
    expect(por.get(2)!.responsaveis).toEqual(["Síndica"]); // sem pagador: moradores ativos
    expect(por.get(3)!.meses.map((m) => m.situacao)).toEqual(["ABATIDO", "ABATIDO"]);
    expect(r.rodape).toMatchObject({ arrecadado: 48_000, emAberto: 168_000, casasEmDia: 2, totalCasas: 9 });
    expect(sqlite.prepare("SELECT usuario_id AS u, depois FROM auditoria WHERE acao = 'GERAR_RELATORIO_PAGAMENTOS'").get()).toMatchObject({ u });
  });
});

describe("acesso ao relatório de pagamentos (#56)", () => {
  it("só o síndico: tela, PDF e CSV; o morador recebe 403", async () => {
    const banco = d1DeTeste();
    sindico(banco.sqlite, 2, "s@teste.invalid");
    morador(banco.sqlite, 4, "m@teste.invalid");
    cenario(banco.sqlite);
    for (const caminho of ["/sindico/relatorios/pagamentos", "/sindico/relatorios/pagamentos.pdf", "/sindico/relatorios/pagamentos.csv?pendentes=1"]) {
      expect((await pedir(banco, "m@teste.invalid", caminho)).status).toBe(403);
      expect((await pedir(banco, "s@teste.invalid", caminho)).status).toBe(200);
    }
    const pdf = await pedir(banco, "s@teste.invalid", "/sindico/relatorios/pagamentos.pdf");
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(new TextDecoder().decode((await pdf.arrayBuffer()).slice(0, 5))).toBe("%PDF-");
    const csv = await (await pedir(banco, "s@teste.invalid", "/sindico/relatorios/pagamentos.csv?pendentes=1")).text();
    expect(csv).toContain("Casa 2;"); // em aberto: sempre na lista de pendência
  });

  it("nenhuma rota do morador usa o relatório", () => {
    const fonte = readFileSync(join(__dirname, "..", "src", "rotas", "morador.tsx"), "utf8");
    expect(fonte).not.toMatch(/relatorioPagamentos|gerarRelatorioPagamentos|pdfPagamentos/);
  });
});
