import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lerOfx, paresDeEstorno } from "../src/domain/ofx";
import { lerPix } from "../src/domain/pix";
import type { Classificacao } from "../src/domain/classificacao";
import { conflitoPagador } from "../src/domain/cadastro";
import {
  casaDoPagador,
  chaveDoMemo,
  classificacaoAutomatica,
  favorecido,
  pagadorAprendido,
  regraAprendida,
  sugerir,
  type ContextoSugestao,
} from "../src/domain/sugestao";

const vazio = (): ContextoSugestao => ({ pagadores: [], regras: [], debitosEmConta: [] });

describe("favorecido", () => {
  it("extrai de Pix enviado, boleto, débito automático e compra no débito", () => {
    expect(favorecido("Transferência enviada pelo Pix - Fulano Sá - •••.111.222-•• - BANCO X")).toEqual({ nome: "FULANO SA", documento: "•••.111.222-••" });
    expect(favorecido("Pagamento de boleto efetuado - SABESP SAO PAULO")).toEqual({ nome: "SABESP SAO PAULO", documento: null });
    expect(favorecido("Débito automático - ENEL SP")).toEqual({ nome: "ENEL SP", documento: null });
    expect(favorecido("Compra no débito - COOP DOM PEDRO I")).toEqual({ nome: "COOP DOM PEDRO I", documento: null });
    expect(favorecido("Débito em conta")).toBeUndefined();
    expect(favorecido("Transferência recebida pelo Pix - Fulano - •••.111.222-••")).toBeUndefined();
  });
});

describe("aprendizado com classificação manual", () => {
  it("movimento sem contraparte é lembrado pelo texto, sem números", () => {
    const c = { tipo: "DESPESA" as const, categoria: "Tarifas bancárias e anuidade do cartão", descricao: "Tarifa bancária" };
    const r = regraAprendida("Tarifa de manutenção 11/2026", c, "Tarifa bancária")!;
    expect(r).toEqual({ nome: chaveDoMemo("Tarifa de manutenção"), documento: null, tipo: "DESPESA", categoria: c.categoria, descricao: "Tarifa bancária" });
    const ctx = { ...vazio(), regras: [r] };
    expect(sugerir({ memo: "Tarifa de manutenção 12/2026", valor: -1990, data: "2026-12-05" }, ctx)).toMatchObject({ classificacao: c });
    expect(classificacaoAutomatica(sugerir({ memo: "Tarifa de manutenção 12/2026", valor: -1990, data: "2026-12-05" }, ctx))).toEqual(c);
  });

  it("Pix recebido de quem não é pagador de casa é lembrado pelo remetente", () => {
    const memo = "Transferência recebida pelo Pix - EMPRESA X LTDA - 12.345.678/0001-90 - BANCO Y";
    const c = { tipo: "RECEITA" as const, categoria: "Outras receitas", descricao: "Aluguel do salão" };
    const r = regraAprendida(memo, c, "Aluguel do salão")!;
    expect(r.nome).toBe("EMPRESA X LTDA");
    expect(sugerir({ memo, valor: 30000, data: "2026-12-10" }, { ...vazio(), regras: [r] })?.classificacao).toEqual(c);
  });

  it("débito em conta não vira regra de texto (aprende pelo valor)", () => {
    expect(regraAprendida("Débito em conta", { tipo: "DESPESA", categoria: "Água (áreas comuns)", descricao: "Água" }, "Água")).toBeUndefined();
  });

  it("só classifica sozinho o que não é 'confira'", () => {
    expect(classificacaoAutomatica(undefined)).toBeUndefined();
    expect(classificacaoAutomatica({ motivo: "aviso" })).toBeUndefined();
    expect(classificacaoAutomatica({ classificacao: { tipo: "CONTRIBUICAO", unidadeId: 1 }, motivo: "x", conferir: true })).toBeUndefined();
    expect(classificacaoAutomatica({ classificacao: { tipo: "CONTRIBUICAO", unidadeId: 1 }, motivo: "x" })).toEqual({ tipo: "CONTRIBUICAO", unidadeId: 1 });
  });
});

describe("casa do pagador", () => {
  const pagadores = [
    { unidadeId: 1, nome: "FULANO", documento: "•••.111.222-••" },
    { unidadeId: 2, nome: "BELTRANA", documento: null },
  ];
  it("documento primeiro, mesmo com outro nome; depois nome", () => {
    expect(casaDoPagador("FULANO DE TAL", "•••.111.222-••", pagadores)).toBe(1);
    expect(casaDoPagador("BELTRANA", "•••.555.666-••", pagadores)).toBe(2);
    expect(casaDoPagador("FULANO", "•••.999.999-••", pagadores)).toBeUndefined();
    expect(casaDoPagador("NINGUEM", null, pagadores)).toBeUndefined();
  });
});

describe("sugestões pontuais", () => {
  it("contribuição de pagador cadastrado, mas não para valor alto", () => {
    const ctx = { ...vazio(), pagadores: [{ unidadeId: 4, nome: "FULANO", documento: "•••.111.222-••" }] };
    const memo = "Transferência recebida pelo Pix - FULANO - •••.111.222-•• - BANCO X (0001) Agência: 1 Conta: 2";
    expect(sugerir({ memo, valor: 12000, data: "2026-06-05" }, ctx)?.classificacao).toEqual({ tipo: "CONTRIBUICAO", unidadeId: 4 });
    const alto = sugerir({ memo, valor: 1405637, data: "2025-01-03" }, ctx);
    expect(alto?.classificacao).toBeUndefined();
    expect(alto?.motivo).toMatch(/valor alto/);
  });

  it("Pix enviado a pagador de uma casa vira aviso de reembolso, sem sugestão", () => {
    const ctx = { ...vazio(), pagadores: [{ unidadeId: 8, nome: "FULANO", documento: null }] };
    const s = sugerir({ memo: "Transferência enviada pelo Pix - FULANO (Transferência enviada)", valor: -18000, data: "2026-06-10" }, ctx);
    expect(s).toEqual({ motivo: expect.stringMatching(/reembolso/) });
  });

  it("Pix enviado a pagador com reembolso em aberto vira pagamento de reembolso", () => {
    const ctx = {
      ...vazio(),
      pagadores: [{ unidadeId: 8, nome: "FULANO", documento: null }],
      reembolsosAbertos: [{ id: 1, unidadeId: 8, data: "2026-06-01", saldo: 18000 }],
    };
    const memo = "Transferência enviada pelo Pix - FULANO (Transferência enviada)";
    expect(sugerir({ memo, valor: -18000, data: "2026-06-17" }, ctx)).toEqual({
      classificacao: { tipo: "REEMBOLSO", unidadeId: 8 },
      motivo: expect.stringMatching(/Casa 8/),
    });
    expect(sugerir({ memo, valor: -10000, data: "2026-06-17" }, ctx)).toMatchObject({ conferir: true, classificacao: { tipo: "REEMBOLSO" } });
    expect(sugerir({ memo, valor: -20000, data: "2026-06-17" }, ctx)?.classificacao).toBeUndefined();
  });

  it("padrões fixos e concessionárias", () => {
    expect(sugerir({ memo: "Pagamento de fatura", valor: -26244, data: "2026-02-05" }, vazio())?.classificacao).toMatchObject({ tipo: "MOVIMENTACAO", categoria: "Pagamento da fatura do cartão" });
    expect(sugerir({ memo: "Aplicação RDB", valor: -1000000, data: "2025-01-27" }, vazio())?.classificacao).toMatchObject({ categoria: "Aplicação / resgate do fundo de reserva" });
    expect(sugerir({ memo: "Débito automático - SABESP", valor: -8124, data: "2026-07-07" }, vazio())?.classificacao).toMatchObject({ categoria: "Água (áreas comuns)" });
    expect(sugerir({ memo: "Pagamento de boleto efetuado - AES ELETROPAULO", valor: -7863, data: "2025-02-24" }, vazio())?.classificacao).toMatchObject({ categoria: "Energia (áreas comuns)" });
  });

  it("débito em conta: mesmo valor já classificado vence a regra do dia", () => {
    const ctx = { ...vazio(), debitosEmConta: [{ valor: -9504, categoria: "Água (áreas comuns)", descricao: "Água" }] };
    expect(sugerir({ memo: "Débito em conta", valor: -9504, data: "2025-06-27" }, ctx)).toMatchObject({ classificacao: { categoria: "Água (áreas comuns)" } });
    expect(sugerir({ memo: "Débito em conta", valor: -9504, data: "2025-06-27" }, ctx)?.conferir).toBeUndefined();
    expect(sugerir({ memo: "Débito em conta", valor: -9000, data: "2025-06-27" }, ctx)?.classificacao).toMatchObject({ categoria: "Energia (áreas comuns)" });
    expect(sugerir({ memo: "Débito em conta", valor: -9000, data: "2025-06-05" }, ctx)).toMatchObject({ conferir: true, classificacao: { categoria: "Água (áreas comuns)" } });
  });

  it("regra aprendida: nome primeiro; documento só se não for ambíguo", () => {
    const ctx = {
      ...vazio(),
      regras: [
        { nome: "PRESTADOR A", documento: "•••.000.999-••", tipo: "DESPESA" as const, categoria: "Limpeza", descricao: "Limpeza" },
        { nome: "PRESTADOR B", documento: "•••.000.999-••", tipo: "DESPESA" as const, categoria: "Jardinagem", descricao: "Jardim" },
      ],
    };
    const pix = (n: string) => `Transferência enviada pelo Pix - ${n} - •••.000.999-•• - BANCO X`;
    expect(sugerir({ memo: pix("PRESTADOR A"), valor: -17500, data: "2026-06-01" }, ctx)?.classificacao).toMatchObject({ categoria: "Limpeza" });
    // documento igual com outro nome: ambíguo aqui (dois prestadores com o mesmo documento) → nada
    expect(sugerir({ memo: pix("PRESTADOR NOVO"), valor: -17500, data: "2026-06-01" }, ctx)).toBeUndefined();
    // com um só prestador naquele documento, sugere, mas como "confira"
    const um = { ...ctx, regras: ctx.regras.slice(0, 1) };
    expect(sugerir({ memo: pix("PRESTADOR A LTDA"), valor: -17500, data: "2026-06-01" }, um)).toMatchObject({ conferir: true, classificacao: { categoria: "Limpeza" } });
    // despesa não é sugerida para crédito
    expect(sugerir({ memo: pix("PRESTADOR A"), valor: 17500, data: "2026-06-01" }, ctx)).toBeUndefined();
  });
});

/**
 * Reprodução da carga do histórico com os 23 extratos anonimizados: o síndico começa sem pagadores
 * nem regras, confirma toda sugestão e classifica à mão só o que não tiver sugestão.
 */
describe("carga do histórico com os 23 extratos", () => {
  const pasta = join(__dirname, "fixtures", "nubank");
  const extratos = readdirSync(pasta).filter((f) => f.endsWith(".ofx")).sort().map((f) => lerOfx(readFileSync(join(pasta, f), "utf-8")));
  const APORTE = "6777c90e-f02f-499d-b0ef-d70fd5cc21a7";

  /** O que o síndico escolheria (gabarito do teste). */
  function verdade(memo: string, fitid: string): Classificacao | "REEMBOLSO" | "DEBITO_EM_CONTA" {
    if (fitid === APORTE) return { tipo: "MOVIMENTACAO", categoria: "Saldo transferido da conta anterior", descricao: "Saldo da conta anterior" };
    const pix = lerPix(memo);
    const casa = pix && /MORADOR CASA (\d)/.exec(pix.nome)?.[1];
    if (pix?.direcao === "recebido" && casa) return { tipo: "CONTRIBUICAO", unidadeId: Number(casa) };
    if (pix?.direcao === "enviado" && casa) return "REEMBOLSO";
    if (memo === "Débito em conta") return "DEBITO_EM_CONTA";
    if (/SABESP/.test(memo)) return { tipo: "DESPESA", categoria: "Água (áreas comuns)", descricao: "Conta de água" };
    if (/ENEL|ELETROPAULO/.test(memo)) return { tipo: "DESPESA", categoria: "Energia (áreas comuns)", descricao: "Conta de energia" };
    if (/PRESTADOR A/.test(memo)) return { tipo: "DESPESA", categoria: "Limpeza", descricao: "Limpeza das áreas comuns" };
    if (/PRESTADOR/.test(memo)) return { tipo: "DESPESA", categoria: "Manutenção e reparos", descricao: "Manutenção" };
    if (/^Compra no débito/.test(memo)) return { tipo: "DESPESA", categoria: "Material de consumo", descricao: "Material de consumo" };
    if (memo === "Pagamento de fatura") return { tipo: "MOVIMENTACAO", categoria: "Pagamento da fatura do cartão", descricao: "Pagamento da fatura do cartão" };
    if (memo === "Aplicação RDB") return { tipo: "MOVIMENTACAO", categoria: "Aplicação / resgate do fundo de reserva", descricao: "Aplicação no fundo de reserva" };
    throw new Error(`Sem gabarito: ${memo}`);
  }

  it("acerta todas as sugestões e deixa pouca coisa para classificar à mão", () => {
    const ctx = vazio();
    let sugeridas = 0;
    let manuais = 0;
    let avisosReembolso = 0;
    let conferidas = 0;
    const erradas: string[] = [];

    for (const e of extratos) {
      const estornos = paresDeEstorno(e.transacoes);
      for (const t of e.transacoes) {
        if (estornos.has(t.fitid)) continue;
        const certo = verdade(t.memo, t.fitid);
        const s = sugerir(t, ctx);

        if (certo === "REEMBOLSO") {
          if (s && !s.classificacao && /reembolso/.test(s.motivo)) avisosReembolso++;
          else erradas.push(`reembolso sem aviso: ${t.memo}`);
          continue;
        }
        let escolhida: Classificacao;
        if (s?.classificacao && s.conferir) {
          // o síndico confere: aceita se estiver certo, corrige se não
          conferidas++;
          escolhida = certo === "DEBITO_EM_CONTA" ? s.classificacao : certo;
        } else if (s?.classificacao) {
          sugeridas++;
          if (certo !== "DEBITO_EM_CONTA" && JSON.stringify(s.classificacao) !== JSON.stringify(certo)) {
            erradas.push(`${t.data} ${t.memo}: ${JSON.stringify(s.classificacao)}`);
          }
          escolhida = s.classificacao;
        } else {
          manuais++;
          if (certo === "DEBITO_EM_CONTA") throw new Error("débito em conta sempre tem sugestão");
          escolhida = certo;
        }
        // aprendizado, igual ao que o sistema grava
        const p = pagadorAprendido(t.memo, escolhida);
        if (p && !conflitoPagador(p.unidadeId, p, ctx.pagadores)) ctx.pagadores.push(p);
        const desc = "descricao" in escolhida ? escolhida.descricao : "";
        const r = regraAprendida(t.memo, escolhida, desc);
        if (r) ctx.regras.push(r);
        if (t.memo === "Débito em conta" && escolhida.tipo === "DESPESA") {
          ctx.debitosEmConta.push({ valor: t.valor, categoria: escolhida.categoria, descricao: escolhida.descricao });
        }
      }
    }

    expect(erradas).toEqual([]);
    expect(avisosReembolso).toBe(1);
    // à mão: 1º Pix de cada uma das 9 casas, aporte inicial, 1ª vez de cada prestador/estabelecimento
    console.info({ sugeridas, conferidas, manuais, avisosReembolso });
    expect(manuais + conferidas).toBeLessThanOrEqual(45);
    expect(sugeridas).toBeGreaterThanOrEqual(230);
    expect(ctx.pagadores.map((p) => p.unidadeId).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});
