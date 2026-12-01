import { describe, expect, it } from "vitest";
import { conflitoPagador, lerUnidade, normalizarDocumento, validarMorador, validarPagador } from "../src/domain/cadastro";
import { lerPix } from "../src/domain/pix";

describe("cadastro de morador", () => {
  it("limpa nome e e-mail", () => {
    expect(validarMorador({ nome: "  Maria   da  Silva ", email: " Maria@Exemplo.COM " })).toEqual({
      ok: true,
      valor: { nome: "Maria da Silva", email: "maria@exemplo.com" },
    });
  });

  it("exige nome", () => {
    expect(validarMorador({ nome: " ", email: "a@b.com" })).toMatchObject({ ok: false });
    expect(validarMorador({ email: "a@b.com" })).toMatchObject({ ok: false });
  });

  it("recusa e-mail inválido", () => {
    for (const email of ["", "maria", "maria@", "maria@exemplo", "ma ria@exemplo.com"]) {
      expect(validarMorador({ nome: "Maria", email })).toMatchObject({ ok: false, erro: "E-mail inválido." });
    }
  });
});

describe("casa na URL", () => {
  it("aceita só 1 a 9", () => {
    expect(lerUnidade("1")).toBe(1);
    expect(lerUnidade("9")).toBe(9);
    for (const t of ["0", "10", "2.5", "abc", ""]) expect(lerUnidade(t)).toBeUndefined();
  });
});

describe("cadastro de pagador", () => {
  it("normaliza o nome igual ao importador", () => {
    expect(validarPagador({ nome: "  José  da Conceição ", documento: "" })).toEqual({
      ok: true,
      valor: { nome: "JOSE DA CONCEICAO", documento: null },
    });
  });

  it("aceita o CPF mascarado de vários jeitos e devolve no formato do extrato", () => {
    for (const d of ["•••.123.456-••", "***.123.456-**", "123.456", "123456", " 123.456 "]) {
      expect(normalizarDocumento(d)).toBe("•••.123.456-••");
    }
  });

  it("aceita CNPJ completo", () => {
    expect(normalizarDocumento("12345678000190")).toBe("12.345.678/0001-90");
    expect(normalizarDocumento("12.345.678/0001-90")).toBe("12.345.678/0001-90");
  });

  it("o formato normalizado é o mesmo que o leitor de Pix extrai", () => {
    const pix = lerPix("Transferência recebida pelo Pix - Fulana de Tal Sá - •••.123.456-•• - BANCO X (0001) Agência: 1 Conta: 2-3")!;
    const v = validarPagador({ nome: "Fulana de Tal Sá", documento: "123.456" });
    expect(v).toEqual({ ok: true, valor: { nome: pix.nome, documento: pix.documento } });
  });

  it("recusa documento inválido e nome vazio", () => {
    expect(validarPagador({ nome: "Fulano", documento: "12345" })).toMatchObject({ ok: false });
    expect(validarPagador({ nome: "Fulano", documento: "123.456.789-00" })).toMatchObject({ ok: false });
    expect(validarPagador({ nome: " ", documento: "" })).toMatchObject({ ok: false });
  });
});

describe("conflito de pagador entre casas", () => {
  const existentes = [
    { unidadeId: 1, nome: "FULANO", documento: "•••.111.222-••" },
    { unidadeId: 2, nome: "BELTRANA", documento: null },
  ];

  it("duplicidade na mesma casa ou em outra", () => {
    expect(conflitoPagador(1, { nome: "FULANO", documento: "•••.111.222-••" }, existentes)).toMatch(/nesta casa/);
    expect(conflitoPagador(3, { nome: "FULANO", documento: "•••.111.222-••" }, existentes)).toMatch(/Casa 1/);
  });

  it("mesmo documento em outra casa", () => {
    expect(conflitoPagador(3, { nome: "OUTRO NOME", documento: "•••.111.222-••" }, existentes)).toMatch(/documento/);
  });

  it("mesmo documento com outro nome na mesma casa é permitido (nome mudou no Pix)", () => {
    expect(conflitoPagador(1, { nome: "FULANO DE TAL", documento: "•••.111.222-••" }, existentes)).toBeUndefined();
  });

  it("mesmo nome em outra casa só com documento nos dois", () => {
    expect(conflitoPagador(3, { nome: "BELTRANA", documento: "•••.333.444-••" }, existentes)).toMatch(/Casa 2/);
    expect(conflitoPagador(3, { nome: "FULANO", documento: null }, existentes)).toMatch(/Casa 1/);
    expect(conflitoPagador(3, { nome: "FULANO", documento: "•••.999.888-••" }, existentes)).toBeUndefined();
  });
});
