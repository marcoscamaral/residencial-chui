import { describe, expect, it } from "vitest";
import { podeDesativar, podeRemoverSindico, podeTornarSindico, validarPapelSindico, type PessoaCadastro } from "../src/domain/sindicos";
import { alterarAtivo, alterarSindico, incluirMorador, listarSindicos, vincularCasa } from "../src/dados/casas";
import { aplicarMigrations, bancoDeTeste } from "./apoio/banco";
import { d1DeTeste, morador, sindico } from "./apoio/d1";
import { formulario, pedir } from "./apoio/app";

const p = (id: number, x: Partial<PessoaCadastro> = {}): PessoaCadastro => ({ id, nome: `P${id}`, unidadeId: id, ativo: true, sindico: false, ...x });

describe("papel de síndico: regras (#53)", () => {
  it("todo síndico tem casa", () => {
    expect(validarPapelSindico({ sindico: true, unidadeId: null })).toMatch(/casa/);
    expect(validarPapelSindico({ sindico: true, unidadeId: 2 })).toBeUndefined();
    expect(podeTornarSindico(p(1, { unidadeId: null }))).toMatch(/casa/);
    expect(podeTornarSindico(p(1, { ativo: false }))).toMatch(/Reative/);
    expect(podeTornarSindico(p(1))).toBeUndefined();
  });

  it("nunca ficar sem síndico: o último não perde o papel nem é desativado", () => {
    const unico = p(1, { sindico: true });
    expect(podeRemoverSindico(unico, [unico, p(2)])).toMatch(/último síndico/);
    expect(podeDesativar(unico, [unico, p(2)])).toMatch(/último síndico/);
    const outro = p(2, { sindico: true });
    expect(podeRemoverSindico(unico, [unico, outro])).toBeUndefined();
    expect(podeDesativar(unico, [unico, outro])).toBeUndefined();
    // outro síndico inativo não conta
    expect(podeRemoverSindico(unico, [unico, { ...outro, ativo: false }])).toMatch(/último síndico/);
  });
});

describe("papel de síndico no banco (#53)", () => {
  it("tornar síndico e remover o papel, com auditoria (quem fez, quem recebeu, antes e depois)", async () => {
    const { db, sqlite } = d1DeTeste();
    const eu = sindico(sqlite, 2);
    const ana = morador(sqlite, 5, "ana@teste.invalid", "Ana");
    expect(await alterarSindico(db, ana, true, eu)).toMatchObject({ ok: true, unidadeId: 5 });
    expect((await listarSindicos(db)).map((s) => s.id).sort()).toEqual([eu, ana].sort());
    // vários síndicos simultâneos; o anterior pode sair
    expect(await alterarSindico(db, eu, false, eu)).toMatchObject({ ok: true });
    expect(sqlite.prepare("SELECT sindico, ativo, unidade_id FROM usuario WHERE id = ?1").get(eu)).toEqual({ sindico: 0, ativo: 1, unidade_id: 2 });
    const aud = sqlite.prepare("SELECT usuario_id, acao, antes, depois FROM auditoria WHERE acao LIKE '%SINDICO' ORDER BY id").all() as {
      usuario_id: number;
      acao: string;
      antes: string;
      depois: string;
    }[];
    expect(aud.map((a) => a.acao)).toEqual(["CONCEDER_SINDICO", "REMOVER_SINDICO"]);
    expect(aud[0]!.usuario_id).toBe(eu);
    expect(JSON.parse(aud[0]!.antes)).toMatchObject({ id: ana, sindico: 0 });
    expect(JSON.parse(aud[0]!.depois)).toMatchObject({ id: ana, sindico: 1 });
  });

  it("bloqueia remover o papel e desativar o último síndico ativo (regra e trava no banco)", async () => {
    const { db, sqlite } = d1DeTeste();
    const eu = sindico(sqlite, 2);
    expect(await alterarSindico(db, eu, false, eu)).toMatchObject({ ok: false, erro: expect.stringMatching(/último síndico/) });
    expect(await alterarAtivo(db, eu, false, eu)).toMatchObject({ erro: expect.stringMatching(/último síndico/) });
    expect(() => sqlite.prepare("UPDATE usuario SET sindico = 0 WHERE id = ?1").run(eu)).toThrow(/último síndico/);
    expect(() => sqlite.prepare("UPDATE usuario SET ativo = 0 WHERE id = ?1").run(eu)).toThrow(/último síndico/);
    expect(() => sqlite.prepare("DELETE FROM usuario WHERE id = ?1").run(eu)).toThrow(/apagado/);
  });

  it("síndico sem casa é recusado nos cadastros novos", () => {
    const sqlite = bancoDeTeste();
    expect(() => sqlite.prepare("INSERT INTO usuario (email, nome, perfil, sindico) VALUES ('x@teste.invalid', 'X', 'MORADOR', 1)").run()).toThrow(/precisa ter casa/);
    const id = morador(sqlite, 3, "y@teste.invalid");
    expect(() => sqlite.prepare("UPDATE usuario SET unidade_id = NULL, sindico = 1 WHERE id = ?1").run(id)).toThrow(/precisa ter casa/);
  });

  it("morador novo já entra como síndico", async () => {
    const { db, sqlite } = d1DeTeste();
    const eu = sindico(sqlite, 2);
    expect(await incluirMorador(db, 7, { nome: "Bia", email: "bia@teste.invalid" }, eu, { sindico: true })).toEqual({ ok: true });
    expect(sqlite.prepare("SELECT unidade_id, sindico FROM usuario WHERE email = 'bia@teste.invalid'").get()).toEqual({ unidade_id: 7, sindico: 1 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM auditoria WHERE acao = 'CONCEDER_SINDICO'").get()).toEqual({ n: 1 });
  });
});

describe("migration 0015: síndico atual na Casa 2", () => {
  const antigo = (sqlite: ReturnType<typeof bancoDeTeste>, email: string) =>
    sqlite.prepare("INSERT INTO usuario (email, nome, perfil, unidade_id) VALUES (?1, 'Síndico', 'SINDICO', NULL)").run(email);

  it("exatamente um síndico sem casa: vincula à Casa 2 e audita", () => {
    const sqlite = bancoDeTeste({ ate: "0014" });
    antigo(sqlite, "s@teste.invalid");
    sqlite.prepare("INSERT INTO usuario (email, nome, perfil, unidade_id) VALUES ('m@teste.invalid', 'M', 'MORADOR', 4)").run();
    aplicarMigrations(sqlite, { depois: "0014" });
    expect(sqlite.prepare("SELECT unidade_id, perfil, sindico FROM usuario WHERE email = 's@teste.invalid'").get()).toEqual({ unidade_id: 2, perfil: "MORADOR", sindico: 1 });
    expect(sqlite.prepare("SELECT sindico FROM usuario WHERE email = 'm@teste.invalid'").get()).toEqual({ sindico: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM auditoria WHERE acao = 'VINCULAR_CASA'").get()).toEqual({ n: 1 });
  });

  it("sem como identificar (dois síndicos sem casa): não faz nada; o vínculo à mão resolve", async () => {
    const sqlite = bancoDeTeste({ ate: "0014" });
    antigo(sqlite, "a@teste.invalid");
    antigo(sqlite, "b@teste.invalid");
    aplicarMigrations(sqlite, { depois: "0014" });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM usuario WHERE sindico = 1 AND unidade_id IS NULL").get()).toEqual({ n: 2 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM auditoria").get()).toEqual({ n: 0 });
    const { db } = d1DeTeste(sqlite);
    const a = (sqlite.prepare("SELECT id FROM usuario WHERE email = 'a@teste.invalid'").get() as { id: number }).id;
    expect(await vincularCasa(db, a, 2, a)).toEqual({ ok: true });
    expect(sqlite.prepare("SELECT unidade_id, perfil FROM usuario WHERE id = ?1").get(a)).toEqual({ unidade_id: 2, perfil: "MORADOR" });
  });
});

describe("telas: síndico é morador (#53)", () => {
  it("o síndico vê a própria casa sem o aviso de prévia, e o menu leva ao painel", async () => {
    const banco = d1DeTeste();
    sindico(banco.sqlite, 2, "s@teste.invalid");
    const html = await (await pedir(banco, "s@teste.invalid", "/morador")).text();
    expect(html).toContain("Olá, Casa 2");
    expect(html).not.toContain("Pré-visualização do síndico");
    expect(html).toContain("Painel do síndico");
    const previa = await (await pedir(banco, "s@teste.invalid", "/morador?casa=5")).text();
    expect(previa).toContain("Pré-visualização do síndico como Casa 5");
  });

  it("morador comum: não entra no painel, ignora ?casa e não vê o menu do síndico", async () => {
    const banco = d1DeTeste();
    sindico(banco.sqlite, 2, "s@teste.invalid");
    morador(banco.sqlite, 4, "m@teste.invalid");
    expect((await pedir(banco, "m@teste.invalid", "/sindico")).status).toBe(403);
    const html = await (await pedir(banco, "m@teste.invalid", "/morador?casa=2")).text();
    expect(html).toContain("Olá, Casa 4");
    expect(html).not.toContain("Painel do síndico");
  });

  it("tornar síndico pela tela exige a confirmação", async () => {
    const banco = d1DeTeste();
    sindico(banco.sqlite, 2, "s@teste.invalid");
    const ana = morador(banco.sqlite, 5, "ana@teste.invalid", "Ana");
    const sem = await pedir(banco, "s@teste.invalid", `/sindico/casas/5/moradores/${ana}/sindico`, formulario({ sindico: "1" }));
    expect(decodeURIComponent(sem.headers.get("location") ?? "")).toMatch(/Confirme/);
    const com = await pedir(banco, "s@teste.invalid", `/sindico/casas/5/moradores/${ana}/sindico`, formulario({ sindico: "1", confirmo: "1" }));
    expect(com.status).toBe(303);
    expect(banco.sqlite.prepare("SELECT sindico FROM usuario WHERE id = ?1").get(ana)).toEqual({ sindico: 1 });
    expect((await pedir(banco, "ana@teste.invalid", "/sindico")).status).toBe(200);
  });
});
