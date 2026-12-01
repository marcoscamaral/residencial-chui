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
  listaDespesas: Array.from({ length: 60 }, (_, i) => ({ id: i, data: "2026-06-10", descricao: `Limpeza “áreas” comuns − ${i}`, categoria: "Limpeza", valor: 17500, comprovante: i % 2 === 0 })),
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
