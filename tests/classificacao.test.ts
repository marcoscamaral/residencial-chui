import { describe, expect, it } from "vitest";
import { atualizaProvisorio, CATEGORIA_A_CLASSIFICAR, CONTA, planejarClassificacao, validarComprovante, type CategoriaRef } from "../src/domain/classificacao";

const categorias: CategoriaRef[] = [
  { nome: "Contribuição mensal", tipo: "RECEITA" },
  { nome: "Outras receitas", tipo: "RECEITA" },
  { nome: "Limpeza", tipo: "DESPESA" },
  { nome: "Aplicação / resgate do fundo de reserva", tipo: "MOVIMENTACAO" },
  { nome: "Pagamento da fatura do cartão", tipo: "MOVIMENTACAO" },
  { nome: "Saldo transferido da conta anterior", tipo: "MOVIMENTACAO" },
  { nome: "Reembolso a morador", tipo: "MOVIMENTACAO" },
];
const credito = { data: "2026-06-05", valor: 48000 };
const debito = { data: "2026-06-10", valor: -17500 };

describe("classificação de linha do extrato", () => {
  it("contribuição: receita na corrente, com a casa, descrição genérica", () => {
    expect(planejarClassificacao(credito, { tipo: "CONTRIBUICAO", unidadeId: 3 }, categorias)).toEqual({
      ok: true,
      valor: [
        { conta: CONTA.CORRENTE, data: "2026-06-05", tipo: "RECEITA", categoria: "Contribuição mensal", valor: 48000, descricao: "Contribuição mensal", unidadeId: 3 },
      ],
    });
  });

  it("contribuição exige crédito e casa válida", () => {
    expect(planejarClassificacao(debito, { tipo: "CONTRIBUICAO", unidadeId: 3 }, categorias)).toMatchObject({ ok: false });
    expect(planejarClassificacao(credito, { tipo: "CONTRIBUICAO", unidadeId: 10 }, categorias)).toMatchObject({ ok: false });
    expect(planejarClassificacao(credito, { tipo: "CONTRIBUICAO", unidadeId: NaN }, categorias)).toMatchObject({ ok: false });
  });

  it("despesa: usa a categoria como descrição padrão e limpa espaços", () => {
    const r = planejarClassificacao(debito, { tipo: "DESPESA", categoria: "Limpeza", descricao: "  " }, categorias);
    expect(r).toMatchObject({ ok: true, valor: [{ tipo: "DESPESA", categoria: "Limpeza", valor: -17500, descricao: "Limpeza", unidadeId: null }] });
    const r2 = planejarClassificacao(debito, { tipo: "DESPESA", categoria: "Limpeza", descricao: " Limpeza   mensal " }, categorias);
    expect(r2).toMatchObject({ ok: true, valor: [{ descricao: "Limpeza mensal" }] });
  });

  it("sinal precisa bater com o tipo", () => {
    expect(planejarClassificacao(credito, { tipo: "DESPESA", categoria: "Limpeza", descricao: "" }, categorias)).toMatchObject({ ok: false });
    expect(planejarClassificacao(debito, { tipo: "RECEITA", categoria: "Outras receitas", descricao: "" }, categorias)).toMatchObject({ ok: false });
  });

  it("categoria precisa existir e ser do tipo escolhido", () => {
    expect(planejarClassificacao(debito, { tipo: "DESPESA", categoria: "Outras receitas", descricao: "" }, categorias)).toMatchObject({ ok: false });
    expect(planejarClassificacao(debito, { tipo: "DESPESA", categoria: "Inexistente", descricao: "" }, categorias)).toMatchObject({ ok: false });
    expect(planejarClassificacao(credito, { tipo: "RECEITA", categoria: "Contribuição mensal", descricao: "" }, categorias)).toMatchObject({ ok: false });
  });

  it("aplicação no fundo de reserva sai da corrente e entra na aplicação", () => {
    const r = planejarClassificacao(
      { data: "2025-01-27", valor: -1000000 },
      { tipo: "MOVIMENTACAO", categoria: "Aplicação / resgate do fundo de reserva", descricao: "Aplicação no fundo de reserva" },
      categorias,
    );
    expect(r).toMatchObject({
      ok: true,
      valor: [
        { conta: CONTA.CORRENTE, valor: -1000000 },
        { conta: CONTA.APLICACAO, valor: 1000000 },
      ],
    });
  });

  it("pagamento de fatura abate o cartão; saldo transferido não tem contrapartida", () => {
    const fatura = planejarClassificacao(debito, { tipo: "MOVIMENTACAO", categoria: "Pagamento da fatura do cartão", descricao: "" }, categorias);
    expect(fatura).toMatchObject({ ok: true, valor: [{ conta: CONTA.CORRENTE, valor: -17500 }, { conta: CONTA.CARTAO, valor: 17500 }] });
    const aporte = planejarClassificacao(credito, { tipo: "MOVIMENTACAO", categoria: "Saldo transferido da conta anterior", descricao: "" }, categorias);
    expect(aporte.ok && aporte.valor).toHaveLength(1);
  });

  it("reembolso só pela opção própria: sai da corrente e abate a conta Reembolsos a pagar", () => {
    expect(planejarClassificacao(debito, { tipo: "MOVIMENTACAO", categoria: "Reembolso a morador", descricao: "" }, categorias)).toMatchObject({ ok: false });
    expect(planejarClassificacao(debito, { tipo: "REEMBOLSO", unidadeId: 8 }, categorias)).toMatchObject({
      ok: true,
      valor: [
        { conta: CONTA.CORRENTE, valor: -17500, categoria: "Reembolso a morador", descricao: "Reembolso de despesa", unidadeId: 8 },
        { conta: CONTA.REEMBOLSOS, valor: 17500 },
      ],
    });
    expect(planejarClassificacao(credito, { tipo: "REEMBOLSO", unidadeId: 8 }, categorias)).toMatchObject({ ok: false });
  });

  it("a classificar: lançamento provisório na corrente com o valor da linha (nada fica fora do caixa)", () => {
    expect(planejarClassificacao(debito, { tipo: "A_CLASSIFICAR" }, categorias)).toEqual({
      ok: true,
      valor: [{ conta: CONTA.CORRENTE, data: "2026-06-10", tipo: "MOVIMENTACAO", categoria: "A classificar", valor: -17500, descricao: "A classificar", unidadeId: null }],
    });
    expect(planejarClassificacao(debito, { tipo: "MOVIMENTACAO", categoria: "A classificar", descricao: "" }, [...categorias, { nome: "A classificar", tipo: "MOVIMENTACAO" }])).toMatchObject({ ok: false });
  });

  it("toda classificação gera ao menos um lançamento na corrente com o valor exato da linha", () => {
    const opcoes = [
      { tipo: "CONTRIBUICAO", unidadeId: 1 },
      { tipo: "RECEITA", categoria: "Outras receitas", descricao: "" },
      { tipo: "A_CLASSIFICAR" },
    ] as const;
    for (const o of opcoes) {
      const r = planejarClassificacao(credito, o, categorias);
      expect(r.ok && r.valor.filter((l) => l.conta === CONTA.CORRENTE).reduce((s, l) => s + l.valor, 0)).toBe(credito.valor);
    }
  });

  it("comprovante: PDF ou imagem até 10 MB", () => {
    expect(validarComprovante({ type: "application/pdf", size: 1000 })).toBeUndefined();
    expect(validarComprovante({ type: "image/jpeg", size: 1000 })).toBeUndefined();
    expect(validarComprovante({ type: "text/html", size: 1000 })).toMatch(/PDF ou imagem/);
    expect(validarComprovante({ type: "application/pdf", size: 11 * 1024 * 1024 })).toMatch(/10 MB/);
  });
});

describe("primeira classificação sem estorno (#50)", () => {
  const linha = { data: "2026-06-10", valor: -17500 };
  const provisorio = [{ conta: CONTA.CORRENTE, categoria: CATEGORIA_A_CLASSIFICAR }];
  const despesa = { tipo: "DESPESA" as const, categoria: "Limpeza", descricao: "Limpeza" };
  const plano = (c: Parameters<typeof planejarClassificacao>[1], l = linha) => {
    const p = planejarClassificacao(l, c, categorias);
    if (!p.ok) throw new Error(p.erro);
    return p.valor;
  };

  it("provisório vira o definitivo na primeira classificação", () => {
    expect(atualizaProvisorio(provisorio, despesa, plano(despesa), linha, false)).toBe(true);
  });

  it("movimentação: atualiza o provisório (corrente) e a contrapartida entra como lançamento novo", () => {
    const mov = { tipo: "MOVIMENTACAO" as const, categoria: "Aplicação / resgate do fundo de reserva", descricao: "Aplicação" };
    const p = plano(mov);
    expect(p).toHaveLength(2);
    expect(p[0]!.conta).toBe(CONTA.CORRENTE);
    expect(atualizaProvisorio(provisorio, mov, p, linha, false)).toBe(true);
  });

  it("mês fechado: correção por estorno, na data de correção", () => {
    expect(atualizaProvisorio(provisorio, despesa, plano(despesa), linha, true)).toBe(false);
  });

  it("já classificado: reclassificar é estorno + novo", () => {
    expect(atualizaProvisorio([{ conta: CONTA.CORRENTE, categoria: "Limpeza" }], despesa, plano(despesa), linha, false)).toBe(false);
  });

  it("mais de um lançamento ativo na linha: estorno + novo", () => {
    expect(atualizaProvisorio([...provisorio, { conta: CONTA.APLICACAO, categoria: "Aplicação / resgate do fundo de reserva" }], despesa, plano(despesa), linha, false)).toBe(false);
  });

  it("voltar para A classificar não usa o atalho", () => {
    const c = { tipo: "A_CLASSIFICAR" as const };
    expect(atualizaProvisorio(provisorio, c, plano(c), linha, false)).toBe(false);
  });

  it("plano com valor ou data diferente da linha: estorno + novo", () => {
    expect(atualizaProvisorio(provisorio, despesa, plano(despesa, { ...linha, valor: -17000 }), linha, false)).toBe(false);
    expect(atualizaProvisorio(provisorio, despesa, plano(despesa, { ...linha, data: "2026-06-11" }), linha, false)).toBe(false);
    expect(atualizaProvisorio(provisorio, despesa, [], linha, false)).toBe(false);
  });
});
