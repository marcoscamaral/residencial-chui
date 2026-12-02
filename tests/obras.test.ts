import { describe, expect, it } from "vitest";
import { agruparObras, custoRealizado, obrasDoSemestre, validarObra, validarTransicao } from "../src/domain/obras";
import { criarObra, listarObras, mudarSituacao, obterObra, vincularDespesa } from "../src/dados/obras";
import { trocarCategoria } from "../src/dados/lancamentos";
import { relatorioSemestral } from "../src/dados/relatorio";
import { d1DeTeste, lancar, morador, sindico } from "./apoio/d1";
import { formulario, pedir } from "./apoio/app";

const dados = { titulo: "Troca do portão", descricao: "Portão eletrônico novo", local: "Portão", prioridade: "ALTA" as const, custoEstimado: 500_000, dataPrevista: "2027-03-01" };

describe("obras: regras (#55)", () => {
  it("entre as abertas anda nos dois sentidos; concluir e cancelar valem de qualquer aberta", () => {
    expect(validarTransicao({ de: "PROPOSTA", para: "EM_ANDAMENTO", observacao: "", reabrir: false })).toBeUndefined();
    expect(validarTransicao({ de: "EM_ANDAMENTO", para: "APROVADA", observacao: "", reabrir: false })).toBeUndefined();
    expect(validarTransicao({ de: "APROVADA", para: "CANCELADA", observacao: "", reabrir: false })).toBeUndefined();
    expect(validarTransicao({ de: "APROVADA", para: "APROVADA", observacao: "", reabrir: false })).toMatch(/já está/);
  });

  it("concluída ou cancelada não volta, a não ser por Reabrir com observação", () => {
    expect(validarTransicao({ de: "CONCLUIDA", para: "EM_ANDAMENTO", observacao: "", reabrir: false })).toMatch(/Reabrir/);
    expect(validarTransicao({ de: "CANCELADA", para: "PROPOSTA", observacao: "", reabrir: true })).toMatch(/motivo/);
    expect(validarTransicao({ de: "CANCELADA", para: "PROPOSTA", observacao: "Assembleia aprovou de novo", reabrir: true })).toBeUndefined();
    expect(validarTransicao({ de: "CONCLUIDA", para: "CANCELADA", observacao: "Mudou de ideia", reabrir: true })).toMatch(/proposta, aprovada ou em andamento/);
    expect(validarTransicao({ de: "PROPOSTA", para: "APROVADA", observacao: "x", reabrir: true })).toMatch(/Só obra concluída/);
  });

  it("realizado: soma das despesas com os estornos descontados", () => {
    expect(custoRealizado([{ valor: -30_000 }, { valor: -20_000 }, { valor: 20_000 }])).toBe(30_000);
    expect(custoRealizado([])).toBe(0);
  });

  it("valida o cadastro", () => {
    expect(validarObra({ titulo: "ab", prioridade: "ALTA" }, null).ok).toBe(false);
    expect(validarObra({ titulo: "Pintura", prioridade: "URGENTE" }, null).ok).toBe(false);
    expect(validarObra({ titulo: "Pintura", prioridade: "BAIXA" }, undefined).ok).toBe(false);
    expect(validarObra({ titulo: "  Pintura  do muro ", prioridade: "BAIXA", local: "" }, 150_000)).toEqual({
      ok: true,
      valor: { titulo: "Pintura do muro", descricao: "", local: "Área comum", prioridade: "BAIXA", custoEstimado: 150_000, dataPrevista: null },
    });
  });

  it("lista agrupada por situação e ordenada por prioridade", () => {
    const o = (id: number, situacao: string, prioridade: string, dataPrevista: string | null = null) => ({ id, titulo: `${id}`, situacao, prioridade, dataPrevista }) as never;
    const g = agruparObras([o(1, "PROPOSTA", "BAIXA"), o(2, "EM_ANDAMENTO", "MEDIA"), o(3, "PROPOSTA", "ALTA"), o(4, "PROPOSTA", "ALTA", "2027-01-01")]);
    expect(g.map((x) => [x.situacao, x.obras.map((y: { id: number }) => y.id)])).toEqual([
      ["EM_ANDAMENTO", [2]],
      ["PROPOSTA", [4, 3, 1]],
    ]);
  });

  it("obras do semestre: concluídas no semestre e em andamento", () => {
    const meses = ["2027-01", "2027-02", "2027-03", "2027-04", "2027-05", "2027-06"];
    const x = obrasDoSemestre(
      [
        { situacao: "CONCLUIDA", dataConclusao: "2027-03-10" },
        { situacao: "CONCLUIDA", dataConclusao: "2026-12-10" },
        { situacao: "EM_ANDAMENTO", dataConclusao: null },
        { situacao: "PROPOSTA", dataConclusao: null },
      ] as never[],
      meses,
    );
    expect(x).toHaveLength(2);
  });
});

describe("obras no banco (#55)", () => {
  it("cadastra como proposta; concluir marca a data, grava histórico e auditoria; reabrir limpa", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const id = await criarObra(db, dados, u);
    expect(await mudarSituacao(db, id, { para: "CONCLUIDA", observacao: "", reabrir: false }, u, "2027-02-10")).toEqual({ ok: true });
    expect(await mudarSituacao(db, id, { para: "EM_ANDAMENTO", observacao: "", reabrir: false }, u, "2027-02-11")).toMatchObject({ ok: false });
    expect(await mudarSituacao(db, id, { para: "EM_ANDAMENTO", observacao: "Faltou o motor", reabrir: true }, u, "2027-02-12")).toEqual({ ok: true });
    const o = (await obterObra(db, id, { publico: false }))!;
    expect(o).toMatchObject({ situacao: "EM_ANDAMENTO", dataConclusao: null });
    expect(o.historico.map((h) => [h.de, h.para, h.observacao])).toEqual([
      [null, "PROPOSTA", null],
      ["PROPOSTA", "CONCLUIDA", null],
      ["CONCLUIDA", "EM_ANDAMENTO", "Faltou o motor"],
    ]);
    expect(o.historico[1]!.quem).toBe("Síndico");
    expect(sqlite.prepare("SELECT acao FROM auditoria WHERE entidade = 'obra' ORDER BY id").all().map((a) => (a as { acao: string }).acao)).toEqual([
      "INCLUIR",
      "MUDAR_SITUACAO",
      "REABRIR",
    ]);
    expect(() => sqlite.prepare("UPDATE obra_historico SET observacao = 'x'").run()).toThrow(/somente inserção/);
  });

  it("clique duplo na mudança de situação não duplica o histórico", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const id = await criarObra(db, dados, u);
    const [a, b] = await Promise.all([
      mudarSituacao(db, id, { para: "APROVADA", observacao: "", reabrir: false }, u, "2027-02-10"),
      mudarSituacao(db, id, { para: "APROVADA", observacao: "", reabrir: false }, u, "2027-02-10"),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM obra_historico").get()).toEqual({ n: 2 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM auditoria WHERE acao = 'MUDAR_SITUACAO'").get()).toEqual({ n: 1 });
  });

  it("realizado com despesas ligadas e estornos; uma despesa só em uma obra; reclassificar mantém o vínculo", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const obra = await criarObra(db, dados, u);
    const outra = await criarObra(db, { ...dados, titulo: "Pintura" }, u);
    const d1 = lancar(sqlite, { data: "2027-02-05", categoria: "Obras e melhorias", valor: -300_000, descricao: "Motor do portão" });
    const d2 = lancar(sqlite, { data: "2027-02-06", categoria: "Material de consumo", valor: -20_000, descricao: "Parafusos" });
    const receita = lancar(sqlite, { data: "2027-02-06", tipo: "RECEITA", categoria: "Outras receitas", valor: 1_000 });
    expect(await vincularDespesa(db, obra, d1, u)).toEqual({ ok: true });
    expect(await vincularDespesa(db, obra, d2, u)).toEqual({ ok: true });
    expect(await vincularDespesa(db, outra, d1, u)).toMatchObject({ ok: false, erro: expect.stringMatching(/já está ligada/) });
    expect(await vincularDespesa(db, obra, receita, u)).toMatchObject({ ok: false });
    expect((await listarObras(db, { publico: false })).find((o) => o.id === obra)!.realizado).toBe(320_000);

    const r = await trocarCategoria(db, d2, { categoria: "Manutenção e reparos", descricao: "Parafusos e buchas" }, u, "2027-02-20");
    expect(r.ok).toBe(true);
    const o = (await obterObra(db, obra, { publico: false }))!;
    expect(o.realizado).toBe(320_000);
    expect(o.despesas.map((d) => [d.descricao, d.valor, d.estorno, d.estornada])).toEqual([
      ["Motor do portão", 300_000, false, false],
      ["Parafusos", 20_000, false, true],
      ["Estorno: Parafusos", -20_000, true, false],
      ["Parafusos e buchas", 20_000, false, false],
    ]);
  });

  it("morador: realizado só com meses publicados; histórico sem nomes", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const obra = await criarObra(db, dados, u);
    await vincularDespesa(db, obra, lancar(sqlite, { data: "2027-01-10", categoria: "Obras e melhorias", valor: -100_000 }), u);
    await vincularDespesa(db, obra, lancar(sqlite, { data: "2027-02-10", categoria: "Obras e melhorias", valor: -50_000 }), u);
    sqlite.prepare("INSERT INTO competencia (ano_mes, status, publicada_em) VALUES ('2027-01', 'FECHADA', datetime('now'))").run();
    const pub = (await obterObra(db, obra, { publico: true }))!;
    expect(pub.realizado).toBe(100_000);
    expect(pub.despesas).toHaveLength(1);
    expect(pub.historico.every((h) => h.quem === "síndico")).toBe(true);
    expect((await obterObra(db, obra, { publico: false }))!.realizado).toBe(150_000);
  });

  it("PDF semestral: obras concluídas no semestre e em andamento, realizado até o fim do semestre", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const a = await criarObra(db, { ...dados, titulo: "Pintura" }, u);
    const b = await criarObra(db, dados, u);
    await criarObra(db, { ...dados, titulo: "Jardim" }, u);
    await vincularDespesa(db, a, lancar(sqlite, { data: "2027-05-10", categoria: "Obras e melhorias", valor: -80_000 }), u);
    await vincularDespesa(db, b, lancar(sqlite, { data: "2027-06-10", categoria: "Obras e melhorias", valor: -10_000 }), u);
    await vincularDespesa(db, b, lancar(sqlite, { data: "2027-07-02", categoria: "Obras e melhorias", valor: -99_000 }), u);
    await mudarSituacao(db, a, { para: "CONCLUIDA", observacao: "", reabrir: false, dataConclusao: "2027-05-30" }, u, "2027-05-30");
    await mudarSituacao(db, b, { para: "EM_ANDAMENTO", observacao: "", reabrir: false }, u, "2027-06-01");
    const meses = ["2027-01", "2027-02", "2027-03", "2027-04", "2027-05", "2027-06"];
    const rel = await relatorioSemestral(db, "2027-1", meses);
    expect(rel.obras.map((o) => [o.titulo, o.situacao, o.realizado]).sort()).toEqual([
      ["Pintura", "CONCLUIDA", 80_000],
      ["Troca do portão", "EM_ANDAMENTO", 10_000],
    ]);
  });
});

describe("telas de obras (#55)", () => {
  it("todos os moradores veem as obras; só o síndico cadastra", async () => {
    const banco = d1DeTeste();
    const u = sindico(banco.sqlite, 2, "s@teste.invalid", "Fulano Síndico");
    morador(banco.sqlite, 4, "m@teste.invalid");
    const id = await criarObra(banco.db, dados, u);
    const lista = await (await pedir(banco, "m@teste.invalid", "/morador/obras")).text();
    expect(lista).toContain("Troca do portão");
    const det = await (await pedir(banco, "m@teste.invalid", `/morador/obras/${id}`)).text();
    expect(det).toContain("Portão eletrônico novo");
    expect(det).not.toContain("Fulano Síndico");
    const post = await pedir(banco, "m@teste.invalid", "/sindico/obras", formulario({ titulo: "Invasão", prioridade: "ALTA" }));
    expect(post.status).toBe(403);
    const ok = await pedir(banco, "s@teste.invalid", "/sindico/obras", formulario({ titulo: "Pintura do muro", prioridade: "BAIXA", custo: "1.500,00" }));
    expect(ok.status).toBe(303);
    expect(banco.sqlite.prepare("SELECT titulo, custo_estimado AS c FROM obra WHERE titulo = 'Pintura do muro'").get()).toEqual({ titulo: "Pintura do muro", c: 150_000 });
  });
});
