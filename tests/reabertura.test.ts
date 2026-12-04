import { describe, expect, it } from "vitest";
import { caminhoPdfMensal, caminhoPdfSemestral, planejarReabertura, validarMotivo } from "../src/domain/reabertura";
import { fecharMes, gerarSemestral, mesesDoSistema } from "../src/dados/fechamento";
import { correcoesPublicas, reabrirMes, reabrirSemestre, versoesDoMes } from "../src/dados/reabertura";
import { publicarAte } from "../src/dados/morador";
import { bancoDeTeste } from "./apoio/banco";
import { d1DeTeste, lancar, morador, sindico, type D1DeTeste } from "./apoio/d1";
import app from "../src/index";
import { competenciaAtual } from "../src/domain/calendario";

// ===== Domínio =====

describe("reabertura: motivo (#67)", () => {
  it("exige de 5 a 300 caracteres (sem contar espaços nas pontas)", () => {
    expect(validarMotivo("   abc ").ok).toBe(false);
    expect(validarMotivo("  abcde  ")).toEqual({ ok: true, motivo: "abcde" });
    expect(validarMotivo("x".repeat(300)).ok).toBe(true);
    expect(validarMotivo("x".repeat(301)).ok).toBe(false);
  });
});

describe("reabertura: plano (#67)", () => {
  const meses = [
    { competencia: "2026-05", status: "FECHADA" as const },
    { competencia: "2026-06", status: "FECHADA" as const },
    { competencia: "2026-07", status: "FECHADA" as const },
    { competencia: "2026-08", status: "ABERTA" as const },
  ];

  it("reabrir o último fechado reabre só ele", () => {
    expect(planejarReabertura(meses, "2026-07", [])).toEqual({ ok: true, meses: ["2026-07"] });
  });

  it("reabrir um mês antigo reabre os fechados depois dele, do mais novo para o mais antigo", () => {
    expect(planejarReabertura(meses, "2026-05", [])).toEqual({ ok: true, meses: ["2026-07", "2026-06", "2026-05"] });
  });

  it("mês aberto não reabre", () => {
    expect(planejarReabertura(meses, "2026-08", []).ok).toBe(false);
  });

  it("mês de semestre gerado é recusado (inclusive na cascata)", () => {
    const r = planejarReabertura(meses, "2026-05", ["2026-1"]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.erro).toContain("2026-1");
    expect(planejarReabertura(meses, "2026-07", ["2026-1"]).ok).toBe(true);
  });

  it("PDF de versão nova não sobrescreve a anterior", () => {
    expect(caminhoPdfMensal("2026-05", 1)).toBe("prestacao/mensal/2026-05.pdf");
    expect(caminhoPdfMensal("2026-05", 2)).toBe("prestacao/mensal/2026-05-v2.pdf");
    expect(caminhoPdfSemestral("2026-1", 1)).toBe("prestacao/semestral/2026-1.pdf");
    expect(caminhoPdfSemestral("2026-1", 3)).toBe("prestacao/semestral/2026-1-v3.pdf");
  });
});

// ===== Travas no banco =====

describe("reabertura: travas no banco (#67)", () => {
  const fechar = (db: ReturnType<typeof bancoDeTeste>, c: string) =>
    db.prepare("INSERT INTO competencia (ano_mes, status, pdf_path) VALUES (?1, 'FECHADA', ?2)").run(c, `prestacao/mensal/${c}.pdf`);
  const reabertura = (db: ReturnType<typeof bancoDeTeste>, c: string, versao = 1, motivo = "motivo de teste") =>
    db
      .prepare("INSERT INTO reabertura (competencia, versao, motivo, pedida_em, estava_publicada) VALUES (?1, ?2, ?3, ?1, 0)")
      .run(c, versao, motivo);
  const abrir = (db: ReturnType<typeof bancoDeTeste>, c: string) => db.prepare("UPDATE competencia SET status = 'ABERTA' WHERE ano_mes = ?1").run(c);

  it("sem reabertura registrada, mês fechado não reabre", () => {
    const db = bancoDeTeste();
    fechar(db, "2026-05");
    expect(() => abrir(db, "2026-05")).toThrow(/fluxo de reabertura/);
  });

  it("reabertura de outra versão não serve", () => {
    const db = bancoDeTeste();
    fechar(db, "2026-05");
    reabertura(db, "2026-05", 2);
    expect(() => abrir(db, "2026-05")).toThrow(/fluxo de reabertura/);
  });

  it("com reabertura da versão atual, reabre", () => {
    const db = bancoDeTeste();
    fechar(db, "2026-05");
    reabertura(db, "2026-05");
    abrir(db, "2026-05");
    expect(db.prepare("SELECT status FROM competencia").get()).toEqual({ status: "ABERTA" });
  });

  it("semestre gerado trava a reabertura do mês mesmo com o registro", () => {
    const db = bancoDeTeste();
    fechar(db, "2026-05");
    db.prepare("INSERT INTO fechamento_semestral (periodo, pdf_path) VALUES ('2026-1', 'x.pdf')").run();
    reabertura(db, "2026-05");
    expect(() => abrir(db, "2026-05")).toThrow(/fluxo de reabertura/);
  });

  it("fechado → fechado continua recusado (clique duplo em Fechar)", () => {
    const db = bancoDeTeste();
    fechar(db, "2026-05");
    expect(() => db.prepare("UPDATE competencia SET status = 'FECHADA' WHERE ano_mes = '2026-05'").run()).toThrow();
  });

  it("motivo curto é recusado; histórico não muda nem some", () => {
    const db = bancoDeTeste();
    fechar(db, "2026-05");
    expect(() => reabertura(db, "2026-05", 1, "abc")).toThrow();
    reabertura(db, "2026-05");
    expect(() => reabertura(db, "2026-05")).toThrow(/UNIQUE/);
    expect(() => db.prepare("UPDATE reabertura SET motivo = 'outro motivo'").run()).toThrow(/somente inserção/);
    expect(() => db.prepare("DELETE FROM reabertura").run()).toThrow(/somente inserção/);
  });

  it("versão só avança ao refechar", () => {
    const db = bancoDeTeste();
    fechar(db, "2026-05");
    expect(() => db.prepare("UPDATE competencia SET versao = 5").run()).toThrow(/Versão/);
    reabertura(db, "2026-05");
    abrir(db, "2026-05");
    expect(() => db.prepare("UPDATE competencia SET status = 'FECHADA', versao = 3").run()).toThrow(/Versão/);
    db.prepare("UPDATE competencia SET status = 'FECHADA', versao = versao + 1").run();
    expect(db.prepare("SELECT versao FROM competencia").get()).toEqual({ versao: 2 });
  });

  it("semestre gerado não muda e só sai com a reabertura registrada", () => {
    const db = bancoDeTeste();
    db.prepare("INSERT INTO fechamento_semestral (periodo, pdf_path) VALUES ('2026-1', 'a.pdf')").run();
    expect(() => db.prepare("UPDATE fechamento_semestral SET pdf_path = 'b.pdf'").run()).toThrow(/não muda/);
    expect(() => db.prepare("DELETE FROM fechamento_semestral").run()).toThrow(/reabertura/);
    db.prepare(
      "INSERT INTO reabertura_semestre (periodo, motivo, pdf_anterior, gerado_em_anterior, estava_publicado) VALUES ('2026-1', 'motivo de teste', 'a.pdf', 'x', 0)",
    ).run();
    db.prepare("DELETE FROM fechamento_semestral").run();
    expect(db.prepare("SELECT COUNT(*) AS n FROM fechamento_semestral").get()).toEqual({ n: 0 });
  });
});

// ===== Fluxo completo (D1 de teste + R2 em memória) =====

function r2Memoria() {
  const arquivos = new Map<string, Uint8Array>();
  const r2 = {
    async put(chave: string, dados: ArrayBuffer | Uint8Array) {
      arquivos.set(chave, dados instanceof Uint8Array ? dados : new Uint8Array(dados));
      return null;
    },
    async get(chave: string) {
      const d = arquivos.get(chave);
      return d ? { body: new Blob([d]).stream() } : null;
    },
  } as unknown as R2Bucket;
  return { r2, arquivos };
}

/** Mês fechável: lançamentos na corrente e extrato "importado" com o mesmo saldo. */
function prepararMes(banco: D1DeTeste, c: string, valor: number) {
  lancar(banco.sqlite, { data: `${c}-10`, tipo: "RECEITA", categoria: "Outras receitas", valor });
  const saldo = (banco.sqlite.prepare("SELECT SUM(valor_centavos) AS s FROM lancamento WHERE conta_id = 1").get() as { s: number }).s;
  const fim = new Date(Date.UTC(Number(c.slice(0, 4)), Number(c.slice(5, 7)), 0)).toISOString().slice(0, 10);
  banco.sqlite
    .prepare("INSERT INTO importacao (conta_id, arquivo_path, periodo_inicio, periodo_fim, saldo_final_arquivo) VALUES (1, 'x.ofx', ?1, ?2, ?3)")
    .run(`${c}-01`, fim, saldo);
}

function cenario() {
  const banco = d1DeTeste();
  const { r2, arquivos } = r2Memoria();
  const env = { DB: banco.db, ARQUIVOS: r2 };
  const u = sindico(banco.sqlite, 2, "s@teste.invalid");
  morador(banco.sqlite, 4, "m@teste.invalid");
  for (const [c, v] of [["2026-05", 10_000], ["2026-06", 20_000], ["2026-07", 30_000]] as const) prepararMes(banco, c, v);
  return { banco, env, u, arquivos };
}

async function fecharOk(env: { DB: D1Database; ARQUIVOS: R2Bucket }, c: string, u: number, saldoAplicacao = 0) {
  const r = await fecharMes(env, c, saldoAplicacao, u);
  if (!r.ok) throw new Error(`${c}: ${r.erro}`);
  return r;
}

async function pedirComo(banco: D1DeTeste, r2: R2Bucket, email: string, caminho: string) {
  const env = { DB: banco.db, ARQUIVOS: r2, AMBIENTE: "local", EMAIL_DEV: email, ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" };
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;
  return app.fetch(new Request(`http://local.test${caminho}`), env as never, ctx);
}

describe("reabertura: fluxo (#67)", () => {
  it("reabrir sem motivo é recusado", async () => {
    const { env, u } = cenario();
    await fecharOk(env, "2026-05", u);
    expect(await reabrirMes(env.DB, "2026-05", "  ", u)).toMatchObject({ ok: false });
  });

  it("mês dentro de semestre gerado é recusado; reabrindo o semestre, passa", async () => {
    const { env, u, banco } = cenario();
    await fecharOk(env, "2026-05", u);
    const junho = await fecharOk(env, "2026-06", u);
    expect(junho.semestral).toBe(true);
    const r = await reabrirMes(env.DB, "2026-05", "despesa lançada errado", u);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.erro).toContain("2026-1");

    expect(await reabrirSemestre(env.DB, "2026-1", "mês de maio com erro", u)).toEqual({ ok: true });
    expect(await reabrirSemestre(env.DB, "2026-1", "mês de maio com erro", u)).toMatchObject({ ok: false }); // clique duplo
    expect(await reabrirMes(env.DB, "2026-05", "despesa lançada errado", u)).toEqual({ ok: true, meses: ["2026-06", "2026-05"] });

    // Refecha em sequência: junho gera de novo o semestre, com PDF novo (o anterior continua guardado).
    await fecharOk(env, "2026-05", u);
    await fecharOk(env, "2026-06", u);
    const sem = banco.sqlite.prepare("SELECT pdf_path FROM fechamento_semestral").get() as { pdf_path: string };
    expect(sem.pdf_path).toBe("prestacao/semestral/2026-1-v2.pdf");
    const ant = banco.sqlite.prepare("SELECT pdf_anterior FROM reabertura_semestre").get() as { pdf_anterior: string };
    expect(ant.pdf_anterior).toBe("prestacao/semestral/2026-1.pdf");
    const acoes = banco.sqlite.prepare("SELECT acao FROM auditoria WHERE acao LIKE 'REABRIR%' ORDER BY id").all() as { acao: string }[];
    expect(acoes.map((a) => a.acao)).toEqual(["REABRIR_SEMESTRE", "REABRIR_MES", "REABRIR_MES"]);
  });

  it("reabrir mês antigo reabre os seguintes; lançamento volta na data original; versão anterior preservada", async () => {
    const { env, u, banco, arquivos } = cenario();
    // Julho fica sozinho no 2º semestre: sem semestre gerado no caminho.
    await fecharOk(env, "2026-05", u);
    await fecharOk(env, "2026-06", u);
    await fecharOk(env, "2026-07", u);
    expect(await reabrirMes(env.DB, "2026-06", "teste de cascata", u)).toMatchObject({ ok: false }); // semestre 2026-1 gerado
    expect(await reabrirMes(env.DB, "2026-07", "receita na categoria errada", u)).toEqual({ ok: true, meses: ["2026-07"] });
    expect(await reabrirMes(env.DB, "2026-07", "receita na categoria errada", u)).toMatchObject({ ok: false }); // já aberto

    // Mês aberto de novo: aceita lançamento na data original.
    lancar(banco.sqlite, { data: "2026-07-15", categoria: "Tarifas bancárias e anuidade do cartão", valor: -500 });
    banco.sqlite.prepare("UPDATE importacao SET saldo_final_arquivo = saldo_final_arquivo - 500 WHERE periodo_inicio = '2026-07-01'").run();
    await fecharOk(env, "2026-07", u);

    const k = banco.sqlite.prepare("SELECT versao, pdf_path, status FROM competencia WHERE ano_mes = '2026-07'").get();
    expect(k).toEqual({ versao: 2, pdf_path: "prestacao/mensal/2026-07-v2.pdf", status: "FECHADA" });
    expect(arquivos.has("prestacao/mensal/2026-07.pdf")).toBe(true);
    expect(arquivos.has("prestacao/mensal/2026-07-v2.pdf")).toBe(true);
    const v = await versoesDoMes(env.DB, "2026-07");
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ versao: 1, motivo: "receita na categoria errada", pdf: true });
    const aud = banco.sqlite.prepare("SELECT antes FROM auditoria WHERE acao = 'REABRIR_MES'").get() as { antes: string };
    expect(JSON.parse(aud.antes)).toMatchObject({ competencia: "2026-07", versao: 1, saldos: expect.any(Array) });
  });

  it("cascata: reabrir maio (sem semestre gerado) reabre junho e julho", async () => {
    const { env, u, banco } = cenario();
    await fecharOk(env, "2026-05", u);
    await fecharOk(env, "2026-06", u);
    // Reabre o semestre para destravar e fecha julho.
    await reabrirSemestre(env.DB, "2026-1", "ajuste no semestre", u);
    await fecharOk(env, "2026-07", u);
    expect(await reabrirMes(env.DB, "2026-05", "erro em maio", u)).toEqual({ ok: true, meses: ["2026-07", "2026-06", "2026-05"] });
    const abertos = banco.sqlite.prepare("SELECT ano_mes FROM competencia WHERE status = 'ABERTA' ORDER BY ano_mes").all();
    expect(abertos).toEqual([{ ano_mes: "2026-05" }, { ano_mes: "2026-06" }, { ano_mes: "2026-07" }]);
    // Só fecha em sequência: junho não fecha antes de maio.
    expect(await fecharMes(env, "2026-06", 0, u)).toMatchObject({ ok: false });
    expect((await mesesDoSistema(env.DB)).find((m) => m.competencia === "2026-05")?.status).toBe("ABERTA");
  });

  it("refechar com outro saldo da aplicação corrige o rendimento uma vez só", async () => {
    const { env, u, banco } = cenario();
    await fecharOk(env, "2026-05", u, 1_000); // rendimento de R$ 10,00
    await reabrirMes(env.DB, "2026-05", "saldo da aplicação errado", u);
    await fecharOk(env, "2026-05", u, 1_500); // saldo certo: rendimento passa a R$ 15,00
    const fundo = banco.sqlite
      .prepare("SELECT COALESCE(SUM(valor_centavos), 0) AS s FROM lancamento WHERE conta_id = 2")
      .get() as { s: number };
    expect(fundo.s).toBe(1_500);
    const ativos = banco.sqlite
      .prepare(
        `SELECT valor_centavos AS v FROM lancamento l WHERE conta_id = 2 AND origem = 'SISTEMA' AND estorno_de_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)`,
      )
      .all();
    expect(ativos).toEqual([{ v: 1_500 }]);
  });

  it("morador: vê a versão publicada com 'em correção' até republicar; depois 'Corrigida em'", async () => {
    const { env, u, banco } = cenario();
    await fecharOk(env, "2026-05", u);
    await publicarAte(env.DB, "2026-05", u);
    await reabrirMes(env.DB, "2026-05", "despesa duplicada", u);

    const [corr] = await correcoesPublicas(env.DB);
    expect(corr).toMatchObject({ competencia: "2026-05", situacao: "EM_CORRECAO", motivo: "despesa duplicada" });
    let html = await (await pedirComo(banco, env.ARQUIVOS, "m@teste.invalid", "/morador/prestacao")).text();
    expect(html).toContain("Em correção");
    expect(html).toContain("despesa duplicada");
    const pdfPublicado = await pedirComo(banco, env.ARQUIVOS, "m@teste.invalid", `/morador/prestacao/2026-05/versao/${corr!.versaoId}/pdf`);
    expect(pdfPublicado.status).toBe(200);
    expect(pdfPublicado.headers.get("Content-Type")).toBe("application/pdf");
    // Mês em correção não tem os números ao vivo nem o PDF atual para o morador.
    expect((await pedirComo(banco, env.ARQUIVOS, "m@teste.invalid", "/morador/prestacao/2026-05/pdf")).status).toBe(404);

    // Refechado mas não republicado: continua "em correção".
    await fecharOk(env, "2026-05", u);
    html = await (await pedirComo(banco, env.ARQUIVOS, "m@teste.invalid", "/morador/prestacao")).text();
    expect(html).toContain("Em correção");

    await publicarAte(env.DB, "2026-05", u);
    const [depois] = await correcoesPublicas(env.DB);
    expect(depois).toMatchObject({ situacao: "CORRIGIDA", motivo: "despesa duplicada" });
    html = await (await pedirComo(banco, env.ARQUIVOS, "m@teste.invalid", "/morador/prestacao")).text();
    expect(html).toContain("Corrigida em");
    expect(html).not.toContain("Em correção");
  });

  it("morador não baixa versão anterior que nunca foi publicada", async () => {
    const { env, u, banco } = cenario();
    await fecharOk(env, "2026-05", u);
    await reabrirMes(env.DB, "2026-05", "ajuste antes de publicar", u);
    const id = (banco.sqlite.prepare("SELECT id FROM reabertura").get() as { id: number }).id;
    expect((await pedirComo(banco, env.ARQUIVOS, "m@teste.invalid", `/morador/prestacao/2026-05/versao/${id}/pdf`)).status).toBe(404);
    expect((await pedirComo(banco, env.ARQUIVOS, "s@teste.invalid", `/sindico/fechamento/2026-05/versao/${id}/pdf`)).status).toBe(200);
    expect(await correcoesPublicas(env.DB)).toEqual([]);
  });

  it("gerar o semestre de novo sem reabrir continua recusado", async () => {
    const { env, u } = cenario();
    await fecharOk(env, "2026-05", u);
    await fecharOk(env, "2026-06", u);
    expect(await gerarSemestral(env, "2026-1", u)).toMatchObject({ ok: false });
  });
});

describe("reabertura: telas do síndico (#67)", () => {
  it("mês fechado mostra 'Reabrir'; o POST reabre e o mês aberto mostra o aviso e a versão anterior", async () => {
    const { env, u, banco } = cenario();
    await fecharOk(env, "2026-05", u);
    const como = (caminho: string, init?: RequestInit) => {
      const e = { DB: banco.db, ARQUIVOS: env.ARQUIVOS, AMBIENTE: "local", EMAIL_DEV: "s@teste.invalid", ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" };
      const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;
      return app.fetch(new Request(`http://local.test${caminho}`, init), e as never, ctx);
    };
    let html = await (await como("/sindico/fechamento?mes=2026-05")).text();
    expect(html).toContain("Reabrir para correção");

    const form = (campos: Record<string, string>): RequestInit => ({
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "http://local.test" },
      body: new URLSearchParams(campos).toString(),
      redirect: "manual",
    });
    const semConfirmar = await como("/sindico/fechamento/2026-05/reabrir", form({ motivo: "erro de categoria" }));
    expect(decodeURIComponent(semConfirmar.headers.get("Location") ?? "")).toContain("Confirme a reabertura");
    const ok = await como("/sindico/fechamento/2026-05/reabrir", form({ motivo: "erro de categoria", confirmo: "1" }));
    expect(ok.status).toBe(303);
    expect(decodeURIComponent(ok.headers.get("Location") ?? "")).toContain("reaberto para correção");

    html = await (await como("/sindico/fechamento?mes=2026-05")).text();
    expect(html).toContain("Mês reaberto em");
    expect(html).toContain("erro de categoria");
    expect(html).toContain("Versões anteriores");
  });

  it("#75: navega entre os meses (inclusive os fechados, para reabrir)", async () => {
    const { env, u, banco } = cenario();
    await fecharOk(env, "2026-05", u);
    await fecharOk(env, "2026-06", u);
    const tela = async (caminho: string) => (await pedirComo(banco, env.ARQUIVOS, "s@teste.invalid", caminho)).text();

    // Padrão: próximo a fechar (julho), com setas para junho e agosto.
    let html = await tela("/sindico/fechamento");
    expect(html).toMatch(/href="\/sindico\/fechamento\?mes=2026-06" aria-label="Mês anterior"/);
    expect(html).toMatch(/href="\/sindico\/fechamento\?mes=2026-08" aria-label="Próximo mês"/);
    // Seletor com a situação e "Ver / reabrir" em cada mês fechado.
    expect(html).toMatch(/<option value="2026-05"[^>]*>[^<]*fechado<\/option>/);
    expect(html).toMatch(/<option value="2026-07" selected[^>]*>[^<]*aberto<\/option>/);
    expect(html.match(/>Ver \/ reabrir</g)).toHaveLength(2);

    // Primeiro mês: sem seta para trás; mês fechado mostra a reabertura e não se lista como "Ver / reabrir".
    html = await tela("/sindico/fechamento?mes=2026-05");
    expect(html).not.toContain('aria-label="Mês anterior"');
    expect(html).toContain("Reabrir para correção");
    expect(html.match(/>Ver \/ reabrir</g)).toHaveLength(1);

    // Mês atual: sem seta para frente. Mês fora do sistema: cai no próximo a fechar.
    html = await tela(`/sindico/fechamento?mes=${competenciaAtual()}`);
    expect(html).not.toContain('aria-label="Próximo mês"');
    html = await tela("/sindico/fechamento?mes=2099-01");
    expect(html).toMatch(/<option value="2026-07" selected/);

    // Reaberto aparece como tal no seletor (junho fechou o 1º semestre; julho reabre).
    await fecharOk(env, "2026-07", u);
    expect(await reabrirMes(banco.db, "2026-07", "erro de categoria", u)).toMatchObject({ ok: true });
    html = await tela("/sindico/fechamento?mes=2026-07");
    expect(html).toMatch(/<option value="2026-07" selected[^>]*>[^<]*reaberto<\/option>/);
  });
});
