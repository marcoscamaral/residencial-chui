import { describe, expect, it } from "vitest";
import { conciliarCartao, validarCompra, type CompraCartao } from "../src/domain/cartao";
import { cancelarCompra, conciliacaoCartao, listarCompras, registrarCompra } from "../src/dados/cartao";
import { relatorioMensal } from "../src/dados/relatorio";
import { criarObra, obterObra } from "../src/dados/obras";
import { mesesDoSistema, previaFechamento } from "../src/dados/fechamento";
import { trocarCategoria, ultimoMesComMovimento } from "../src/dados/lancamentos";
import { recategorizarLote } from "../src/dados/recategorizar";
import { bancoDeTeste } from "./apoio/banco";
import { d1DeTeste, lancar, morador, sindico, type D1DeTeste } from "./apoio/d1";
import { formulario, pedir } from "./apoio/app";

const compra: CompraCartao = {
  dataCompra: "2027-01-20",
  descricao: "Material da obra — parcela 2/6",
  categoria: "Obras e melhorias",
  valorTotal: 3_333,
};

const r2 = { put: async () => null, get: async () => null } as unknown as R2Bucket;
const chave = () => crypto.randomUUID();
const contar = (banco: D1DeTeste, sql: string, ...p: (string | number)[]) => (banco.sqlite.prepare(sql).get(...p) as { n: number }).n;

// ===== Domínio =====

describe("cartão: domínio (#69/#74)", () => {
  it("validação: descrição, data e valor", () => {
    expect(validarCompra(compra)).toEqual({ ok: true, compra });
    expect(validarCompra({ ...compra, descricao: "  Tinta   branca " })).toMatchObject({ ok: true, compra: { descricao: "Tinta branca" } });
    expect(validarCompra({ ...compra, descricao: " x " }).ok).toBe(false);
    expect(validarCompra({ ...compra, descricao: "a".repeat(61) }).ok).toBe(false);
    expect(validarCompra({ ...compra, dataCompra: "2027-13-01" }).ok).toBe(false);
    expect(validarCompra({ ...compra, valorTotal: 0 }).ok).toBe(false);
    expect(validarCompra({ ...compra, valorTotal: 10.5 }).ok).toBe(false);
  });

  it("conciliação do cartão: fatura paga − compras lançadas", () => {
    expect(conciliarCartao({ pagamentos: 10_000, despesas: 10_000 })).toEqual({ pagamentos: 10_000, despesas: 10_000, diferenca: 0, ok: true });
    expect(conciliarCartao({ pagamentos: 10_000, despesas: 6_000 })).toMatchObject({ diferenca: 4_000, ok: false });
  });
});

// ===== Banco =====

describe("cartão: travas no banco (#69/#74)", () => {
  const inserir = (db: ReturnType<typeof bancoDeTeste>, parcelas: number, venc: string) =>
    db
      .prepare(
        `INSERT INTO compra_cartao (chave, data_compra, descricao, categoria_id, valor_total, parcelas, primeiro_vencimento)
         VALUES (?1, '2027-01-05', 'Compra', (SELECT id FROM categoria WHERE nome = 'Limpeza'), 100, ?2, ?3)`,
      )
      .run(chave(), parcelas, venc);

  it("compra nova é um lançamento só (parcelas = 1, vencimento = data)", () => {
    const db = bancoDeTeste();
    expect(() => inserir(db, 3, "2027-01-05")).toThrow(/parcela a parcela/);
    expect(() => inserir(db, 1, "2027-01-31")).toThrow(/parcela a parcela/);
    inserir(db, 1, "2027-01-05");
    const l = db
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem)
         VALUES (3, '2027-01-05', 'DESPESA', (SELECT id FROM categoria WHERE nome = 'Limpeza'), -100, 'Compra', 'MANUAL')`,
      )
      .run().lastInsertRowid;
    expect(() => db.prepare("INSERT INTO parcela_cartao (compra_id, numero, lancamento_id) VALUES (1, 2, ?1)").run(l)).toThrow(/parcela a parcela/);
    db.prepare("INSERT INTO parcela_cartao (compra_id, numero, lancamento_id) VALUES (1, 1, ?1)").run(l);
    expect(() => db.prepare("UPDATE parcela_cartao SET lancamento_id = 99").run()).toThrow(/não muda/);
    expect(() => db.prepare("DELETE FROM parcela_cartao").run()).toThrow(/não pode ser apagada/);
  });

  it("compra só muda para cancelar (uma vez, com motivo)", () => {
    const db = bancoDeTeste();
    inserir(db, 1, "2027-01-05");
    expect(() => db.prepare("UPDATE compra_cartao SET valor_total = 200").run()).toThrow(/não muda/);
    expect(() => db.prepare("UPDATE compra_cartao SET cancelada_em = datetime('now')").run()).toThrow(/não muda/);
    db.prepare("UPDATE compra_cartao SET cancelada_em = datetime('now'), motivo_cancelamento = 'devolvida'").run();
    expect(() => db.prepare("UPDATE compra_cartao SET motivo_cancelamento = 'outro motivo'").run()).toThrow(/não muda/);
    expect(() => db.prepare("DELETE FROM compra_cartao").run()).toThrow(/cancele/);
  });
});

describe("cartão: lançamento parcela a parcela (#74)", () => {
  it("cada lançamento gera uma despesa na conta Cartão, na data e no valor informados; clique duplo não duplica", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    const obra = await criarObra(banco.db, { titulo: "Portão", descricao: "", local: "Portão", prioridade: "ALTA", custoEstimado: null, dataPrevista: null }, u);
    const env = { DB: banco.db, ARQUIVOS: r2 };
    const k = chave();
    const arquivo = { nome: "nota.pdf", type: "application/pdf", bytes: new ArrayBuffer(8) };
    expect(await registrarCompra(env, { ...compra, chave: k, obraId: obra }, u, arquivo)).toEqual({ ok: true });
    expect(await registrarCompra(env, { ...compra, chave: k, obraId: obra }, u, arquivo)).toMatchObject({ ok: false, erro: expect.stringContaining("já foi registrada") });

    expect(banco.sqlite.prepare("SELECT conta_id AS conta, data, tipo, valor_centavos AS valor, descricao_publica AS d FROM lancamento").all()).toEqual([
      { conta: 3, data: "2027-01-20", tipo: "DESPESA", valor: -3_333, d: "Material da obra — parcela 2/6" },
    ]);
    expect(banco.sqlite.prepare("SELECT parcelas, primeiro_vencimento AS v FROM compra_cartao").get()).toEqual({ parcelas: 1, v: "2027-01-20" });
    expect(contar(banco, "SELECT COUNT(*) AS n FROM parcela_cartao WHERE numero = 1")).toBe(1);
    expect(contar(banco, "SELECT COUNT(*) AS n FROM comprovante")).toBe(1);
    expect(contar(banco, "SELECT COUNT(*) AS n FROM obra_despesa WHERE obra_id = ?1", obra)).toBe(1);
    expect(contar(banco, "SELECT COUNT(*) AS n FROM auditoria WHERE entidade = 'compra_cartao'")).toBe(1);
  });

  it("mês fechado não recebe lançamento do cartão", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    banco.sqlite.prepare("INSERT INTO competencia (ano_mes, status) VALUES ('2027-01', 'FECHADA')").run();
    expect(await registrarCompra({ DB: banco.db, ARQUIVOS: r2 }, { ...compra, chave: chave(), obraId: null }, u)).toMatchObject({
      ok: false,
      erro: expect.stringContaining("fechado"),
    });
    expect(contar(banco, "SELECT COUNT(*) AS n FROM compra_cartao")).toBe(0);
  });

  it("conciliação mês a mês confere: fatura paga no mês − compras lançadas no mês; sem duplicar no relatório", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    const env = { DB: banco.db, ARQUIVOS: r2 };
    // Faturas de janeiro e fevereiro (como saem da classificação do extrato): corrente −, cartão +.
    for (const [data, v] of [["2027-01-20", 5_333], ["2027-02-20", 3_333]] as const) {
      lancar(banco.sqlite, { conta: 1, data, tipo: "MOVIMENTACAO", categoria: "Pagamento da fatura do cartão", valor: -v });
      lancar(banco.sqlite, { conta: 3, data, tipo: "MOVIMENTACAO", categoria: "Pagamento da fatura do cartão", valor: v });
    }
    // Janeiro: parcela 1/2 + compra à vista. Fevereiro: parcela 2/2.
    await registrarCompra(env, { ...compra, descricao: "Portão — parcela 1/2", chave: chave(), obraId: null }, u);
    expect(await conciliacaoCartao(banco.db, "2027-01")).toMatchObject({ diferenca: 2_000, ok: false });
    await registrarCompra(env, { ...compra, descricao: "Tinta", categoria: "Material de consumo", valorTotal: 2_000, chave: chave(), obraId: null }, u);
    await registrarCompra(env, { ...compra, dataCompra: "2027-02-20", descricao: "Portão — parcela 2/2", chave: chave(), obraId: null }, u);

    expect(await conciliacaoCartao(banco.db, "2027-01")).toEqual({ pagamentos: 5_333, despesas: 5_333, diferenca: 0, ok: true });
    expect(await conciliacaoCartao(banco.db, "2027-02")).toMatchObject({ diferenca: 0, ok: true });
    expect(await conciliacaoCartao(banco.db, "2027-06")).toBeNull();
    expect((await relatorioMensal(banco.db, "2027-01")).despesas).toBe(5_333);
  });

  it("obra soma cada lançamento na data dele (inclusive data futura)", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    const obra = await criarObra(banco.db, { titulo: "Portão", descricao: "", local: "Portão", prioridade: "ALTA", custoEstimado: null, dataPrevista: null }, u);
    const env = { DB: banco.db, ARQUIVOS: r2 };
    await registrarCompra(env, { ...compra, dataCompra: "2026-11-10", valorTotal: 1_000, chave: chave(), obraId: obra }, u);
    await registrarCompra(env, { ...compra, dataCompra: "2099-01-10", valorTotal: 2_000, chave: chave(), obraId: obra }, u);
    expect((await obterObra(banco.db, obra, { publico: false }))!.realizado).toBe(3_000);
  });

  it("cancelar estorna o lançamento uma vez só (clique duplo); mês fechado estorna na data de hoje", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    const env = { DB: banco.db, ARQUIVOS: r2 };
    await registrarCompra(env, { ...compra, chave: chave(), obraId: null }, u);
    await registrarCompra(env, { ...compra, dataCompra: "2027-02-05", chave: chave(), obraId: null }, u);
    expect(await cancelarCompra(banco.db, 1, "x", u, "2027-03-10")).toMatchObject({ ok: false });
    expect(await cancelarCompra(banco.db, 1, "devolvida à loja", u, "2027-03-10")).toEqual({ ok: true });
    expect(await cancelarCompra(banco.db, 1, "devolvida à loja", u, "2027-03-10")).toMatchObject({ ok: false });
    expect(banco.sqlite.prepare("SELECT data, valor_centavos AS v FROM lancamento WHERE estorno_de_id = 1").all()).toEqual([{ data: "2027-01-20", v: 3_333 }]);

    banco.sqlite.prepare("INSERT INTO competencia (ano_mes, status) VALUES ('2027-02', 'FECHADA')").run();
    expect(await cancelarCompra(banco.db, 2, "cobrança indevida", u, "2027-03-10")).toEqual({ ok: true });
    expect(banco.sqlite.prepare("SELECT data FROM lancamento WHERE estorno_de_id = 2").all()).toEqual([{ data: "2027-03-10" }]);
    expect(contar(banco, "SELECT COUNT(*) AS n FROM auditoria WHERE acao = 'CANCELAR'")).toBe(2);
    expect((await listarCompras(banco.db)).every((k) => k.canceladaEm && k.estornada)).toBe(true);
  });

  it("troca de categoria do lançamento da compra continua recusada (tela e lote)", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    await registrarCompra({ DB: banco.db, ARQUIVOS: r2 }, { ...compra, chave: chave(), obraId: null }, u);
    expect(await trocarCategoria(banco.db, 1, { categoria: "Limpeza", descricao: "" }, u, "2027-01-25")).toMatchObject({
      ok: false,
      erro: expect.stringContaining("cartão"),
    });
    expect(await recategorizarLote(banco.db, [1], "Limpeza", u, "2027-01-25")).toMatchObject({ ok: true, alterados: 0 });
  });

  it("ultimoMesComMovimento: lançamento do cartão não muda o mês de abertura nem grava nada", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    lancar(banco.sqlite, { data: "2026-11-10", categoria: "Limpeza", valor: -100 });
    await registrarCompra({ DB: banco.db, ARQUIVOS: r2 }, { ...compra, dataCompra: "2026-11-15", chave: chave(), obraId: null }, u);
    const antes = contar(banco, "SELECT COUNT(*) AS n FROM lancamento");
    expect(await ultimoMesComMovimento(banco.db, "2026-12-04")).toBe("2026-11");
    expect(contar(banco, "SELECT COUNT(*) AS n FROM lancamento")).toBe(antes);
  });
});

describe("cartão: fechamento, morador e telas (#69/#74)", () => {
  it("fechamento avisa (sem bloquear) quando a fatura paga não bate com as compras", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    lancar(banco.sqlite, { conta: 1, data: "2026-07-20", tipo: "MOVIMENTACAO", categoria: "Pagamento da fatura do cartão", valor: -5_000 });
    lancar(banco.sqlite, { conta: 3, data: "2026-07-20", tipo: "MOVIMENTACAO", categoria: "Pagamento da fatura do cartão", valor: 5_000 });
    let p = await previaFechamento(banco.db, "2026-07", await mesesDoSistema(banco.db));
    expect(p.cartao).toMatchObject({ diferenca: 5_000, ok: false });
    await registrarCompra({ DB: banco.db, ARQUIVOS: r2 }, { ...compra, dataCompra: "2026-07-20", valorTotal: 5_000, categoria: "Limpeza", chave: chave(), obraId: null }, u);
    p = await previaFechamento(banco.db, "2026-07", await mesesDoSistema(banco.db));
    expect(p.cartao).toMatchObject({ ok: true });
  });

  it("morador vê o selo 'cartão' (sem parcela gerada pelo sistema)", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    morador(banco.sqlite, 4, "m@teste.invalid");
    await registrarCompra({ DB: banco.db, ARQUIVOS: r2 }, { ...compra, chave: chave(), obraId: null }, u);
    banco.sqlite.prepare("INSERT INTO competencia (ano_mes, status, publicada_em) VALUES ('2027-01', 'FECHADA', datetime('now'))").run();
    const html = await (await pedir(banco, "m@teste.invalid", "/morador/prestacao/2027-01/comprovantes")).text();
    expect(html).toContain('<span class="selo">cartão</span>');
  });

  it("tela sem parcelas e vencimento; a rota recusa esses campos", async () => {
    const banco = d1DeTeste();
    sindico(banco.sqlite, 2, "s@teste.invalid");
    const html = await (await pedir(banco, "s@teste.invalid", "/sindico/cartao")).text();
    expect(html).toContain("Nova compra no cartão");
    expect(html).not.toContain('name="parcelas"');
    expect(html).not.toContain('name="vencimento"');

    const base = { chave: chave(), descricao: "Tinta", categoria: "Material de consumo", data_compra: "2027-01-05", valor: "150,00", obra: "" };
    const recusa = await pedir(banco, "s@teste.invalid", "/sindico/cartao", formulario({ ...base, parcelas: "2", vencimento: "2027-01-20" }));
    expect(new URL(recusa.headers.get("Location") ?? "", "http://x").searchParams.get("erro")).toContain("não gera parcelas");
    expect(contar(banco, "SELECT COUNT(*) AS n FROM lancamento")).toBe(0);

    const ok = await pedir(banco, "s@teste.invalid", "/sindico/cartao", formulario(base));
    expect(new URL(ok.headers.get("Location") ?? "", "http://x").searchParams.get("ok")).toContain("Lançado no cartão");
    expect(banco.sqlite.prepare("SELECT conta_id AS c, data, valor_centavos AS v FROM lancamento").all()).toEqual([{ c: 3, data: "2027-01-05", v: -15_000 }]);
    expect(await (await pedir(banco, "s@teste.invalid", "/sindico/cartao")).text()).toContain("Tinta");
  });
});
