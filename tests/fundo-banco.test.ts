import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importarExtrato, importarPosicao, lerArquivo } from "../src/dados/extrato";
import { informarPosicao, saldoFundoEmTela, saldoSugeridoNoFechamento } from "../src/dados/fundo";
import { d1DeTeste, lancar, sindico } from "./apoio/d1";
import { pedir } from "./apoio/app";
import { competenciaAtual } from "../src/domain/calendario";

const r2 = { put: async () => null, get: async () => null } as unknown as R2Bucket;
const bytes = (t: string) => new TextEncoder().encode(t).buffer as ArrayBuffer;

describe("fundo de reserva no banco (#57)", () => {
  it("card: fechamento do mês anterior; antes de fechar, prévia com aplicações e resgates", async () => {
    const { db, sqlite } = d1DeTeste();
    lancar(sqlite, { conta: 2, data: "2026-10-05", tipo: "MOVIMENTACAO", categoria: "Aplicação / resgate do fundo de reserva", valor: 1_000_000 });
    sqlite.prepare("INSERT INTO competencia (ano_mes, status) VALUES ('2026-10', 'FECHADA')").run();
    sqlite.prepare("INSERT INTO saldo_fechamento (competencia, conta_id, saldo) VALUES ('2026-10', 2, 1_004_000)").run();
    lancar(sqlite, { conta: 2, data: "2026-11-12", tipo: "MOVIMENTACAO", categoria: "Aplicação / resgate do fundo de reserva", valor: 30_000 });
    lancar(sqlite, { conta: 2, data: "2026-12-01", tipo: "MOVIMENTACAO", categoria: "Aplicação / resgate do fundo de reserva", valor: 99_000 });

    expect(await saldoFundoEmTela(db, "2026-11-20")).toMatchObject({ data: "2026-10-31", valor: 1_004_000, previa: false });
    expect(await saldoFundoEmTela(db, "2026-12-02")).toMatchObject({ data: "2026-11-30", valor: 1_034_000, previa: true, semRendimentoDesde: "2026-10-31" });
  });

  it("posição avulsa: não gera lançamento, grava auditoria e entra no card", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    await informarPosicao(db, { data: "2026-11-30", valor: 1_008_532, usuarioId: u });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM lancamento").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM auditoria WHERE acao = 'INFORMAR_SALDO_FUNDO'").get()).toEqual({ n: 1 });
    expect(await saldoFundoEmTela(db, "2026-12-02")).toMatchObject({ valor: 1_008_532, base: { origem: "AVULSA" }, semRendimentoDesde: undefined });
    expect(await saldoSugeridoNoFechamento(db, "2026-11")).toEqual({ valor: 1_008_532, origem: "AVULSA" });
  });

  it("importação do OFX com o saldo da aplicação atualiza o card e pré-preenche o fechamento", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const texto = readFileSync(join(__dirname, "fixtures", "nubank", "2025-01.ofx"), "utf-8").replace(
      "</BALLIST>",
      "<BAL><NAME>SALDO RDB</NAME><BALTYPE>DOLLAR</BALTYPE><VALUE>10012.34</VALUE><DTASOF>20250131000000[-3:BRT]</DTASOF></BAL></BALLIST>",
    );
    const lido = lerArquivo({ nome: "2025-01.ofx", bytes: bytes(texto) });
    if (!lido.ok || !("extrato" in lido)) throw new Error("não leu");
    const r = await importarExtrato({ DB: db, ARQUIVOS: r2 }, { nome: "2025-01.ofx", bytes: bytes(texto) }, lido.extrato, u);
    expect(r.ok).toBe(true);
    expect(sqlite.prepare("SELECT data, valor_centavos AS valor, origem, importacao_id IS NOT NULL AS ligada FROM posicao_aplicacao").all()).toEqual([
      { data: "2025-01-31", valor: 1_001_234, origem: "EXTRATO", ligada: 1 },
    ]);
    expect(await saldoSugeridoNoFechamento(db, "2025-01")).toEqual({ valor: 1_001_234, origem: "EXTRATO" });
    expect(await saldoFundoEmTela(db, "2025-02-03")).toMatchObject({ valor: 1_001_234, base: { origem: "EXTRATO" } });
  });

  it("OFX atual (sem o saldo da aplicação): nada muda, o cálculo segue pelas aplicações e resgates", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const texto = readFileSync(join(__dirname, "fixtures", "nubank", "2025-01.ofx"), "utf-8");
    const lido = lerArquivo({ nome: "2025-01.ofx", bytes: bytes(texto) });
    if (!lido.ok || !("extrato" in lido)) throw new Error("não leu");
    await importarExtrato({ DB: db, ARQUIVOS: r2 }, { nome: "2025-01.ofx", bytes: bytes(texto) }, lido.extrato, u);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM posicao_aplicacao").get()).toEqual({ n: 0 });
  });

  it("arquivo só da aplicação (sem transações da corrente) grava a posição", async () => {
    const { db, sqlite } = d1DeTeste();
    const u = sindico(sqlite);
    const inv =
      "<OFX><INVSTMTMSGSRSV1><INVSTMTTRNRS><INVSTMTRS><DTASOF>20261130</DTASOF><INVPOSLIST><POSOTHER><INVPOS><MKTVAL>10085.32</MKTVAL></INVPOS></POSOTHER></INVPOSLIST></INVSTMTRS></INVSTMTTRNRS></INVSTMTMSGSRSV1></OFX>";
    const lido = lerArquivo({ nome: "rdb.ofx", bytes: bytes(inv) });
    expect(lido).toEqual({ ok: true, somentePosicao: { data: "2026-11-30", valor: 1_008_532 } });
    if (!lido.ok || !("somentePosicao" in lido)) throw new Error("não leu");
    await importarPosicao(db, "rdb.ofx", lido.somentePosicao, u);
    expect(await saldoFundoEmTela(db, "2026-12-02")).toMatchObject({ valor: 1_008_532, base: { origem: "EXTRATO" } });
  });
});

describe("card do fundo na tela do morador (#64)", () => {
  // As rotas usam a data de hoje em Brasília (hojeEmBrasilia): os meses do cenário ficam sempre no passado.
  // Usar o mesmo relógio evita falha entre 21h e 23h59 do último dia do mês (UTC já no mês seguinte).
  const hoje = competenciaAtual();
  const mes = (n: number) => {
    const [a, m] = hoje.split("-").map(Number) as [number, number];
    const d = new Date(Date.UTC(a, m - 1 - n, 1));
    return d.toISOString().slice(0, 7);
  };
  const ultimoDia = (c: string) => {
    const [a, m] = c.split("-").map(Number) as [number, number];
    return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
  };

  it("morador: só o mês publicado; avulsa escondida; síndico continua com a prévia", async () => {
    const banco = d1DeTeste();
    const { db, sqlite } = banco;
    const u = sindico(sqlite, 2, "s@teste.invalid");
    sqlite.prepare("INSERT INTO usuario (email, nome, perfil, unidade_id) VALUES ('m@teste.invalid', 'M', 'MORADOR', 4)").run();
    const [pub, fechadoNaoPub] = [mes(3), mes(2)];

    let html = await (await pedir(banco, "m@teste.invalid", "/morador")).text();
    expect(html).not.toContain("Fundo de reserva em");

    sqlite.prepare("INSERT INTO competencia (ano_mes, status, publicada_em) VALUES (?1, 'FECHADA', datetime('now'))").run(pub);
    sqlite.prepare("INSERT INTO saldo_fechamento (competencia, conta_id, saldo) VALUES (?1, 2, 1000000)").run(pub);
    sqlite.prepare("INSERT INTO competencia (ano_mes, status) VALUES (?1, 'FECHADA')").run(fechadoNaoPub);
    sqlite.prepare("INSERT INTO saldo_fechamento (competencia, conta_id, saldo) VALUES (?1, 2, 1004000)").run(fechadoNaoPub);
    await informarPosicao(db, { data: ultimoDia(mes(1)), valor: 1_009_999, usuarioId: u });

    html = await (await pedir(banco, "m@teste.invalid", "/morador")).text();
    expect(html).toContain("R$ 10.000,00");
    expect(html).not.toContain("R$ 10.040,00");
    expect(html).not.toContain("R$ 10.099,99");
    expect(html).not.toContain("prévia");
    expect(html).not.toContain("sem o rendimento");

    const previa = await (await pedir(banco, "s@teste.invalid", "/morador?casa=4")).text();
    expect(previa).toContain("R$ 10.000,00");
    expect(previa).not.toContain("R$ 10.099,99");

    const painel = await (await pedir(banco, "s@teste.invalid", "/sindico")).text();
    expect(painel).toContain("R$ 10.099,99");
  });
});
