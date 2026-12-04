import { describe, expect, it } from "vitest";
import { despesasSemComprovante, justificarSemComprovante } from "../src/dados/comprovantes";
import { trocarCategoria } from "../src/dados/lancamentos";
import { relatorioMensal } from "../src/dados/relatorio";
import { d1DeTeste, lancar, sindico } from "./apoio/d1";

describe("justificativa sem comprovante no banco (#54)", () => {
  it("justifica despesa de até R$ 100,00, sem alterar o lançamento, e grava auditoria", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const id = lancar(sqlite, { data: "2027-12-20", categoria: "Outras despesas", valor: -5_000, descricao: "Caixinha" });
    expect((await despesasSemComprovante(db, "2027-12"))[0]!.situacao).toBe("A_JUSTIFICAR");

    expect(await justificarSemComprovante(db, id, "  Caixinha de Natal  do coletor ", u)).toEqual({ ok: true });
    const [d] = await despesasSemComprovante(db, "2027-12");
    expect(d).toMatchObject({ situacao: "JUSTIFICADA", justificativa: "Caixinha de Natal do coletor" });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM auditoria WHERE acao = 'JUSTIFICAR_SEM_COMPROVANTE'").get()).toEqual({ n: 1 });
    expect(sqlite.prepare("SELECT descricao_publica AS d FROM lancamento WHERE id = ?1").get(id)).toEqual({ d: "Caixinha" });
  });

  it("recusa: acima de R$ 100,00, texto curto, receita e mês fechado", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const grande = lancar(sqlite, { data: "2027-12-20", categoria: "Outras despesas", valor: -10_001 });
    const receita = lancar(sqlite, { data: "2027-12-20", tipo: "RECEITA", categoria: "Outras receitas", valor: 5_000 });
    const pequena = lancar(sqlite, { data: "2027-11-20", categoria: "Outras despesas", valor: -2_000 });
    expect((await justificarSemComprovante(db, grande, "Caixinha de Natal", u)).ok).toBe(false);
    expect((await justificarSemComprovante(db, pequena, "gás", u)).ok).toBe(false);
    expect((await justificarSemComprovante(db, receita, "Caixinha de Natal", u)).ok).toBe(false);
    sqlite.prepare("INSERT INTO competencia (ano_mes, status) VALUES ('2027-11', 'FECHADA')").run();
    expect(await justificarSemComprovante(db, pequena, "Caixinha de Natal", u)).toMatchObject({ ok: false, erro: expect.stringMatching(/fechado/) });
  });

  it("recusa: categoria que não exige comprovante e despesa que já tem comprovante", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const tarifa = lancar(sqlite, { data: "2027-12-28", categoria: "Tarifas bancárias e anuidade do cartão", valor: -1_290 });
    const comComprovante = lancar(sqlite, { data: "2027-12-20", categoria: "Outras despesas", valor: -5_000 });
    sqlite
      .prepare("INSERT INTO comprovante (lancamento_id, arquivo_path, content_type, nome_original, enviado_por) VALUES (?1, 'x.pdf', 'application/pdf', 'x.pdf', ?2)")
      .run(comComprovante, u);
    expect(await justificarSemComprovante(db, tarifa, "Caixinha de Natal", u)).toMatchObject({ ok: false, erro: expect.stringMatching(/não exige/) });
    expect(await justificarSemComprovante(db, comComprovante, "Caixinha de Natal", u)).toMatchObject({ ok: false, erro: expect.stringMatching(/já tem comprovante/) });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM justificativa_sem_comprovante").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM auditoria WHERE entidade = 'justificativa_sem_comprovante'").get()).toEqual({ n: 0 });
  });

  it("a justificativa acompanha o lançamento novo na reclassificação", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const id = lancar(sqlite, { data: "2027-12-20", categoria: "Outras despesas", valor: -5_000, descricao: "Caixinha" });
    await justificarSemComprovante(db, id, "Caixinha de Natal do coletor", u);
    const r = await trocarCategoria(db, id, { categoria: "Limpeza", descricao: "Caixinha de Natal" }, u, "2027-12-21");
    expect(r.ok).toBe(true);
    const [d] = await despesasSemComprovante(db, "2027-12");
    expect(d).toMatchObject({ id: r.ok ? r.novoId : 0, categoria: "Limpeza", situacao: "JUSTIFICADA" });
  });

  it("prestação de contas mostra o selo com o motivo; categoria que não exige fica sem selo", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    lancar(sqlite, { data: "2026-12-05", categoria: "Limpeza", valor: -40_000, descricao: "Faxina" });
    const caixinha = lancar(sqlite, { data: "2026-12-20", categoria: "Outras despesas", valor: -5_000, descricao: "Caixinha" });
    lancar(sqlite, { data: "2026-12-28", categoria: "Tarifas bancárias e anuidade do cartão", valor: -1_290, descricao: "Tarifa" });
    await justificarSemComprovante(db, caixinha, "Caixinha de Natal do coletor", u);
    const rel = await relatorioMensal(db, "2026-12");
    const por = Object.fromEntries(rel.listaDespesas.map((d) => [d.descricao, d.semComprovante]));
    // Antes de 2027 vale o histórico, mesmo com justificativa gravada.
    expect(por).toEqual({ Faxina: "Histórico anterior a 2027", Caixinha: "Histórico anterior a 2027", Tarifa: null });
  });
});
