import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dataDeReferencia, mesCurto, saldoDoFundo, saldoPublicadoDoFundo, ultimaPosicao, validarPosicaoAvulsa, type PosicaoFundo } from "../src/domain/fundo";
import { lerOfx, lerSaldoAplicacao } from "../src/domain/ofx";

const fech = (data: string, valor: number): PosicaoFundo => ({ data, valor, origem: "FECHAMENTO" });

describe("saldo do fundo de reserva em tela (#57)", () => {
  it("sempre o mês anterior: em 01/01/2027 mostra dez/2026; em 02/12/2026, 30/11/2026", () => {
    expect(dataDeReferencia("2027-01-01")).toBe("2026-12-31");
    expect(dataDeReferencia("2026-12-02")).toBe("2026-11-30");
    expect(dataDeReferencia("2026-03-31")).toBe("2026-02-28");
    expect(mesCurto("2026-11")).toBe("nov/2026");
  });

  it("mês anterior fechado: vale o saldo do fechamento, e o mês corrente não entra", () => {
    const s = saldoDoFundo({
      hoje: "2026-12-02",
      posicoes: [fech("2026-10-31", 1_000_000), fech("2026-11-30", 1_008_532)],
      movimentos: [{ data: "2026-12-01", valor: 50_000 }],
      mesFechado: true,
    });
    expect(s).toMatchObject({ data: "2026-11-30", competencia: "2026-11", valor: 1_008_532, previa: false, semRendimentoDesde: undefined });
    expect(s.base!.origem).toBe("FECHAMENTO");
  });

  it("prévia: última posição + aplicações − resgates até o fim do mês anterior, sem o rendimento desde a posição", () => {
    const s = saldoDoFundo({
      hoje: "2026-12-02",
      posicoes: [fech("2026-10-31", 1_000_000)],
      movimentos: [
        { data: "2026-10-15", valor: 99_999 }, // antes da posição: já está nela
        { data: "2026-11-10", valor: 200_000 }, // aplicação
        { data: "2026-11-20", valor: -50_000 }, // resgate
        { data: "2026-12-01", valor: 70_000 }, // mês corrente: fora
      ],
      mesFechado: false,
    });
    expect(s).toMatchObject({ valor: 1_150_000, previa: true, semRendimentoDesde: "2026-10-31" });
  });

  it("sem aplicações nem resgates depois da posição: o valor é a própria posição", () => {
    const s = saldoDoFundo({ hoje: "2026-12-02", posicoes: [{ data: "2026-11-15", valor: 1_004_000, origem: "AVULSA" }], movimentos: [], mesFechado: false });
    expect(s).toMatchObject({ valor: 1_004_000, semRendimentoDesde: "2026-11-15" });
  });

  it("a posição mais nova vence; posição avulsa do mês corrente só vale no mês seguinte", () => {
    const posicoes: PosicaoFundo[] = [
      fech("2026-10-31", 1_000_000),
      { data: "2026-11-20", valor: 1_006_000, origem: "EXTRATO" },
      { data: "2026-11-10", valor: 1_003_000, origem: "AVULSA" },
      { data: "2026-12-01", valor: 1_009_000, origem: "AVULSA" },
    ];
    expect(ultimaPosicao(posicoes, "2026-11-30")).toMatchObject({ data: "2026-11-20", origem: "EXTRATO" });
    expect(saldoDoFundo({ hoje: "2026-12-02", posicoes, movimentos: [], mesFechado: false }).valor).toBe(1_006_000);
    expect(saldoDoFundo({ hoje: "2027-01-02", posicoes, movimentos: [], mesFechado: false }).valor).toBe(1_009_000);
  });

  it("na mesma data vale o fechamento, depois o extrato do banco, depois a avulsa", () => {
    const d = "2026-11-30";
    expect(ultimaPosicao([{ data: d, valor: 1, origem: "AVULSA" }, { data: d, valor: 2, origem: "EXTRATO" }], d)!.valor).toBe(2);
    expect(ultimaPosicao([{ data: d, valor: 2, origem: "EXTRATO" }, fech(d, 3)], d)!.valor).toBe(3);
  });

  it("sem posição nenhuma: soma dos lançamentos da aplicação até a data", () => {
    const s = saldoDoFundo({ hoje: "2025-02-10", posicoes: [], movimentos: [{ data: "2025-01-06", valor: 1_000_000 }], mesFechado: false });
    expect(s).toMatchObject({ valor: 1_000_000, base: undefined, semRendimentoDesde: undefined, previa: true });
  });

  it("valida a posição avulsa", () => {
    expect(validarPosicaoAvulsa({ data: "2026-12-01", valor: 100, hoje: "2026-12-01" }).ok).toBe(true);
    expect(validarPosicaoAvulsa({ data: "2026-12-02", valor: 100, hoje: "2026-12-01" }).ok).toBe(false);
    expect(validarPosicaoAvulsa({ data: "2026-12-01", valor: undefined, hoje: "2026-12-01" }).ok).toBe(false);
  });
});

describe("saldo da aplicação no arquivo do banco (#57)", () => {
  const corrente = readFileSync(join(__dirname, "fixtures", "nubank", "2026-11.ofx"), "utf-8");

  it("OFX atual da conta corrente: não traz (o RENDIMENTO LIQUIDO não é o saldo da aplicação)", () => {
    expect(lerSaldoAplicacao(corrente)).toBeNull();
  });

  it("BAL com nome de aplicação (RDB/Caixinha) no BALLIST", () => {
    const comRdb = corrente.replace(
      "</BALLIST>",
      "<BAL><NAME>SALDO RDB</NAME><DESC>Saldo da Caixinha</DESC><BALTYPE>DOLLAR</BALTYPE><VALUE>10085.32</VALUE><DTASOF>20261130000000[-3:BRT]</DTASOF></BAL></BALLIST>",
    );
    expect(lerOfx(comRdb).saldoAplicacao).toEqual({ data: "2026-11-30", valor: 1_008_532 });
  });

  it("extrato de investimento (INVSTMTRS/INVPOS): soma das posições na data", () => {
    const inv = `OFXHEADER:100
<OFX><INVSTMTMSGSRSV1><INVSTMTTRNRS><INVSTMTRS><DTASOF>20261130000000[-3:BRT]</DTASOF><CURDEF>BRL</CURDEF>
<INVACCTFROM><BROKERID>nubank</BROKERID><ACCTID>RDB-1</ACCTID></INVACCTFROM>
<INVPOSLIST>
<POSOTHER><INVPOS><SECID><UNIQUEID>RDB1</UNIQUEID></SECID><HELDINACCT>CASH</HELDINACCT><POSTYPE>LONG</POSTYPE><UNITS>1</UNITS><UNITPRICE>8000.00</UNITPRICE><MKTVAL>8000.00</MKTVAL><DTPRICEASOF>20261130</DTPRICEASOF></INVPOS></POSOTHER>
<POSOTHER><INVPOS><SECID><UNIQUEID>RDB2</UNIQUEID></SECID><HELDINACCT>CASH</HELDINACCT><POSTYPE>LONG</POSTYPE><UNITS>1</UNITS><UNITPRICE>2085.32</UNITPRICE><MKTVAL>2085.32</MKTVAL><DTPRICEASOF>20261130</DTPRICEASOF></INVPOS></POSOTHER>
</INVPOSLIST></INVSTMTRS></INVSTMTTRNRS></INVSTMTMSGSRSV1></OFX>`;
    expect(lerSaldoAplicacao(inv)).toEqual({ data: "2026-11-30", valor: 1_008_532 });
  });
});

describe("morador vê só o mês publicado (#64)", () => {
  const fechamentos = [
    { competencia: "2026-09", saldo: 1_000_000 },
    { competencia: "2026-10", saldo: 1_004_000 },
  ];

  it("sem mês publicado: sem card", () => {
    expect(saldoPublicadoDoFundo({ hoje: "2026-12-02", publicados: [], fechamentos })).toBeUndefined();
  });

  it("mostra o saldo do fechamento do último publicado, sem prévia nem 'sem o rendimento'", () => {
    // out/2026 fechado e ainda não publicado: o morador continua vendo set/2026
    const s = saldoPublicadoDoFundo({ hoje: "2026-12-02", publicados: ["2026-09"], fechamentos });
    expect(s).toMatchObject({ data: "2026-09-30", competencia: "2026-09", valor: 1_000_000, previa: false, semRendimentoDesde: undefined, base: { origem: "FECHAMENTO" } });
    expect(saldoPublicadoDoFundo({ hoje: "2026-12-02", publicados: ["2026-09", "2026-10"], fechamentos })).toMatchObject({ competencia: "2026-10", valor: 1_004_000 });
  });

  it("mês publicado do mês corrente não entra (só até o mês anterior)", () => {
    expect(saldoPublicadoDoFundo({ hoje: "2026-10-15", publicados: ["2026-09", "2026-10"], fechamentos })).toMatchObject({ competencia: "2026-09" });
  });
});
