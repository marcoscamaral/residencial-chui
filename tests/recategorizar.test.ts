import { describe, expect, it } from "vitest";
import { planejarTrocaDeCategoria, type LancamentoBase } from "../src/domain/lancamentos";
import { conciliacoes, statementsTrocarCategoria, trocarCategoria } from "../src/dados/lancamentos";
import { recategorizarLote } from "../src/dados/recategorizar";
import { fecharMes } from "../src/dados/fechamento";
import { reabrirMes } from "../src/dados/reabertura";
import { d1DeTeste, lancar, sindico, type D1DeTeste } from "./apoio/d1";
import { formulario, pedir } from "./apoio/app";

const HOJE = "2026-12-04";

// ===== Domínio: troca de tipo (#68) =====

describe("troca de tipo de lançamento manual (#68)", () => {
  const mov: LancamentoBase = {
    id: 1, conta: 1, data: "2026-06-10", tipo: "MOVIMENTACAO", categoriaId: 30, valor: -5_000, descricao: "Material",
    origem: "MANUAL", linhaExtratoId: null, unidadeId: null, estornoDeId: null, estornado: false,
  };
  const cats = [
    { nome: "Material de consumo", tipo: "DESPESA" as const },
    { nome: "Outras receitas", tipo: "RECEITA" as const },
    { nome: "Estorno do banco", tipo: "MOVIMENTACAO" as const },
    { nome: "Pagamento da fatura do cartão", tipo: "MOVIMENTACAO" as const },
    { nome: "Reembolso a morador", tipo: "MOVIMENTACAO" as const },
    { nome: "Contribuição mensal", tipo: "RECEITA" as const },
  ];

  it("movimentação de saída lançada por engano vira despesa", () => {
    expect(planejarTrocaDeCategoria(mov, { categoria: "Material de consumo", descricao: "" }, cats, "Estorno do banco")).toEqual({
      ok: true,
      descricao: "Material de consumo",
      tipo: "DESPESA",
    });
  });

  it("o sinal precisa combinar com o tipo novo", () => {
    expect(planejarTrocaDeCategoria(mov, { categoria: "Outras receitas", descricao: "" }, cats, "Estorno do banco")).toMatchObject({ ok: false });
    expect(
      planejarTrocaDeCategoria({ ...mov, valor: 5_000 }, { categoria: "Material de consumo", descricao: "" }, cats, "Estorno do banco"),
    ).toMatchObject({ ok: false });
    expect(planejarTrocaDeCategoria({ ...mov, valor: 5_000 }, { categoria: "Outras receitas", descricao: "" }, cats, "Estorno do banco")).toMatchObject({
      ok: true,
      tipo: "RECEITA",
    });
  });

  it("categoria com fluxo próprio não entra nem sai por reclassificação", () => {
    for (const nome of ["Pagamento da fatura do cartão", "Reembolso a morador", "Contribuição mensal"]) {
      expect(planejarTrocaDeCategoria({ ...mov, valor: 5_000 }, { categoria: nome, descricao: "" }, cats, "Estorno do banco")).toMatchObject({ ok: false });
    }
    expect(planejarTrocaDeCategoria(mov, { categoria: "Material de consumo", descricao: "" }, cats, "Pagamento da fatura do cartão")).toMatchObject({
      ok: false,
    });
  });

  it("despesa com reembolso não muda de tipo (só de categoria)", () => {
    const desp = { ...mov, tipo: "DESPESA" as const, conta: 4 };
    expect(
      planejarTrocaDeCategoria(desp, { categoria: "Estorno do banco", descricao: "" }, cats, "Material de consumo", { temReembolso: true }),
    ).toMatchObject({ ok: false });
  });
});

// ===== Banco =====

function linhaDoExtrato(banco: D1DeTeste, data: string, valor: number, categoria: string, tipo: string) {
  const s = banco.sqlite;
  const imp = Number(
    s
      .prepare("INSERT INTO importacao (conta_id, arquivo_path, periodo_inicio, periodo_fim, saldo_final_arquivo) VALUES (1, 'x.ofx', ?1, ?1, 0)")
      .run(data).lastInsertRowid,
  );
  const linha = Number(
    s
      .prepare("INSERT INTO linha_extrato (importacao_id, fitid, data, valor, memo, status) VALUES (?1, ?2, ?3, ?4, 'Compra no débito - LOJA X', 'CLASSIFICADA')")
      .run(imp, `F${imp}`, data, valor).lastInsertRowid,
  );
  const id = Number(
    s
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, linha_extrato_id)
         VALUES (1, ?1, ?2, (SELECT id FROM categoria WHERE nome = ?3), ?4, 'Material da obra', 'OFX', ?5)`,
      )
      .run(data, tipo, categoria, valor, linha).lastInsertRowid,
  );
  return { linha, id };
}

/** Mês fechável: extrato "importado" com o saldo do sistema no último dia. */
function extratoDoMes(banco: D1DeTeste, c: string) {
  const fim = new Date(Date.UTC(Number(c.slice(0, 4)), Number(c.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const saldo = (banco.sqlite.prepare("SELECT COALESCE(SUM(valor_centavos), 0) AS s FROM lancamento WHERE conta_id = 1 AND data <= ?1").get(fim) as { s: number }).s;
  banco.sqlite
    .prepare("INSERT INTO importacao (conta_id, arquivo_path, periodo_inicio, periodo_fim, saldo_final_arquivo) VALUES (1, 'm.ofx', ?1, ?2, ?3)")
    .run(`${c}-01`, fim, saldo);
}

const r2 = { put: async () => null, get: async () => null } as unknown as R2Bucket;

const ativosDe = (banco: D1DeTeste) =>
  banco.sqlite
    .prepare(
      `SELECT l.data, l.tipo, c.nome AS categoria, l.valor_centavos AS valor FROM lancamento l JOIN categoria c ON c.id = l.categoria_id
       WHERE l.estorno_de_id IS NULL AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id) ORDER BY l.id`,
    )
    .all();

describe("re-categorizar em mês reaberto (#68)", () => {
  it("manual: mês fechado corrige na data de hoje; reaberto, na data original", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    lancar(banco.sqlite, { data: "2026-07-10", tipo: "RECEITA", categoria: "Outras receitas", valor: 50_000 });
    const desp = lancar(banco.sqlite, { data: "2026-07-12", categoria: "Limpeza", valor: -1_000, descricao: "Material" });
    extratoDoMes(banco, "2026-07");
    const env = { DB: banco.db, ARQUIVOS: r2 };
    expect(await fecharMes(env, "2026-07", 0, u)).toMatchObject({ ok: true });

    // Fechado (não reaberto): como hoje, na data de hoje — e o mês corrigido fica como estava.
    const r1 = await trocarCategoria(banco.db, desp, { categoria: "Material de consumo", descricao: "Material" }, u, HOJE);
    expect(r1.ok).toBe(true);
    const novos1 = banco.sqlite.prepare("SELECT data FROM lancamento WHERE id > ?1").all(desp) as { data: string }[];
    expect(novos1.every((x) => x.data === HOJE)).toBe(true);
  });

  it("manual em mês reaberto: estorno e novo na data original; troca de tipo; conciliação sem diferença", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    lancar(banco.sqlite, { data: "2026-07-10", tipo: "RECEITA", categoria: "Outras receitas", valor: 50_000 });
    const mov = lancar(banco.sqlite, { data: "2026-07-12", tipo: "MOVIMENTACAO", categoria: "Estorno do banco", valor: -1_000, descricao: "Material" });
    extratoDoMes(banco, "2026-07");
    const env = { DB: banco.db, ARQUIVOS: r2 };
    expect(await fecharMes(env, "2026-07", 0, u)).toMatchObject({ ok: true });
    expect(await reabrirMes(banco.db, "2026-07", "movimentação era despesa", u)).toMatchObject({ ok: true });

    const r = await trocarCategoria(banco.db, mov, { categoria: "Material de consumo", descricao: "Material" }, u, HOJE);
    expect(r.ok).toBe(true);
    const novos = banco.sqlite.prepare("SELECT data, tipo, valor_centavos AS v, estorno_de_id AS e FROM lancamento WHERE id > ?1 ORDER BY id").all(mov);
    expect(novos).toEqual([
      { data: "2026-07-12", tipo: "MOVIMENTACAO", v: 1_000, e: mov },
      { data: "2026-07-12", tipo: "DESPESA", v: -1_000, e: null },
    ]);
    // Conciliação sem diferença: o valor na conta corrente não muda.
    const [conc] = await conciliacoes(banco.db, "2026-07");
    expect(conc!.diferenca).toBe(0);
    const aud = banco.sqlite.prepare("SELECT depois FROM auditoria WHERE acao = 'RECLASSIFICAR'").get() as { depois: string };
    expect(JSON.parse(aud.depois)).toMatchObject({ tipo: "DESPESA", data: "2026-07-12" });
  });

  it("lote: manual e linha do extrato na data original, auditoria por item; clique duplo não refaz", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    lancar(banco.sqlite, { data: "2026-07-10", tipo: "RECEITA", categoria: "Outras receitas", valor: 50_000 });
    const a = lancar(banco.sqlite, { data: "2026-07-11", categoria: "Limpeza", valor: -1_000, descricao: "Tinta" });
    const b = linhaDoExtrato(banco, "2026-07-13", -2_500, "Manutenção e reparos", "DESPESA");
    const c = lancar(banco.sqlite, { data: "2026-07-14", tipo: "MOVIMENTACAO", categoria: "Estorno do banco", valor: -700, descricao: "Cimento" });
    extratoDoMes(banco, "2026-07");
    const env = { DB: banco.db, ARQUIVOS: r2 };
    expect(await fecharMes(env, "2026-07", 0, u)).toMatchObject({ ok: true });
    await reabrirMes(banco.db, "2026-07", "materiais da obra", u);

    const r = await recategorizarLote(banco.db, [a, b.id, c, a], "Obras e melhorias", u, HOJE);
    expect(r).toEqual({ ok: true, alterados: 3, ignorados: [] });
    const ativos = ativosDe(banco) as { data: string; tipo: string; categoria: string; valor: number }[];
    const obras = ativos.filter((x) => x.categoria === "Obras e melhorias");
    expect(obras.map((x) => [x.data, x.tipo, x.valor])).toEqual([
      ["2026-07-11", "DESPESA", -1_000],
      ["2026-07-13", "DESPESA", -2_500],
      ["2026-07-14", "DESPESA", -700],
    ]);
    // Nada em data de hoje; conciliação sem diferença.
    expect(banco.sqlite.prepare("SELECT COUNT(*) AS n FROM lancamento WHERE data = ?1").get(HOJE)).toEqual({ n: 0 });
    expect((await conciliacoes(banco.db, "2026-07"))[0]!.diferenca).toBe(0);
    const auds = banco.sqlite.prepare("SELECT acao FROM auditoria WHERE acao = 'RECLASSIFICAR'").all();
    expect(auds).toHaveLength(3);

    // Clique duplo (pedido repetido): tudo já está na categoria; nada muda.
    const total = (banco.sqlite.prepare("SELECT COUNT(*) AS n FROM lancamento").get() as { n: number }).n;
    const de = await recategorizarLote(banco.db, [a, b.id, c], "Obras e melhorias", u, HOJE);
    expect(de).toMatchObject({ ok: true, alterados: 0 });
    expect((banco.sqlite.prepare("SELECT COUNT(*) AS n FROM lancamento").get() as { n: number }).n).toBe(total);
  });

  it("pedidos simultâneos: a trava 0012 desfaz o segundo batch inteiro", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    const a = lancar(banco.sqlite, { data: "2026-07-11", categoria: "Limpeza", valor: -1_000, descricao: "Tinta" });
    banco.sqlite.prepare("INSERT INTO comprovante (lancamento_id, arquivo_path, content_type) VALUES (?1, 'c.pdf', 'application/pdf')").run(a);
    const s1 = await statementsTrocarCategoria(banco.db, a, { categoria: "Obras e melhorias", descricao: "" }, u, HOJE);
    const s2 = await statementsTrocarCategoria(banco.db, a, { categoria: "Obras e melhorias", descricao: "" }, u, HOJE);
    if (!s1.ok || !s2.ok) throw new Error("plano");
    await banco.db.batch(s1.stmts);
    await expect(banco.db.batch(s2.stmts)).rejects.toThrow(/já estornado/);
    expect(banco.sqlite.prepare("SELECT COUNT(*) AS n FROM lancamento").get()).toEqual({ n: 3 });
    expect(banco.sqlite.prepare("SELECT COUNT(*) AS n FROM comprovante").get()).toEqual({ n: 2 });
    expect(banco.sqlite.prepare("SELECT COUNT(*) AS n FROM auditoria WHERE acao = 'RECLASSIFICAR'").get()).toEqual({ n: 1 });
  });

  it("lote recusa categoria com fluxo próprio e ignora o que não cabe", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite);
    const a = lancar(banco.sqlite, { data: "2026-07-11", categoria: "Limpeza", valor: -1_000 });
    const rec = lancar(banco.sqlite, { data: "2026-07-12", tipo: "RECEITA", categoria: "Outras receitas", valor: 3_000 });
    expect(await recategorizarLote(banco.db, [a], "Pagamento da fatura do cartão", u, HOJE)).toMatchObject({ ok: false });
    expect(await recategorizarLote(banco.db, [], "Limpeza", u, HOJE)).toMatchObject({ ok: false });
    const r = await recategorizarLote(banco.db, [a, rec], "Material de consumo", u, HOJE);
    expect(r).toMatchObject({ ok: true, alterados: 1 });
    if (r.ok) expect(r.ignorados).toEqual([{ id: rec, motivo: expect.stringContaining("Despesa precisa") }]);
  });
});

describe("re-categorizar: tela (#68)", () => {
  it("lista com marcação e POST do lote", async () => {
    const banco = d1DeTeste();
    sindico(banco.sqlite, 2, "s@teste.invalid");
    const a = lancar(banco.sqlite, { data: "2026-07-11", categoria: "Limpeza", valor: -1_000, descricao: "Tinta" });
    const html = await (await pedir(banco, "s@teste.invalid", "/sindico/lancamentos?mes=2026-07")).text();
    expect(html).toContain("Re-categorizar vários");
    expect(html).toContain(`name="ids" value="${a}"`);
    const r = await pedir(
      banco,
      "s@teste.invalid",
      "/sindico/lancamentos/lote",
      formulario({ ids: String(a), categoria: "Obras e melhorias", voltar: "/sindico/lancamentos?mes=2026-07" }),
    );
    expect(r.status).toBe(303);
    expect(decodeURIComponent(r.headers.get("Location") ?? "")).toContain("1 lançamento re-categorizado");
  });
});
