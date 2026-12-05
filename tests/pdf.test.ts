import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { pdfMensal } from "../src/pdf/mensal";
import type { RelatorioMensal } from "../src/dados/relatorio";

const r: RelatorioMensal = {
  competencia: "2026-06",
  contas: [
    { id: 1, nome: "Corrente", inicial: 412000, final: 416281 },
    { id: 2, nome: "Aplicação", inicial: 1000000, final: 1008532 },
    { id: 3, nome: "Cartão", inicial: 0, final: 0 },
    { id: 4, nome: "Reembolsos", inicial: 0, final: 0 },
  ],
  receitas: 110742,
  despesas: 46461,
  resultado: 64281,
  receitasPorCategoria: [{ categoria: "Contribuição mensal", valor: 108000 }],
  despesasPorCategoria: [{ categoria: "Limpeza", valor: 35000 }],
  listaDespesas: Array.from({ length: 60 }, (_, i) => ({ id: i, data: "2026-06-10", descricao: `Limpeza “áreas” comuns − ${i}`, categoria: "Limpeza", valor: i % 3 === 0 ? 9000 : 17500, comprovante: i % 2 === 0, exigeComprovante: true,
    semComprovante: i % 2 === 0 ? null : i % 3 === 0 ? `Caixinha de Natal do coletor de lixo, combinada em assembleia ${"e registrada em ata ".repeat(5)}` : "Histórico anterior a 2027" })),
  fundo: { saldo: 1008532, rendimento: 8532, aplicacoes: 0 },
  contribuicoes: { pagas: 8, total: 9, emAberto: 12000, recebidoAnteriores: 24000, recebidoAdiantado: 0 },
  reembolsos: { novos: [{ descricao: "Sensor do portão", valor: 18000 }], pagosPorPix: 18000, abatidos: 0 },
};

describe("PDF mensal", () => {
  it("gera PDF válido, com várias páginas e caracteres fora do WinAnsi trocados", async () => {
    const bytes = await pdfMensal(r, "2027-01-05");
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    expect(doc.getTitle()).toBe("Prestação de contas · Junho 2026");
  });
});

describe("PDF semestral", () => {
  it("gera PDF com gráfico e tabelas", async () => {
    const { pdfSemestral } = await import("../src/pdf/semestral");
    const meses = ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05", "2025-06"].map((c, i) => ({ ...r, competencia: c, receitas: 100000 + i * 1000 }));
    const bytes = await pdfSemestral(
      {
        semestre: "2025-1",
        meses,
        contas: r.contas,
        receitas: meses.reduce((s, m) => s + m.receitas, 0),
        despesas: meses.reduce((s, m) => s + m.despesas, 0),
        despesasPorCategoria: [{ categoria: "Limpeza", valor: 210000 }],
        maioresGastos: [{ data: "2025-03-10", descricao: "Reforma", categoria: "Obras e melhorias", valor: 450000, semComprovante: "Histórico anterior a 2027" }],
        semComprovante: [
          { data: "2025-03-10", descricao: "Reforma", valor: 450000, motivo: "Histórico anterior a 2027" },
          { data: "2025-12-20", descricao: "Caixinha", valor: 5000, motivo: "Caixinha de Natal do coletor de lixo" },
        ],
        contribuicoes: { pagas: 50, total: 54, emAberto: 48000 },
        reembolsos: 18000,
        chamadasExtras: 0,
        obras: [
          { titulo: "Pintura do muro", situacao: "CONCLUIDA", dataConclusao: "2025-05-20", estimado: 300000, realizado: 285000 },
          { titulo: "Troca do portão", situacao: "EM_ANDAMENTO", dataConclusao: null, estimado: null, realizado: 120000 },
        ],
      },
      "2025-07-03",
    );
    const doc = await PDFDocument.load(bytes);
    expect(doc.getTitle()).toBe("Prestação de contas · 1º semestre (jan–jun) de 2025");
  });
});

describe("Logo nos relatórios", () => {
  it("o PNG embutido é válido e entra como imagem na primeira página", async () => {
    const { logoPng, LOGO_PROPORCAO } = await import("../src/pdf/logo");
    const png = logoPng();
    expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const largura = new DataView(png.buffer).getUint32(16);
    const altura = new DataView(png.buffer).getUint32(20);
    expect(largura / altura).toBeCloseTo(LOGO_PROPORCAO, 5);

    const bytes = await pdfMensal(r, "2027-01-05");
    const doc = await PDFDocument.load(bytes);
    const { PDFName, PDFDict } = await import("pdf-lib");
    const recursos = doc.getPage(0).node.Resources();
    const xobjs = recursos?.lookup(PDFName.of("XObject"), PDFDict);
    expect(xobjs?.keys().length ?? 0).toBeGreaterThan(0);
  });
});
