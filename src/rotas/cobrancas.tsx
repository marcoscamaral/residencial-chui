import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { formatarBRL } from "../domain/dinheiro";
import { competenciaAtual, formatarData, nomeDaCompetencia } from "../domain/calendario";
import { lerUnidade } from "../domain/cadastro";
import { mesVizinho } from "../domain/lancamentos";
import { garantirContribuicoes } from "../dados/contribuicoes";
import { reembolsosAbertos } from "../dados/reembolsos";
import {
  baixasDaCasa,
  confirmarAutomatica,
  creditosSemBaixa,
  desfazerBaixa,
  mesesDaCasa,
  previaAutomatica,
  registrarBaixa,
  situacaoDoMes,
} from "../dados/baixa";

/** Cobranças: situação das casas e baixa de contribuições (montado em /sindico/cobrancas). */
export const cobrancas = new Hono<Ambiente>();

const SOBRA_MINIMA_AVISO = 100;

const mesCurto = (c: string) => {
  const [a, m] = c.split("-");
  return `${["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"][Number(m) - 1]}/${a}`;
};

cobrancas.get("/", async (c) => {
  const atual = competenciaAtual();
  await garantirContribuicoes(c.env.DB, atual);
  const pedido = c.req.query("mes");
  const competencia = pedido && /^\d{4}-(0[1-9]|1[0-2])$/.test(pedido) ? pedido : atual;
  const [casas, todos] = await Promise.all([situacaoDoMes(c.env.DB, competencia), creditosSemBaixa(c.env.DB)]);
  // Centavos de sobra (ex.: Pix de R$ 360,06) ficam como crédito da casa sem acender o aviso.
  const creditos = todos.filter((k) => k.disponivel >= SOBRA_MINIMA_AVISO);
  const pagas = casas.filter((k) => k.status === "QUITADA").length;
  const aberto = casas.reduce((s, k) => s + Math.max(0, k.devido), 0);
  const pct = casas.length ? Math.round((pagas / casas.length) * 100) : 0;

  return c.html(
    <Layout titulo="Cobranças" aba="cobrancas">
      <header class="topo">
        <h1>Cobranças</h1>
        <div style="display:flex;flex-direction:row;gap:8px">
          <a class="botao secundario" href="/sindico/reembolsos">Reembolsos</a>
          <a class="botao secundario" href="/sindico/pendencias">Pendências</a>
          <a class="botao secundario" href="/sindico/relatorios/pagamentos">Por casa</a>
        </div>
      </header>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />

      <nav class="item linha" aria-label="Mês" style="padding:0 4px">
        <a class="botao secundario" style="border:0" href={`/sindico/cobrancas?mes=${mesVizinho(competencia, -1)}`} aria-label="Mês anterior">‹</a>
        <span class="titulo" style="font-weight:600">{nomeDaCompetencia(competencia)}</span>
        <a class="botao secundario" style="border:0" href={`/sindico/cobrancas?mes=${mesVizinho(competencia, 1)}`} aria-label="Próximo mês">›</a>
      </nav>

      {creditos.length > 0 && (
        <a class="aviso info linha" href="/sindico/cobrancas/automatica" style="text-decoration:none">
          <span>
            {creditos.length} {creditos.length === 1 ? "crédito" : "créditos"} de contribuição sem baixa (
            {formatarBRL(creditos.reduce((s, k) => s + k.disponivel, 0))})
          </span>
          <strong>Baixa automática ›</strong>
        </a>
      )}

      {casas.length === 0 ? (
        <div class="aviso info">Contribuições deste mês ainda não existem.</div>
      ) : (
        <section class="cartao">
          <div class="cab">
            <h2>Contribuições</h2>
            <span class="sub">
              {pagas} de {casas.length} pagas
            </span>
          </div>
          <div class="barra" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div style={`width:${pct}%`} />
          </div>
          {aberto > 0 && <span class="sub atencao">{formatarBRL(aberto)} em aberto</span>}
        </section>
      )}

      <div class="lista">
        {casas.map((k) => (
          <a class="item linha" href={`/sindico/cobrancas/casa/${k.unidadeId}`}>
            <div>
              <span class="titulo">Casa {k.unidadeId}</span>
              <span class="pequeno">
                {k.status === "QUITADA" ? `Paga${k.quitadaEm ? ` · Pix de ${formatarData(k.quitadaEm)}` : ""}` : "Em aberto"}
              </span>
            </div>
            <span class={`valor ${k.status === "QUITADA" ? "receita" : "atencao"}`}>
              {k.status === "QUITADA" ? formatarBRL(k.valor) : formatarBRL(k.devido)}
            </span>
          </a>
        ))}
      </div>
    </Layout>,
  );
});

cobrancas.get("/casa/:id", async (c) => {
  const id = lerUnidade(c.req.param("id"));
  if (!id) return c.notFound();
  await garantirContribuicoes(c.env.DB, competenciaAtual());
  const [meses, creditos, baixas, aReembolsar] = await Promise.all([
    mesesDaCasa(c.env.DB, id),
    creditosSemBaixa(c.env.DB, id),
    baixasDaCasa(c.env.DB, id),
    reembolsosAbertos(c.env.DB, id),
  ]);
  const abertos = meses.filter((m) => m.status === "EM_ABERTO");
  const futuros = meses.filter((m) => m.status === "FUTURO");
  const totalAberto = abertos.reduce((s, m) => s + m.devido, 0);

  return c.html(
    <Layout titulo={`Casa ${id} · Cobranças`} aba="cobrancas">
      <a class="voltar" href="/sindico/cobrancas">‹ Cobranças</a>
      <header class="topo">
        <h1>Casa {id}</h1>
        <span class={totalAberto ? "sub atencao" : "sub receita"}>{totalAberto ? `${formatarBRL(totalAberto)} em aberto` : "Em dia"}</span>
      </header>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />

      <form class="lista" method="post" action={`/sindico/cobrancas/casa/${id}/baixa`}>
        <section class="cartao">
          <div class="cab">
            <h2>Créditos sem baixa</h2>
            <span class="sub">{creditos.length}</span>
          </div>
          {creditos.length === 0 && <span class="sub">Nenhum crédito pendente. Créditos vêm da classificação do extrato.</span>}
          {creditos.map((k) => (
            <label class="linha" style="flex-direction:row;font-weight:400">
              <input type="checkbox" name="creditos" value={String(k.lancamentoId)} style="width:20px;height:20px;flex:none" />
              <div style="flex:1">
                <span class="titulo">Pix de {formatarData(k.data)}</span>
                <span class="pequeno">
                  {k.disponivel !== k.valor ? `de ${formatarBRL(k.valor)}, resta ` : ""}
                  {formatarBRL(k.disponivel)}
                </span>
              </div>
              <span class="valor receita">{formatarBRL(k.disponivel)}</span>
            </label>
          ))}
        </section>

        {aReembolsar.length > 0 && (
          <section class="cartao">
            <div class="cab">
              <h2>Abater reembolso</h2>
              <span class="sub">{formatarBRL(aReembolsar.reduce((s, r) => s + r.saldo, 0))} a reembolsar</span>
            </div>
            <span class="pequeno">
              Para quando o morador transferiu a contribuição já descontando o que o condomínio deve a ele. O reembolso completa o
              mês depois dos créditos; o saldo dele segue para os próximos meses.
            </span>
            {aReembolsar.map((r) => (
              <label class="linha" style="flex-direction:row;font-weight:400">
                <input type="checkbox" name="reembolsos" value={String(r.id)} style="width:20px;height:20px;flex:none" />
                <span style="flex:1">Reembolso de {formatarData(r.data)}</span>
                <span class="valor">{formatarBRL(r.saldo)}</span>
              </label>
            ))}
          </section>
        )}

        <section class="cartao">
          <div class="cab">
            <h2>Meses a quitar</h2>
            <span class="sub">{abertos.length} em aberto</span>
          </div>
          {abertos.length === 0 && <span class="sub">Nenhum mês em aberto.</span>}
          {abertos.map((m) => (
            <label class="linha" style="flex-direction:row;font-weight:400">
              <input type="checkbox" name="meses" value={m.competencia} style="width:20px;height:20px;flex:none" />
              <span style="flex:1">{nomeDaCompetencia(m.competencia)}</span>
              <span class="valor atencao">{formatarBRL(m.devido)}</span>
            </label>
          ))}
          {futuros.length > 0 && (
            <details>
              <summary class="pequeno">Pagar adiantado ({futuros.length} meses seguintes)</summary>
              {futuros.map((m) => (
                <label class="linha" style="flex-direction:row;font-weight:400;margin-top:8px">
                  <input type="checkbox" name="meses" value={m.competencia} style="width:20px;height:20px;flex:none" />
                  <span style="flex:1">{nomeDaCompetencia(m.competencia)}</span>
                  <span class="valor">{formatarBRL(m.devido)}</span>
                </label>
              ))}
            </details>
          )}
        </section>
        {(creditos.length > 0 || aReembolsar.length > 0) && (
          <>
            <span class="pequeno">
              Os meses escolhidos ficam quitados por inteiro, na ordem do mais antigo. Se o crédito passar do valor, a sobra fica
              como crédito da casa. O caixa continua na data do Pix.
            </span>
            <button class="botao largo" type="submit">Dar baixa</button>
          </>
        )}
      </form>

      <section class="cartao">
        <h2>Baixas feitas</h2>
        {baixas.length === 0 && <span class="sub">Nenhuma.</span>}
        {baixas.map((b) => (
          <div class="linha">
            <div>
              <span class="titulo">{b.meses.split(",").sort().map(mesCurto).join(", ")}</span>
              <span class="pequeno">
                {formatarBRL(b.total)} · {b.origem === "AUTOMATICA" ? "automática" : "manual"} em {formatarData(b.criadaEm)}
                {b.creditos ? ` · Pix ${b.creditos.split(",").map((x) => formatarData(x.split("|")[0]!)).join(", ")}` : ""}
              </span>
            </div>
            <form method="post" action={`/sindico/cobrancas/casa/${id}/baixas/${b.id}/desfazer`}>
              <button class="botao secundario" type="submit">Desfazer</button>
            </form>
          </div>
        ))}
      </section>
    </Layout>,
  );
});

cobrancas.post("/casa/:id/baixa", async (c) => {
  const id = lerUnidade(c.req.param("id"));
  if (!id) return c.notFound();
  const form = await c.req.parseBody({ all: true });
  const lista = (v: unknown) => ([] as unknown[]).concat(v ?? []).map(String);
  const r = await registrarBaixa(
    c.env.DB,
    id,
    {
      creditos: lista(form.creditos).map(Number).filter(Number.isInteger),
      reembolsos: lista(form.reembolsos).map(Number).filter(Number.isInteger),
      meses: lista(form.meses),
    },
    c.get("usuario")!.id,
  );
  const msg = r.ok
    ? `Baixa de ${r.meses} ${r.meses === 1 ? "mês" : "meses"}${r.compensado ? `, ${formatarBRL(r.compensado)} abatido do reembolso` : ""}${
        r.sobra ? `; ${formatarBRL(r.sobra)} ficou como crédito da casa` : ""
      }.`
    : r.erro;
  return c.redirect(`/sindico/cobrancas/casa/${id}?${r.ok ? "ok" : "erro"}=${encodeURIComponent(msg)}`, 303);
});

cobrancas.post("/casa/:id/baixas/:baixa/desfazer", async (c) => {
  const id = lerUnidade(c.req.param("id"));
  const baixa = Number(c.req.param("baixa"));
  if (!id || !Number.isInteger(baixa)) return c.notFound();
  const ok = await desfazerBaixa(c.env.DB, id, baixa, c.get("usuario")!.id);
  if (!ok) return c.notFound();
  return c.redirect(`/sindico/cobrancas/casa/${id}?ok=${encodeURIComponent("Baixa desfeita.")}`, 303);
});

cobrancas.get("/automatica", async (c) => {
  await garantirContribuicoes(c.env.DB, competenciaAtual());
  const previa = await previaAutomatica(c.env.DB);
  const total = previa.reduce((s, k) => s + k.propostas.length, 0);
  const manuais = previa.flatMap((k) => k.naoFecham).filter((k) => k.disponivel >= SOBRA_MINIMA_AVISO);
  return c.html(
    <Layout titulo="Baixa automática" aba="cobrancas">
      <a class="voltar" href="/sindico/cobrancas">‹ Cobranças</a>
      <h1>Baixa automática</h1>
      <span class="sub">
        Cada crédito quita os meses em aberto mais antigos da casa quando o valor fecha exato. Confira e confirme.
      </span>
      {total === 0 && <div class="aviso info">Nenhum crédito fecha exato com meses em aberto.</div>}
      {previa
        .filter((k) => k.propostas.length)
        .map((k) => (
          <section class="cartao">
            <div class="cab">
              <h2>Casa {k.unidadeId}</h2>
              <span class="sub">{k.propostas.length} baixas</span>
            </div>
            {k.propostas.map((p) => (
              <div class="linha">
                <div>
                  <span class="titulo">{p.meses.map(mesCurto).join(", ")}</span>
                  <span class="pequeno">Pix de {formatarData(p.data)}</span>
                </div>
                <span class="valor receita">{formatarBRL(p.valor)}</span>
              </div>
            ))}
          </section>
        ))}
      {manuais.length > 0 && (
        <section class="cartao">
          <h2>Para baixa manual</h2>
          <span class="sub">Estes créditos não fecham exato com os meses em aberto.</span>
          {manuais.map((m) => (
            <a class="linha" href={`/sindico/cobrancas/casa/${m.unidadeId}`} style="text-decoration:none;color:inherit">
              <div>
                <span class="titulo">Casa {m.unidadeId} · Pix de {formatarData(m.data)}</span>
                <span class="pequeno">Abrir a casa ›</span>
              </div>
              <span class="valor">{formatarBRL(m.disponivel)}</span>
            </a>
          ))}
        </section>
      )}
      {total > 0 && (
        <form method="post" action="/sindico/cobrancas/automatica">
          <button class="botao largo" type="submit">Confirmar {total} {total === 1 ? "baixa" : "baixas"}</button>
        </form>
      )}
    </Layout>,
  );
});

cobrancas.post("/automatica", async (c) => {
  const n = await confirmarAutomatica(c.env.DB, c.get("usuario")!.id);
  return c.redirect(`/sindico/cobrancas?ok=${encodeURIComponent(`${n} ${n === 1 ? "baixa feita" : "baixas feitas"}.`)}`, 303);
});
