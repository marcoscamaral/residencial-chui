import { describe, expect, it } from "vitest";
import { formatarBRL, paraCentavos } from "../src/domain/dinheiro";
import { lerPix, resumirMemo } from "../src/domain/pix";
import { alocarContribuicoes, competencias } from "../src/domain/contribuicoes";
import { lerOfx } from "../src/domain/ofx";

describe("dinheiro", () => {
  it("converte e formata sem ponto flutuante", () => {
    expect(paraCentavos("120.00")).toBe(12000);
    expect(paraCentavos("-81.24")).toBe(-8124);
    expect(paraCentavos("360.06")).toBe(36006);
    expect(paraCentavos("1.234,56")).toBe(123456);
    expect(formatarBRL(1405637)).toBe("R$ 14.056,37");
    expect(formatarBRL(-8124)).toBe("-R$ 81,24");
  });

  it("recusa valor inválido", () => {
    expect(() => paraCentavos("abc")).toThrow();
  });
});

describe("pix", () => {
  it("lê pagador e documento mascarado, sem acento e em maiúsculas", () => {
    expect(
      lerPix("Transferência recebida pelo Pix - Fulana de Tal Sá - •••.123.456-•• - BANCO X (0001) Agência: 1 Conta: 2-3"),
    ).toEqual({ direcao: "recebido", nome: "FULANA DE TAL SA", documento: "•••.123.456-••" });
  });

  it("lê Pix enviado sem documento", () => {
    expect(lerPix("Transferência enviada pelo Pix - Fulano (Transferência enviada)")).toEqual({
      direcao: "enviado",
      nome: "FULANO",
    });
  });

  it("ignora o que não é Pix", () => {
    expect(lerPix("Débito automático - SABESP")).toBeUndefined();
  });
});

describe("contribuições (RN03)", () => {
  it("um crédito quita vários meses, do mais antigo para o mais novo", () => {
    const r = alocarContribuicoes(competencias("2026-01", "2026-04"), () => 12000, [
      { data: "2026-04-10", valor: 36000, origem: "pix-1" },
    ]);
    expect(r.meses.map((m) => m.emAberto)).toEqual([0, 0, 0, 12000]);
    expect(r.emAberto).toBe(12000);
    expect(r.credito).toBe(0);
  });

  it("guarda o excedente como crédito da casa", () => {
    const r = alocarContribuicoes(["2026-01"], () => 12000, [{ data: "2026-01-05", valor: 24000, origem: "p" }]);
    expect(r.credito).toBe(12000);
  });

  it("respeita reajuste com vigência", () => {
    const valor = (c: string) => (c >= "2027-01" ? 15000 : 12000);
    const r = alocarContribuicoes(["2026-12", "2027-01"], valor, [{ data: "2027-01-05", valor: 27000, origem: "p" }]);
    expect(r.emAberto).toBe(0);
  });

  it("gera a lista de competências atravessando o ano", () => {
    expect(competencias("2025-11", "2026-02")).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
  });
});

describe("ofx", () => {
  it("aceita SGML sem tags de fechamento", () => {
    const sgml = `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>1-0
<BANKTRANLIST><DTSTART>20260101000000[-3:BRT]<DTEND>20260131000000[-3:BRT]
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260105000000[-3:BRT]<TRNAMT>120.00<FITID>a1<MEMO>Teste
</BANKTRANLIST><LEDGERBAL><BALAMT>120.00<DTASOF>20260131</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    const e = lerOfx(sgml);
    expect(e.transacoes).toHaveLength(1);
    expect(e.transacoes[0]).toMatchObject({ fitid: "a1", data: "2026-01-05", valor: 12000, memo: "Teste" });
    expect(e.saldoFinal).toBe(12000);
  });
});

describe("resumo do MEMO", () => {
  it("encurta Pix e mantém o resto", () => {
    expect(resumirMemo("Transferência recebida pelo Pix - Fulana Sá - •••.123.456-•• - BANCO X (0001) Agência: 1 Conta: 2-3")).toBe(
      "Pix recebido · FULANA SA · •••.123.456-••",
    );
    expect(resumirMemo("Transferência enviada pelo Pix - Fulano (Transferência enviada)")).toBe("Pix enviado · FULANO");
    expect(resumirMemo(" Débito em conta ")).toBe("Débito em conta");
  });
});
