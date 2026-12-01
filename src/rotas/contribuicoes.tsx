import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { formatarBRL } from "../domain/dinheiro";
import { competenciaAtual, nomeDaCompetencia } from "../domain/calendario";
import { validarReajuste } from "../domain/contribuicoes";
import { mesVizinho } from "../domain/lancamentos";
import { listarVigencias, registrarReajuste } from "../dados/contribuicoes";

/** Valor da contribuição e reajustes (montado em /sindico/contribuicoes). */
export const contribuicoes = new Hono<Ambiente>();

contribuicoes.get("/valor", async (c) => {
  const vigencias = await listarVigencias(c.env.DB);
  const atual = competenciaAtual();
  return c.html(
    <Layout titulo="Valor da contribuição" aba="cobrancas">
      <a class="voltar" href="/sindico">‹ Painel</a>
      <h1>Valor da contribuição</h1>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />
      <section class="cartao">
        <h2>Histórico</h2>
        {[...vigencias].reverse().map((v) => (
          <div class="linha">
            <div>
              <span class="titulo">A partir de {nomeDaCompetencia(v.vigenteDesde).toLowerCase()}</span>
              <span class="pequeno">{v.vigenteDesde > atual ? "futuro" : "vigente ou anterior"}</span>
            </div>
            <span class="valor">{formatarBRL(v.valor)}</span>
          </div>
        ))}
      </section>
      <section class="cartao">
        <h2>Novo valor</h2>
        <form class="campos" method="post" action="/sindico/contribuicoes/valor">
          <label>
            A partir de
            <input type="month" name="vigente_desde" required min={mesVizinho(atual, 1)} value={mesVizinho(atual, 1)} />
          </label>
          <label>
            Valor por casa (R$)
            <input type="text" name="valor" required inputmode="decimal" placeholder="150,00" />
          </label>
          <span class="pequeno">Meses anteriores mantêm o valor antigo. Contribuições já pagas não mudam.</span>
          <button class="botao" type="submit">Salvar reajuste</button>
        </form>
      </section>
    </Layout>,
  );
});

contribuicoes.post("/valor", async (c) => {
  const form = await c.req.parseBody();
  const v = validarReajuste({ vigenteDesde: String(form.vigente_desde ?? ""), valor: String(form.valor ?? "") }, competenciaAtual());
  if (!v.ok) return c.redirect(`/sindico/contribuicoes/valor?erro=${encodeURIComponent(v.erro)}`, 303);
  await registrarReajuste(c.env.DB, v.valor, c.get("usuario")!.id);
  const msg = `Contribuição de ${formatarBRL(v.valor.valor)} a partir de ${nomeDaCompetencia(v.valor.vigenteDesde).toLowerCase()}.`;
  return c.redirect(`/sindico/contribuicoes/valor?ok=${encodeURIComponent(msg)}`, 303);
});
