import { Hono } from "hono";
import { raw } from "hono/html";
import type { Ambiente } from "../types";
import { Layout } from "../web/layout";
import { formatarBRL } from "../domain/dinheiro";
import { competenciaAtual, formatarData, hojeEmBrasilia, nomeDaCompetencia } from "../domain/calendario";
import { lerUnidade } from "../domain/cadastro";
import { faixasDeMeses } from "../domain/pendencias";
import { garantirContribuicoes } from "../dados/contribuicoes";
import { historicoDaCasa, pendencias } from "../dados/pendencias";

/** Relatório de pendências (RN13): só o síndico; cada casa recebe só o próprio extrato. */
export const pendenciasRotas = new Hono<Ambiente>();

const IMPRESSAO = `
  @media print {
    nav.menu, .nao-imprimir { display: none !important; }
    body { background: #fff; }
    main { padding: 0; max-width: none; }
    .cartao { border: 1px solid #ccc; break-inside: avoid; }
  }`;

function BotaoImprimir() {
  return (
    <button class="botao secundario nao-imprimir" type="button" onclick="window.print()">
      Imprimir / salvar PDF
    </button>
  );
}

function textoAcerto(v: number) {
  if (v > 0) return `${formatarBRL(v)} a pagar`;
  if (v < 0) return `${formatarBRL(-v)} a receber do condomínio`;
  return "Em dia";
}

pendenciasRotas.get("/", async (c) => {
  const ate = competenciaAtual();
  await garantirContribuicoes(c.env.DB, ate);
  const lista = await pendencias(c.env.DB, ate);
  const total = lista.reduce((s, p) => s + Math.max(0, p.aAcertar), 0);
  return c.html(
    <Layout titulo="Pendências por casa" aba="cobrancas">
      <style>{raw(IMPRESSAO)}</style>
      <a class="voltar nao-imprimir" href="/sindico/cobrancas">‹ Cobranças</a>
      <header class="topo">
        <div>
          <span class="sub">Residencial Chuí · uso do síndico</span>
          <h1>Pendências por casa</h1>
        </div>
        <BotaoImprimir />
      </header>
      <span class="sub">
        Até {nomeDaCompetencia(ate).toLowerCase()} · emitido em {formatarData(hojeEmBrasilia())} · total a receber{" "}
        {formatarBRL(total)}
      </span>
      <div class="aviso info nao-imprimir">
        Este relatório identifica as casas: não compartilhe com os moradores. Entregue a cada casa só o extrato dela.
      </div>
      <div class="lista">
        {lista.map((p) => (
          <section class="cartao">
            <div class="cab">
              <h2>Casa {p.unidadeId}</h2>
              <span class={p.aAcertar > 0 ? "sub atencao" : "sub receita"}>{textoAcerto(p.aAcertar)}</span>
            </div>
            {p.meses.length > 0 && (
              <span class="sub">
                {p.meses.length} {p.meses.length === 1 ? "mês" : "meses"} em aberto ({formatarBRL(p.emAberto)}):{" "}
                {faixasDeMeses(p.meses.map((m) => m.competencia))}
              </span>
            )}
            {p.aReembolsar > 0 && <span class="sub">Reembolso a receber/abater: {formatarBRL(p.aReembolsar)}</span>}
            {p.credito > 0 && <span class="sub">Crédito sem baixa: {formatarBRL(p.credito)}</span>}
            <a class="acao nao-imprimir" href={`/sindico/pendencias/casa/${p.unidadeId}`}>
              Extrato da Casa {p.unidadeId} para entregar ›
            </a>
          </section>
        ))}
      </div>
    </Layout>,
  );
});

pendenciasRotas.get("/casa/:id", async (c) => {
  const id = lerUnidade(c.req.param("id"));
  if (!id) return c.notFound();
  const ate = competenciaAtual();
  await garantirContribuicoes(c.env.DB, ate);
  const [[p], historico] = await Promise.all([pendencias(c.env.DB, ate, id), historicoDaCasa(c.env.DB, id, ate)]);
  const pend = p!;
  const chavePix = c.env.CHAVE_PIX;

  return c.html(
    <Layout titulo={`Extrato da Casa ${id}`}>
      <style>{raw(IMPRESSAO)}</style>
      <a class="voltar nao-imprimir" href="/sindico/pendencias">‹ Pendências</a>
      <header class="topo">
        <div>
          <span class="sub">Residencial Chuí · contribuições do condomínio</span>
          <h1>Extrato da Casa {id}</h1>
        </div>
        <BotaoImprimir />
      </header>
      <span class="sub">
        De {nomeDaCompetencia(historico[0]?.competencia ?? ate).toLowerCase()} a {nomeDaCompetencia(ate).toLowerCase()} · emitido em{" "}
        {formatarData(hojeEmBrasilia())}
      </span>

      <section class="destaque">
        <span class="rot">Situação</span>
        <span class="valor">{textoAcerto(pend.aAcertar)}</span>
        {pend.meses.length > 0 && (
          <span class="pequeno">
            {pend.meses.length} {pend.meses.length === 1 ? "mês" : "meses"} em aberto: {faixasDeMeses(pend.meses.map((m) => m.competencia))}
          </span>
        )}
      </section>

      {(pend.aReembolsar > 0 || pend.credito > 0) && (
        <section class="cartao">
          <div class="linha"><span>Meses em aberto</span><span class="valor">{formatarBRL(pend.emAberto)}</span></div>
          {pend.aReembolsar > 0 && (
            <div class="linha"><span>Reembolso que o condomínio deve à casa</span><span class="valor receita">− {formatarBRL(pend.aReembolsar)}</span></div>
          )}
          {pend.credito > 0 && (
            <div class="linha"><span>Crédito da casa (pago a mais)</span><span class="valor receita">− {formatarBRL(pend.credito)}</span></div>
          )}
          <div class="linha"><strong>A acertar</strong><strong>{textoAcerto(pend.aAcertar)}</strong></div>
        </section>
      )}

      {pend.aAcertar > 0 && (
        <section class="cartao">
          <h2>Como acertar</h2>
          <span class="sub">
            Transfira por Pix para a conta do condomínio{chavePix ? ` (chave ${chavePix})` : ""}. Não há multa nem juros: o
            pagamento quita os meses de referência, como se tivessem sido pagos em dia.
          </span>
        </section>
      )}

      <section class="cartao">
        <h2>Mês a mês</h2>
        {historico.map((m) => (
          <div class="linha">
            <div>
              <span class="titulo">{nomeDaCompetencia(m.competencia)}</span>
              <span class="pequeno">
                {m.status === "QUITADA"
                  ? `Pago${m.quitadaEm ? ` · ${formatarData(m.quitadaEm)}` : ""}${m.formas?.includes("reembolso") ? " · com reembolso" : ""}`
                  : "Em aberto"}
              </span>
            </div>
            <span class={`valor ${m.status === "QUITADA" ? "receita" : "atencao"}`}>{formatarBRL(m.valor)}</span>
          </div>
        ))}
      </section>
      <p class="pequeno">Documento da Casa {id}. Não contém informação de outras casas.</p>
    </Layout>,
  );
});
