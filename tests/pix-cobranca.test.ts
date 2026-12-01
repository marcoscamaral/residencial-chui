import { describe, expect, it } from "vitest";
import { crc16, pixCopiaECola } from "../src/domain/pix-cobranca";

describe("Pix copia e cola (BR Code)", () => {
  it("CRC16 confere com o exemplo do manual do Banco Central", () => {
    const exemplo =
      "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***6304";
    expect(crc16(exemplo)).toBe("1D3D");
  });

  it("monta o código do condomínio com valor", () => {
    const s = pixCopiaECola({ chave: "residencialchui@gmail.com", nome: "Residencial Chuí", cidade: "São Paulo", valor: 24000, txid: "CASA3" });
    expect(s).toContain("0014br.gov.bcb.pix0125residencialchui@gmail.com");
    expect(s).toContain("5406240.00");
    expect(s).toContain("5916RESIDENCIAL CHUI");
    expect(s).toContain("6009SAO PAULO");
    expect(s).toContain("62090505CASA3");
    expect(s.slice(-4)).toBe(crc16(s.slice(0, -4)));
  });

  it("sem valor: o morador digita no banco", () => {
    expect(pixCopiaECola({ chave: "residencialchui@gmail.com", nome: "Residencial Chui", cidade: "Sao Paulo" })).not.toContain("5406");
  });
});
