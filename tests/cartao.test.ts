import { describe, expect, it } from "vitest";
import {
  conciliarCartao,
  mesmoDiaNoMes,
  parcelasACancelar,
  planejarParcelas,
  resumoParcelas,
  validarCompra,
  valoresDasParcelas,
  type CompraCartao,
} from "../src/domain/cartao";
import { competenciaAtual, hojeEmBrasilia } from "../src/domain/calendario";
import { mesVizinho } from "../src/domain/lancamentos";
import { cancelarCompra, conciliacaoCartao, listarCompras, registrarCompra } from "../src/dados/cartao";
import { relatorioMensal } from "../src/dados/relatorio";
import { criarObra, obterObra } from "../src/dados/obras";
import { bancoDeTeste } from "./apoio/banco";
import { d1DeTeste, lancar, morador, sindico, type D1DeTeste } from "./apoio/d1";
import { mesesDoSistema, previaFechamento } from "../src/dados/fechamento";
import { ultimoMesComMovimento } from "../src/dados/lancamentos";
import { formulario, pedir } from "./apoio/app";

const compra: CompraCartao = {
  dataCompra: "2027-01-05",
  descricao: "Material da obra do portão",
  categoria: "Obras e melhorias",
  valorTotal: 10_000,
  parcelas: 3,
  primeiroVencimento: "2027-01-31",
};

// ===== Domínio =====

describe("cartão: parcelamento (#69)", () => {
  it("centavos inteiros: a diferença do arredondamento vai na última parcela", () => {
    expect(valoresDasParcelas(10_000, 3)).toEqual([3_333, 3_333, 3_334]);
    expect(valoresDasParcelas(10_001, 4)).toEqual([2_500, 2_500, 2_500, 2_501]);
    expect(valoresDasParcelas(500, 1)).toEqual([500]);
    for (const [t, n] of [[99_999, 7], [1_234, 12], [24, 24]] as const) {
      expect(valoresDasParcelas(t, n).reduce((s, v) => s + v, 0)).toBe(t);
    }
  });

  it("vencimento no mesmo dia dos meses seguintes, limitado ao fim do mês", () => {
    expect(mesmoDiaNoMes("2027-01-31", "2027-02")).toBe("2027-02-28");
    expect(mesmoDiaNoMes("2027-01-31", "2028-02")).toBe("2028-02-29");
    const { parcelas, avisos } = planejarParcelas(compra, () => false);
    expect(avisos).toEqual([]);
    expect(parcelas).toEqual([
      { numero: 1, data: "2027-01-31", valor: 3_333, descricao: "Material da obra do portão — parcela 1/3" },
      { numero: 2, data: "2027-02-28", valor: 3_333, descricao: "Material da obra do portão — parcela 2/3" },
      { numero: 3, data: "2027-03-31", valor: 3_334, descricao: "Material da obra do portão — parcela 3/3" },
    ]);
  });

  it("à vista: descrição sem 'parcela'", () => {
    expect(planejarParcelas({ ...compra, parcelas: 1 }, () => false).parcelas[0]!.descricao).toBe("Material da obra do portão");
  });

  it("parcela de mês fechado vai para o próximo mês aberto, com aviso", () => {
    const fechados = new Set(["2027-01", "2027-02"]);
    const { parcelas, avisos } = planejarParcelas(compra, (m) => fechados.has(m));
    expect(parcelas.map((p) => p.data)).toEqual(["2027-03-31", "2027-03-31", "2027-03-31"]);
    expect(avisos).toHaveLength(2);
    expect(avisos[0]).toContain("2027-01 está fechado");
  });

  it("validação", () => {
    expect(validarCompra(compra).ok).toBe(true);
    expect(validarCompra({ ...compra, valorTotal: 2, parcelas: 3 }).ok).toBe(false);
    expect(validarCompra({ ...compra, parcelas: 25 }).ok).toBe(false);
    expect(validarCompra({ ...compra, parcelas: 0 }).ok).toBe(false);
    expect(validarCompra({ ...compra, primeiroVencimento: "2027-01-04" }).ok).toBe(false);
    expect(validarCompra({ ...compra, descricao: " x " }).ok).toBe(false);
    expect(validarCompra({ ...compra, descricao: "a".repeat(61) }).ok).toBe(false);
    expect(validarCompra({ ...compra, dataCompra: "2027-13-01" }).ok).toBe(false);
  });

  it("conciliação do cartão: fatura paga − compras lançadas", () => {
    expect(conciliarCartao({ pagamentos: 10_000, despesas: 10_000 })).toEqual({ pagamentos: 10_000, despesas: 10_000, diferenca: 0, ok: true });
    expect(conciliarCartao({ pagamentos: 10_000, despesas: 6_000 })).toMatchObject({ diferenca: 4_000, ok: false });
  });

  it("cancelamento estorna só as parcelas a vencer; resumo de pagas e a vencer", () => {
    const ps = [
      { numero: 1, lancamentoId: 11, data: "2027-01-31", estornada: false },
      { numero: 2, lancamentoId: 12, data: "2027-02-28", estornada: false },
      { numero: 3, lancamentoId: 13, data: "2027-03-31", estornada: true },
    ];
    expect(parcelasACancelar(ps, "2027-02-10")).toEqual({ ok: true, estornar: [12] });
    expect(parcelasACancelar(ps, "2027-03-01").ok).toBe(false);
    expect(resumoParcelas(ps, "2027-02-10")).toEqual({ total: 3, pagas: 1, aVencer: 1, canceladas: 1 });
  });
});

// ===== Banco =====

const r2 = { put: async () => null, get: async () => null } as unknown as R2Bucket;
const chave = () => crypto.randomUUID();

function contar(banco: D1DeTeste, sql: string, ...p: (string | number)[]) {
  return (banco.sqlite.prepare(sql).get(...p) as { n: number }).n;
}

describe("cartão: travas no banco (#69)", () => {
  it("compra só muda para cancelar (uma vez, com motivo); parcela não muda nem some", () => {
    const db = bancoDeTeste();
    db.prepare(
      `INSERT INTO compra_cartao (chave, data_compra, descricao, categoria_id, valor_total, parcelas, primeiro_vencimento)
       VALUES ('k', '2027-01-05', 'Compra', (SELECT id FROM categoria WHERE nome = 'Limpeza'), 100, 1, '2027-01-31')`,
    ).run();
    expect(() => db.prepare("UPDATE compra_cartao SET valor_total = 200").run()).toThrow(/não muda/);
    expect(() => db.prepare("UPDATE compra_cartao SET cancelada_em = datetime('now')").run()).toThrow(/não muda/); // sem motivo
    db.prepare("UPDATE compra_cartao SET cancelada_em = datetime('now'), motivo_cancelamento = 'devolvida'").run();
    expect(() => db.prepare("UPDATE compra_cartao SET motivo_cancelamento = 'outro motivo'").run()).toThrow(/não muda/);
    expect(() => db.prepare("DELETE FROM compra_cartao").run()).toThrow(/cancele/);
    const l = db
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem)
         VALUES (3, '2027-01-31', 'DESPESA', (SELECT id FROM categoria WHERE nome = 'Limpeza'), -100, 'Compra', 'MANUAL')`,
      )
      .run().lastInsertRowid;
    db.prepare("INSERT INTO parcela_cartao (compra_id, numero, lancamento_id) VALUES (1, 1, ?1)").run(l);
    expect(() => db.prepare("UPDATE parcela_cartao SET numero = 2").run()).toThrow(/não muda/);
    expect(() => db.prepare("DELETE FROM parcela_cartao").run()).toThrow(/não pode ser apagada/);
  });

  it("parcela em mês fechado é recusada pela trava (o sistema leva para o próximo mês aberto)", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    banco.sqlite.prepare("INSERT INTO competencia (ano_mes, status) VALUES ('2027-01', 'FECHADA')").run();
    expect(() =>
      banco.sqlite
        .prepare(
          `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem)
           VALUES (3, '2027-01-31', 'DESPESA', (SELECT id FROM categoria WHERE nome = 'Limpeza'), -100, 'x', 'MANUAL')`,
        )
        .run(),
    ).toThrow(/Competência fechada/);
    const r = await registrarCompra({ DB: banco.db, ARQUIVOS: r2 }, { ...compra, chave: chave(), obraId: null }, u);
    expect(r).toMatchObject({ ok: true, avisos: [expect.stringContaining("2027-01 está fechado")] });
    const datas = banco.sqlite.prepare("SELECT data FROM lancamento WHERE conta_id = 3 ORDER BY id").all();
    expect(datas).toEqual([{ data: "2027-02-28" }, { data: "2027-02-28" }, { data: "2027-03-31" }]);
  });
});

describe("cartão: compras (#69)", () => {
  it("lança uma despesa por parcela na conta Cartão, com comprovante e obra em cada uma; clique duplo não duplica", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    const obra = await criarObra(banco.db, { titulo: "Portão", descricao: "", local: "Portão", prioridade: "ALTA", custoEstimado: null, dataPrevista: null }, u);
    const k = chave();
    const arquivo = { nome: "nota.pdf", type: "application/pdf", bytes: new ArrayBuffer(8) };
    const env = { DB: banco.db, ARQUIVOS: r2 };
    expect(await registrarCompra(env, { ...compra, chave: k, obraId: obra }, u, arquivo)).toEqual({ ok: true, avisos: [] });
    expect(await registrarCompra(env, { ...compra, chave: k, obraId: obra }, u, arquivo)).toMatchObject({ ok: false, erro: expect.stringContaining("já foi registrada") });

    const ls = banco.sqlite
      .prepare("SELECT conta_id AS conta, data, tipo, valor_centavos AS valor, descricao_publica AS d FROM lancamento ORDER BY id")
      .all();
    expect(ls).toEqual([
      { conta: 3, data: "2027-01-31", tipo: "DESPESA", valor: -3_333, d: "Material da obra do portão — parcela 1/3" },
      { conta: 3, data: "2027-02-28", tipo: "DESPESA", valor: -3_333, d: "Material da obra do portão — parcela 2/3" },
      { conta: 3, data: "2027-03-31", tipo: "DESPESA", valor: -3_334, d: "Material da obra do portão — parcela 3/3" },
    ]);
    expect(contar(banco, "SELECT COUNT(*) AS n FROM parcela_cartao")).toBe(3);
    expect(contar(banco, "SELECT COUNT(*) AS n FROM comprovante")).toBe(3);
    expect(contar(banco, "SELECT COUNT(*) AS n FROM obra_despesa WHERE obra_id = ?1", obra)).toBe(3);
    expect(contar(banco, "SELECT COUNT(*) AS n FROM auditoria WHERE entidade = 'compra_cartao'")).toBe(1);
  });

  it("pagamento da fatura não conta duas vezes no relatório; conciliação do cartão confere", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    // Pagamento da fatura (como sai da classificação do extrato): corrente −, cartão +, movimentação.
    lancar(banco.sqlite, { conta: 1, data: "2027-01-31", tipo: "MOVIMENTACAO", categoria: "Pagamento da fatura do cartão", valor: -3_333 });
    lancar(banco.sqlite, { conta: 3, data: "2027-01-31", tipo: "MOVIMENTACAO", categoria: "Pagamento da fatura do cartão", valor: 3_333 });
    expect(await conciliacaoCartao(banco.db, "2027-01")).toMatchObject({ diferenca: 3_333, ok: false });
    await registrarCompra({ DB: banco.db, ARQUIVOS: r2 }, { ...compra, chave: chave(), obraId: null }, u);

    const rel = await relatorioMensal(banco.db, "2027-01");
    expect(rel.despesas).toBe(3_333);
    expect(rel.despesasPorCategoria).toEqual([{ categoria: "Obras e melhorias", valor: 3_333 }]);
    expect(await conciliacaoCartao(banco.db, "2027-01")).toEqual({ pagamentos: 3_333, despesas: 3_333, diferenca: 0, ok: true });
    expect(await conciliacaoCartao(banco.db, "2027-06")).toBeNull();
  });

  it("obra: o realizado soma só as parcelas vencidas; a tela mostra pagas e a vencer", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    const obra = await criarObra(banco.db, { titulo: "Portão", descricao: "", local: "Portão", prioridade: "ALTA", custoEstimado: null, dataPrevista: null }, u);
    const anterior = mesVizinho(competenciaAtual(), -1);
    await registrarCompra(
      { DB: banco.db, ARQUIVOS: r2 },
      { ...compra, dataCompra: `${anterior}-01`, primeiroVencimento: `${anterior}-01`, valorTotal: 30_000, parcelas: 3, chave: chave(), obraId: obra },
      u,
    );
    const o = await obterObra(banco.db, obra, { publico: false });
    // Vencimentos: dia 1 do mês passado e do mês atual (vencidas) e do mês que vem (a vencer).
    expect(o!.realizado).toBe(20_000);
    const [k] = await listarCompras(banco.db, hojeEmBrasilia(), { obraId: obra });
    expect(k!.resumo).toMatchObject({ total: 3, pagas: 2, aVencer: 1 });
  });

  it("cancelar estorna as parcelas a vencer; não cancela duas vezes", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    await registrarCompra({ DB: banco.db, ARQUIVOS: r2 }, { ...compra, chave: chave(), obraId: null }, u);
    expect(await cancelarCompra(banco.db, 1, "x", u, "2027-02-10")).toMatchObject({ ok: false });
    expect(await cancelarCompra(banco.db, 1, "devolvida à loja", u, "2027-02-10")).toEqual({ ok: true, estornadas: 2 });
    expect(await cancelarCompra(banco.db, 1, "devolvida à loja", u, "2027-02-10")).toMatchObject({ ok: false });
    const saldo = banco.sqlite.prepare("SELECT SUM(valor_centavos) AS s FROM lancamento WHERE conta_id = 3").get() as { s: number };
    expect(saldo.s).toBe(-3_333); // só a parcela 1 (vencida) continua
    const estornos = banco.sqlite.prepare("SELECT data FROM lancamento WHERE estorno_de_id IS NOT NULL ORDER BY id").all();
    expect(estornos).toEqual([{ data: "2027-02-28" }, { data: "2027-03-31" }]);
  });
});

describe("cartão: telas (#69)", () => {
  it("tela do cartão e lançamento pela rota", async () => {
    const banco = d1DeTeste();
    sindico(banco.sqlite, 2, "s@teste.invalid");
    const html = await (await pedir(banco, "s@teste.invalid", "/sindico/cartao")).text();
    expect(html).toContain("Nova compra no cartão");
    const r = await pedir(
      banco,
      "s@teste.invalid",
      "/sindico/cartao",
      formulario({
        chave: chave(),
        descricao: "Tinta",
        categoria: "Material de consumo",
        data_compra: "2027-01-05",
        valor: "150,00",
        parcelas: "2",
        vencimento: "2027-01-20",
        obra: "",
      }),
    );
    expect(r.status).toBe(303);
    expect(new URL(r.headers.get("Location") ?? "", "http://x").searchParams.get("ok")).toContain("Compra lançada");
    expect(contar(banco, "SELECT COUNT(*) AS n FROM lancamento WHERE conta_id = 3")).toBe(2);
    const depois = await (await pedir(banco, "s@teste.invalid", "/sindico/cartao")).text();
    expect(depois).toContain("Tinta");
  });
});

describe("cartão: fechamento e morador (#69)", () => {
  it("fechamento avisa (sem bloquear) quando a fatura paga não bate com as compras", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    lancar(banco.sqlite, { conta: 1, data: "2026-07-20", tipo: "MOVIMENTACAO", categoria: "Pagamento da fatura do cartão", valor: -5_000 });
    lancar(banco.sqlite, { conta: 3, data: "2026-07-20", tipo: "MOVIMENTACAO", categoria: "Pagamento da fatura do cartão", valor: 5_000 });
    let p = await previaFechamento(banco.db, "2026-07", await mesesDoSistema(banco.db));
    expect(p.cartao).toMatchObject({ diferenca: 5_000, ok: false });
    await registrarCompra(
      { DB: banco.db, ARQUIVOS: r2 },
      { ...compra, dataCompra: "2026-07-01", primeiroVencimento: "2026-07-20", valorTotal: 5_000, parcelas: 1, categoria: "Limpeza", chave: chave(), obraId: null },
      u,
    );
    p = await previaFechamento(banco.db, "2026-07", await mesesDoSistema(banco.db));
    expect(p.cartao).toMatchObject({ ok: true });
  });

  it("morador vê o selo 'cartão · parcela n/N' nas despesas do mês publicado", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    morador(banco.sqlite, 4, "m@teste.invalid");
    await registrarCompra({ DB: banco.db, ARQUIVOS: r2 }, { ...compra, chave: chave(), obraId: null }, u);
    banco.sqlite.prepare("INSERT INTO competencia (ano_mes, status, publicada_em) VALUES ('2027-01', 'FECHADA', datetime('now'))").run();
    const html = await (await pedir(banco, "m@teste.invalid", "/morador/prestacao/2027-01/comprovantes")).text();
    expect(html).toContain("cartão · parcela 1/3");
  });
});

describe("cartão: parcela não se reclassifica avulsa (#69)", () => {
  it("trocar a categoria de uma parcela é recusado (e o lote ignora)", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    await registrarCompra({ DB: banco.db, ARQUIVOS: r2 }, { ...compra, chave: chave(), obraId: null }, u);
    const { trocarCategoria } = await import("../src/dados/lancamentos");
    const { recategorizarLote } = await import("../src/dados/recategorizar");
    expect(await trocarCategoria(banco.db, 1, { categoria: "Limpeza", descricao: "" }, u, "2027-01-10")).toMatchObject({ ok: false, erro: expect.stringContaining("cartão") });
    expect(await recategorizarLote(banco.db, [1, 2], "Limpeza", u, "2027-01-10")).toMatchObject({ ok: true, alterados: 0 });
  });

  it("parcela a vencer não faz a tela de lançamentos abrir num mês futuro", async () => {
    const { db, sqlite } = d1DeTeste();
    lancar(sqlite, { data: "2026-11-10", categoria: "Outras despesas", valor: -1_000 });
    lancar(sqlite, { data: "2027-03-10", categoria: "Outras despesas", valor: -1_000 });
    expect(await ultimoMesComMovimento(db, "2026-12-04")).toBe("2026-11");
  });
});
