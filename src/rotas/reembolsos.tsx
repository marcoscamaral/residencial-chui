import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { formatarBRL } from "../domain/dinheiro";
import { formatarData, hojeEmBrasilia } from "../domain/calendario";
import { validarComprovante } from "../domain/classificacao";
import { validarDespesaDoMorador } from "../domain/reembolsos";
import { listarCategorias } from "../dados/categorias";
import { listarReembolsos, registrarDespesaDoMorador } from "../dados/reembolsos";
import type { ArquivoComprovante } from "../dados/classificacao";

/** Reembolsos a moradores (montado em /sindico/reembolsos). */
export const reembolsos = new Hono<Ambiente>();

reembolsos.get("/", async (c) => {
  const [lista, categorias] = await Promise.all([listarReembolsos(c.env.DB), listarCategorias(c.env.DB)]);
  const abertos = lista.filter((r) => r.saldo > 0);
  return c.html(
    <Layout titulo="Reembolsos" aba="cobrancas">
      <a class="voltar" href="/sindico/cobrancas">‹ Cobranças</a>
      <header class="topo">
        <h1>Reembolsos</h1>
        <span class="sub">{abertos.length ? `${formatarBRL(abertos.reduce((s, r) => s + r.saldo, 0))} a reembolsar` : "Nada em aberto"}</span>
      </header>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />

      <section class="cartao">
        <h2>Despesa paga por morador</h2>
        <span class="pequeno">
          Quando um morador paga uma despesa do condomínio do próprio bolso. Depois, quite por Pix do condomínio (na fila do
          extrato) ou abatendo na contribuição (em Cobranças › Casa).
        </span>
        <form class="campos" method="post" action="/sindico/reembolsos" enctype="multipart/form-data">
          <label>
            Casa que pagou
            <select name="unidade" required>
              <option value="">Escolha…</option>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option value={String(n)}>Casa {n}</option>)}
            </select>
          </label>
          <label>
            Data da despesa
            <input type="date" name="data" required max={hojeEmBrasilia()} min="2025-01-01" />
          </label>
          <label>
            Categoria
            <select name="categoria" required>
              <option value="">Escolha…</option>
              {categorias.filter((k) => k.tipo === "DESPESA").map((k) => <option value={k.nome}>{k.nome}</option>)}
            </select>
          </label>
          <label>
            Valor (R$)
            <input type="text" name="valor" required inputmode="decimal" placeholder="180,00" />
          </label>
          <label>
            Descrição para os moradores
            <input type="text" name="descricao" maxlength={80} placeholder="Ex.: Troca da lâmpada do portão" />
          </label>
          <label>
            Comprovante (PDF ou foto)
            <input type="file" name="comprovante" accept="application/pdf,image/*" />
          </label>
          <span class="pequeno">
            Os moradores veem só “Reembolso de despesa”, sem a casa. Falta um tipo?{" "}
            <a class="acao" href="/sindico/categorias?voltar=%2Fsindico%2Freembolsos">Incluir novo tipo</a>
          </span>
          <button class="botao" type="submit">Registrar</button>
        </form>
      </section>

      <section class="cartao">
        <h2>Reembolsos</h2>
        {lista.length === 0 && <span class="sub">Nenhum reembolso registrado.</span>}
        {lista.map((r) => (
          <a class="linha" href={`/sindico/lancamentos/${r.lancamentoId}`} style="text-decoration:none;color:inherit">
            <div>
              <span class="titulo">
                Casa {r.unidadeId} · {r.descricao}
              </span>
              <span class="pequeno">
                {formatarData(r.data)} · {formatarBRL(r.valor)}
                {r.pago ? ` · pago por Pix ${formatarBRL(r.pago)}` : ""}
                {r.compensado ? ` · abatido ${formatarBRL(r.compensado)}` : ""}
              </span>
            </div>
            <span class={`valor ${r.saldo > 0 ? "atencao" : "receita"}`}>{r.saldo > 0 ? formatarBRL(r.saldo) : "Quitado"}</span>
          </a>
        ))}
      </section>
    </Layout>,
  );
});

reembolsos.post("/", async (c) => {
  const form = await c.req.parseBody();
  const v = validarDespesaDoMorador(
    {
      unidade: String(form.unidade ?? ""),
      data: String(form.data ?? ""),
      categoria: String(form.categoria ?? ""),
      valor: String(form.valor ?? ""),
      descricao: String(form.descricao ?? ""),
    },
    await listarCategorias(c.env.DB),
    hojeEmBrasilia(),
  );
  if (!v.ok) return c.redirect(`/sindico/reembolsos?erro=${encodeURIComponent(v.erro)}`, 303);

  let comprovante: ArquivoComprovante | undefined;
  const arquivo = form.comprovante;
  if (arquivo instanceof File && arquivo.size > 0) {
    const erro = validarComprovante(arquivo);
    if (erro) return c.redirect(`/sindico/reembolsos?erro=${encodeURIComponent(erro)}`, 303);
    comprovante = { nome: arquivo.name, type: arquivo.type, bytes: await arquivo.arrayBuffer() };
  }
  const r = await registrarDespesaDoMorador(c.env, v.valor, c.get("usuario")!.id, comprovante);
  if (!r.ok) return c.redirect(`/sindico/reembolsos?erro=${encodeURIComponent(r.erro)}`, 303);
  const msg = `Reembolso de ${formatarBRL(v.valor.valor)} para a Casa ${v.valor.unidadeId} registrado.`;
  return c.redirect(`/sindico/reembolsos?ok=${encodeURIComponent(msg)}`, 303);
});
