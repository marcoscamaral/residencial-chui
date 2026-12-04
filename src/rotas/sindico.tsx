import { Hono } from "hono";
import { csrf } from "hono/csrf";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { CartaoFundo } from "../web/fundo";
import { informarPosicao, saldoFundoEmTela } from "../dados/fundo";
import { listarSindicos } from "../dados/casas";
import { lerValor } from "../domain/fechamento";
import { validarPosicaoAvulsa } from "../domain/fundo";
import { resumoPainel } from "../dados/painel";
import { competenciaAtual, formatarData, hojeEmBrasilia, nomeDaCompetencia } from "../domain/calendario";
import { formatarBRL } from "../domain/dinheiro";
import { casas } from "./casas";
import { extrato } from "./extrato";
import { lancamentos } from "./lancamentos";
import { contribuicoes } from "./contribuicoes";
import { cobrancas } from "./cobrancas";
import { reembolsos } from "./reembolsos";
import { pendenciasRotas } from "./pendencias";
import { categorias as categoriasRotas } from "./categorias";
import { fechamento } from "./fechamento";
import { obras } from "./obras";
import { cartao } from "./cartao";
import { relatorios } from "./relatorios";
import { listarObras } from "../dados/obras";
import { EstimadoRealizado } from "../web/obras";
import { garantirContribuicoes } from "../dados/contribuicoes";
import { conciliacoes } from "../dados/lancamentos";
import { contarPendentes } from "../dados/extrato";
import { obterComprovante } from "../dados/classificacao";

/** Rotas do síndico: tudo em /sindico/*, bloqueado para morador. */
export const sindico = new Hono<Ambiente>();

sindico.use("*", async (c, next) => {
  if (!c.get("usuario")?.sindico) {
    return c.html(
      <Layout titulo="Acesso">
        <h1>Área do síndico</h1>
        <p>Esta página é só para o síndico.</p>
        <a href="/">Voltar ao início</a>
      </Layout>,
      403,
    );
  }
  return next();
});

// Formulários só são aceitos vindos do próprio sistema.
sindico.use("*", csrf());

/** #57: posição avulsa do fundo de reserva (não gera lançamento). */
sindico.post("/fundo", async (c) => {
  const form = await c.req.parseBody();
  const valor = lerValor(String(form.valor ?? ""));
  const data = String(form.data ?? "");
  const v = validarPosicaoAvulsa({ data, valor, hoje: hojeEmBrasilia() });
  if (!v.ok) return c.redirect(`/sindico?erro=${encodeURIComponent(v.erro)}`, 303);
  await informarPosicao(c.env.DB, { data, valor: valor!, usuarioId: c.get("usuario")!.id });
  return c.redirect(`/sindico?ok=${encodeURIComponent(`Saldo do fundo em ${formatarData(data)} gravado: ${formatarBRL(valor!)}.`)}`, 303);
});

sindico.get("/", async (c) => {
  const competencia = competenciaAtual();
  await garantirContribuicoes(c.env.DB, competencia);
  const [r, pendentes, concs, fundo, sindicos, todasObras] = await Promise.all([
    resumoPainel(c.env.DB, competencia),
    contarPendentes(c.env.DB),
    conciliacoes(c.env.DB),
    saldoFundoEmTela(c.env.DB, hojeEmBrasilia()),
    listarSindicos(c.env.DB),
    listarObras(c.env.DB, { publico: false }),
  ]);
  const emAndamento = todasObras.filter((o) => o.situacao === "EM_ANDAMENTO");
  const comDiferenca = concs.filter((m) => m.diferenca !== 0);
  const nomeMes = nomeDaCompetencia(competencia);
  const pct = r.contribuicoes.total ? Math.round((r.contribuicoes.quitadas / r.contribuicoes.total) * 100) : 0;
  const abertas = r.contribuicoes.total - r.contribuicoes.quitadas;

  return c.html(
    <Layout titulo="Painel" aba="painel">
      <header class="topo">
        <div>
          <span class="sub">Residencial Chuí · Síndico</span>
          <h1>Painel</h1>
        </div>
        <span class="sub">{nomeMes}</span>
      </header>

      {pendentes > 0 && (
        <a class="aviso info linha" href="/sindico/extrato/classificar" style="text-decoration:none">
          <span>
            {pendentes} {pendentes === 1 ? "linha do extrato aguarda" : "linhas do extrato aguardam"} classificação
          </span>
          <strong>Classificar ›</strong>
        </a>
      )}
      {comDiferenca.length > 0 && (
        <a class="aviso erro linha" href={`/sindico/lancamentos?mes=${comDiferenca[0]!.competencia}`} style="text-decoration:none">
          <span>
            Conciliação com diferença em {comDiferenca.length} {comDiferenca.length === 1 ? "mês" : "meses"} (desde{" "}
            {nomeDaCompetencia(comDiferenca[0]!.competencia).toLowerCase()})
          </span>
          <strong>Ver ›</strong>
        </a>
      )}

      <section class="destaque" aria-label="Saldo em caixa">
        <span class="rot">Saldo em caixa (conta corrente)</span>
        <span class="valor">{formatarBRL(r.saldoCorrente)}</span>
        <span class="pequeno">
          {r.atualizadoEm ? `Último lançamento em ${formatarData(r.atualizadoEm)}` : "Nenhum extrato importado ainda"}
        </span>
      </section>

      <CartaoFundo saldo={fundo}>
        <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />
        <details>
          <summary class="acao">Atualizar saldo do fundo</summary>
          <form class="campos" method="post" action="/sindico/fundo" onsubmit="this.querySelector('[type=submit]').disabled = true">
            <label>
              Saldo da aplicação (R$)
              <input type="text" name="valor" inputmode="decimal" required placeholder="10.523,45" />
            </label>
            <label>
              Data do saldo
              <input type="date" name="data" required value={hojeEmBrasilia()} max={hojeEmBrasilia()} />
            </label>
            <span class="pequeno">
              Só atualiza o card; não gera lançamento. O rendimento continua sendo lançado no fechamento do mês. Saldo com data do mês corrente
              passa a valer no mês seguinte.
            </span>
            <button class="botao secundario" type="submit">Gravar saldo</button>
          </form>
        </details>
      </CartaoFundo>

      <div class="grade2">
        <section class="indicador">
          <span class="rot">Receitas do mês</span>
          <span class="valor receita">{formatarBRL(r.receitasMes)}</span>
        </section>
        <section class="indicador">
          <span class="rot">Despesas do mês</span>
          <span class="valor despesa">{formatarBRL(r.despesasMes)}</span>
        </section>
      </div>

      <section class="cartao">
        <div class="cab">
          <h2>Contribuições de {nomeMes.split(" ")[0]!.toLowerCase()}</h2>
          {r.contribuicoes.total > 0 && (
            <span class="sub">
              {r.contribuicoes.quitadas} de {r.contribuicoes.total} pagas
            </span>
          )}
        </div>
        {r.contribuicoes.total > 0 ? (
          <>
            <div class="barra" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div style={`width:${pct}%`} />
            </div>
            <div class="linha">
              <span class={abertas ? "atencao sub" : "sub"}>
                {abertas ? `${abertas} em aberto · ${formatarBRL(r.contribuicoes.emAberto)}` : "Todas pagas"}
              </span>
              <a href="/sindico/cobrancas" class="acao">Ver cobranças</a>
            </div>
          </>
        ) : (
          <span class="sub">As contribuições do mês ainda não foram geradas.</span>
        )}
      </section>

      <section class="cartao" aria-label="Obras em andamento">
        <div class="cab">
          <h2>Obras em andamento</h2>
          <a href="/sindico/obras">Todas as obras</a>
        </div>
        {emAndamento.length === 0 && <span class="sub">Nenhuma obra em andamento.</span>}
        {emAndamento.map((o) => (
          <a class="item" href={`/sindico/obras/${o.id}`} style="text-decoration:none;color:inherit;display:flex;flex-direction:column;gap:2px">
            <span class="titulo">{o.titulo}</span>
            <EstimadoRealizado o={o} />
          </a>
        ))}
      </section>

      <section class="cartao" aria-label="Síndicos ativos">
        <div class="cab">
          <h2>Síndicos ativos</h2>
          <a href="/sindico/casas">Casas</a>
        </div>
        {sindicos.map((s) => (
          <div class="linha">
            <span class="titulo">{s.nome}</span>
            <span class="sub">{s.unidadeId ? `Casa ${s.unidadeId}` : "sem casa: vincule em Casas"}</span>
          </div>
        ))}
        <span class="pequeno">Para indicar um novo síndico, abra a casa do morador e use “Tornar síndico”.</span>
      </section>

      <section class="cartao">
        <div class="cab">
          <h2>Últimos lançamentos</h2>
          <a href="/sindico/lancamentos">Ver todos</a>
        </div>
        {r.ultimos.length === 0 ? (
          <span class="sub">Ainda não há lançamentos. Eles aparecem depois da importação do extrato.</span>
        ) : (
          r.ultimos.map((l) => (
            <div class="linha">
              <div>
                <span class="titulo">{l.descricao}</span>
                <span class="pequeno">
                  {formatarData(l.data, true)} · {l.categoria}
                </span>
              </div>
              <span class={`valor ${l.valor < 0 ? "despesa" : "receita"}`}>
                {l.valor < 0 ? "− " : "+ "}
                {formatarBRL(Math.abs(l.valor))}
              </span>
            </div>
          ))
        )}
      </section>

      <a class="botao largo" href="/sindico/extrato/importar">Importar extrato</a>

      <section class="cartao">
        <h2>Cadastros</h2>
        <a class="botao secundario" href="/sindico/casas">Casas, moradores e pagadores</a>
        <a class="botao secundario" href="/sindico/contribuicoes/valor">Valor da contribuição</a>
        <a class="botao secundario" href="/sindico/categorias">Tipos de lançamento</a>
      </section>
    </Layout>,
  );
});

sindico.route("/casas", casas);
sindico.route("/extrato", extrato);
sindico.route("/lancamentos", lancamentos);
sindico.route("/contribuicoes", contribuicoes);
sindico.route("/cobrancas", cobrancas);
sindico.route("/reembolsos", reembolsos);
sindico.route("/pendencias", pendenciasRotas);
sindico.route("/categorias", categoriasRotas);
sindico.route("/fechamento", fechamento);
sindico.route("/obras", obras);
sindico.route("/cartao", cartao);
sindico.route("/relatorios", relatorios);

/** Comprovante de um lançamento (arquivo privado no R2). */
sindico.get("/comprovantes/:lancamento", async (c) => {
  const id = Number(c.req.param("lancamento"));
  const comp = Number.isInteger(id) ? await obterComprovante(c.env.DB, id) : null;
  const obj = comp ? await c.env.ARQUIVOS.get(comp.arquivo_path) : null;
  if (!comp || !obj) return c.notFound();
  return new Response(obj.body, {
    headers: {
      "Content-Type": comp.content_type,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
