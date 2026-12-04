import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { DetalheObra, ListaObras } from "../web/obras";
import { formatarBRL } from "../domain/dinheiro";
import { formatarData, hojeEmBrasilia } from "../domain/calendario";
import { lerValor } from "../domain/fechamento";
import { validarComprovante } from "../domain/classificacao";
import { NOME_SITUACAO, OBSERVACAO_MAX, PRIORIDADES, SITUACOES, encerrada, validarObra, type Situacao } from "../domain/obras";
import {
  anexarArquivo,
  criarObra,
  desvincularDespesa,
  despesasSemObra,
  editarObra,
  listarObras,
  mudarSituacao,
  obterAnexo,
  obterObra,
  vincularDespesa,
  type ObraLista,
} from "../dados/obras";
import { listarCompras } from "../dados/cartao";

/** #55: obras e melhorias (montado em /sindico/obras; o acesso já é só do síndico). */
export const obras = new Hono<Ambiente>();

const ir = (caminho: string, msg: { ok?: string; erro?: string } = {}) => {
  const q = new URLSearchParams(msg as Record<string, string>).toString();
  return `/sindico/obras${caminho}${q ? `?${q}` : ""}`;
};

/** Centavos → "1.500,00" para preencher o formulário. */
const reais = (v: number | null) => (v === null ? "" : formatarBRL(v).replace("R$ ", ""));

function lerCusto(texto: unknown): number | null | undefined {
  const t = String(texto ?? "").trim();
  return t ? lerValor(t) : null;
}

function CamposObra(props: { o?: ObraLista & { descricao: string } }) {
  const o = props.o;
  return (
    <>
      <label>
        Título
        <input type="text" name="titulo" required minlength={3} maxlength={80} value={o?.titulo ?? ""} />
      </label>
      <label>
        Descrição
        <textarea name="descricao" rows={3} maxlength={1000}>
          {o?.descricao ?? ""}
        </textarea>
      </label>
      <label>
        Local
        <input type="text" name="local" maxlength={80} value={o?.local ?? "Área comum"} placeholder="Área comum, portão, Casa 3…" />
      </label>
      <label>
        Prioridade
        <select name="prioridade" required>
          {PRIORIDADES.map((p) => (
            <option value={p.id} selected={(o?.prioridade ?? "MEDIA") === p.id}>
              {p.nome}
            </option>
          ))}
        </select>
      </label>
      <label>
        Custo estimado (R$)
        <input type="text" name="custo" inputmode="decimal" value={reais(o?.custoEstimado ?? null)} placeholder="1.500,00" />
      </label>
      <label>
        Data prevista
        <input type="date" name="prevista" value={o?.dataPrevista ?? ""} />
      </label>
    </>
  );
}

obras.get("/", async (c) => {
  const lista = await listarObras(c.env.DB, { publico: false });
  return c.html(
    <Layout titulo="Obras" aba="painel">
      <a class="voltar" href="/sindico">‹ Painel</a>
      <header class="topo">
        <div>
          <span class="sub">Visível a todos os moradores</span>
          <h1>Obras</h1>
        </div>
      </header>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />
      <details class="cartao">
        <summary>
          <h2 style="display:inline">Nova obra</h2>
        </summary>
        <form class="campos" method="post" action="/sindico/obras" onsubmit="this.querySelector('[type=submit]').disabled = true">
          <CamposObra />
          <button class="botao" type="submit">Cadastrar</button>
        </form>
      </details>
      <ListaObras obras={lista} href={(id) => `/sindico/obras/${id}`} vazio="Nenhuma obra cadastrada ainda." />
    </Layout>,
  );
});

obras.post("/", async (c) => {
  const f = await c.req.parseBody();
  const v = validarObra({ titulo: f.titulo, descricao: f.descricao, local: f.local, prioridade: f.prioridade, dataPrevista: f.prevista }, lerCusto(f.custo));
  if (!v.ok) return c.redirect(ir("", { erro: v.erro }), 303);
  const id = await criarObra(c.env.DB, v.valor, c.get("usuario")!.id);
  return c.redirect(ir(`/${id}`, { ok: "Obra cadastrada como proposta." }), 303);
});

obras.get("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const o = Number.isInteger(id) ? await obterObra(c.env.DB, id, { publico: false }) : undefined;
  if (!o) return c.notFound();
  const [livres, compras] = await Promise.all([despesasSemObra(c.env.DB), listarCompras(c.env.DB, hojeEmBrasilia(), { obraId: o.id })]);
  const proximas = SITUACOES.filter((s) => s.id !== o.situacao && (encerrada(o.situacao) ? !encerrada(s.id) : true));
  return c.html(
    <Layout titulo={o.titulo} aba="painel">
      <a class="voltar" href="/sindico/obras">‹ Obras</a>
      <h1>{o.titulo}</h1>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />
      <DetalheObra o={o} hrefAnexo={(a) => `/sindico/obras/${o.id}/anexos/${a}`} compras={compras} />

      <section class="cartao">
        <h2>{encerrada(o.situacao) ? "Reabrir" : "Mudar situação"}</h2>
        {encerrada(o.situacao) && (
          <span class="pequeno">Obra {NOME_SITUACAO[o.situacao].toLowerCase()} não volta para uma situação anterior, a não ser por “Reabrir”, com o motivo.</span>
        )}
        <form class="campos" method="post" action={`/sindico/obras/${o.id}/situacao`} onsubmit="this.querySelector('[type=submit]').disabled = true">
          <input type="hidden" name="reabrir" value={encerrada(o.situacao) ? "1" : "0"} />
          <label>
            Nova situação
            <select name="para" required>
              {proximas.map((s) => (
                <option value={s.id}>{s.nome}</option>
              ))}
            </select>
          </label>
          {!encerrada(o.situacao) && (
            <label>
              Data de conclusão (se concluir)
              <input type="date" name="conclusao" value={hojeEmBrasilia()} max={hojeEmBrasilia()} />
            </label>
          )}
          <label>
            Observação {encerrada(o.situacao) ? "(obrigatória)" : "(opcional)"}
            <textarea name="observacao" rows={2} maxlength={OBSERVACAO_MAX} required={encerrada(o.situacao)} minlength={encerrada(o.situacao) ? 5 : undefined} />
          </label>
          <button class="botao" type="submit">
            {encerrada(o.situacao) ? "Reabrir" : "Mudar situação"}
          </button>
        </form>
      </section>

      <section class="cartao">
        <h2>Ligar despesa à obra</h2>
        <span class="pequeno">O realizado soma as despesas ligadas, com os estornos descontados. Uma despesa só pode estar em uma obra.</span>
        <form class="campos" method="post" action={`/sindico/obras/${o.id}/despesas`}>
          <select name="lancamento" required>
            <option value="">Escolha a despesa…</option>
            {livres.map((d) => (
              <option value={String(d.id)}>
                {formatarData(d.data)} · {d.descricao} · {d.categoria} · {formatarBRL(d.valor)}
              </option>
            ))}
          </select>
          <button class="botao secundario" type="submit">Ligar</button>
        </form>
        {o.despesas
          .filter((d) => !d.estorno)
          .map((d) => (
            <form class="linha" method="post" action={`/sindico/obras/${o.id}/despesas/${d.id}/desligar`}>
              <span class="pequeno">
                {formatarData(d.data, true)} · {d.descricao}
              </span>
              <button class="botao secundario" type="submit">Desligar</button>
            </form>
          ))}
      </section>

      <section class="cartao">
        <h2>Anexar foto ou orçamento</h2>
        <form class="campos" method="post" action={`/sindico/obras/${o.id}/anexos`} enctype="multipart/form-data">
          <input type="file" name="arquivo" accept="application/pdf,image/*" required />
          <span class="pequeno">PDF ou imagem, até 10 MB. Os moradores veem os anexos.</span>
          <button class="botao secundario" type="submit">Enviar</button>
        </form>
      </section>

      <details class="cartao">
        <summary>
          <h2 style="display:inline">Editar dados</h2>
        </summary>
        <form class="campos" method="post" action={`/sindico/obras/${o.id}`}>
          <CamposObra o={o} />
          <button class="botao secundario" type="submit">Salvar</button>
        </form>
      </details>
    </Layout>,
  );
});

obras.post("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.notFound();
  const f = await c.req.parseBody();
  const v = validarObra({ titulo: f.titulo, descricao: f.descricao, local: f.local, prioridade: f.prioridade, dataPrevista: f.prevista }, lerCusto(f.custo));
  if (!v.ok) return c.redirect(ir(`/${id}`, { erro: v.erro }), 303);
  if (!(await editarObra(c.env.DB, id, v.valor, c.get("usuario")!.id))) return c.notFound();
  return c.redirect(ir(`/${id}`, { ok: "Dados salvos." }), 303);
});

obras.post("/:id/situacao", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.notFound();
  const f = await c.req.parseBody();
  const para = String(f.para ?? "") as Situacao;
  const conclusao = String(f.conclusao ?? "");
  const r = await mudarSituacao(
    c.env.DB,
    id,
    { para, observacao: String(f.observacao ?? ""), reabrir: f.reabrir === "1", dataConclusao: /^\d{4}-\d{2}-\d{2}$/.test(conclusao) ? conclusao : null },
    c.get("usuario")!.id,
    hojeEmBrasilia(),
  );
  if (!r.ok) return c.redirect(ir(`/${id}`, { erro: r.erro }), 303);
  return c.redirect(ir(`/${id}`, { ok: `Situação: ${NOME_SITUACAO[para].toLowerCase()}.` }), 303);
});

obras.post("/:id/despesas", async (c) => {
  const id = Number(c.req.param("id"));
  const lanc = Number((await c.req.parseBody()).lancamento);
  if (!Number.isInteger(id) || !Number.isInteger(lanc)) return c.redirect(ir(`/${id}`, { erro: "Escolha a despesa." }), 303);
  const r = await vincularDespesa(c.env.DB, id, lanc, c.get("usuario")!.id);
  return c.redirect(ir(`/${id}`, r.ok ? { ok: "Despesa ligada à obra." } : { erro: r.erro }), 303);
});

obras.post("/:id/despesas/:lanc/desligar", async (c) => {
  const id = Number(c.req.param("id"));
  const lanc = Number(c.req.param("lanc"));
  if (!Number.isInteger(id) || !Number.isInteger(lanc)) return c.notFound();
  const ok = await desvincularDespesa(c.env.DB, id, lanc, c.get("usuario")!.id);
  return c.redirect(ir(`/${id}`, ok ? { ok: "Despesa desligada da obra." } : { erro: "Despesa não estava nesta obra." }), 303);
});

obras.post("/:id/anexos", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.notFound();
  const arquivo = (await c.req.parseBody()).arquivo;
  if (!(arquivo instanceof File) || arquivo.size === 0) return c.redirect(ir(`/${id}`, { erro: "Escolha o arquivo." }), 303);
  const erro = validarComprovante(arquivo);
  if (erro) return c.redirect(ir(`/${id}`, { erro: erro.replace("Comprovante", "Arquivo") }), 303);
  const ok = await anexarArquivo(c.env, id, { nome: arquivo.name, type: arquivo.type, bytes: await arquivo.arrayBuffer() }, c.get("usuario")!.id);
  if (!ok) return c.notFound();
  return c.redirect(ir(`/${id}`, { ok: "Arquivo anexado." }), 303);
});

obras.get("/:id/anexos/:anexo", async (c) => {
  const a = await obterAnexo(c.env.DB, Number(c.req.param("id")), Number(c.req.param("anexo")));
  const obj = a ? await c.env.ARQUIVOS.get(a.arquivo_path) : null;
  if (!a || !obj) return c.notFound();
  return new Response(obj.body, { headers: { "Content-Type": a.content_type, "Content-Disposition": "inline", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
});
