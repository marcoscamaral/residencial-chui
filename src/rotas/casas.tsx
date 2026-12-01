import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { lerUnidade, validarMorador, validarPagador } from "../domain/cadastro";
import { alterarAtivo, incluirMorador, incluirPagador, listarCasas, listarPagadores, obterCasa, removerPagador } from "../dados/casas";

/** Cadastro de casas e moradores (montado em /sindico/casas; o acesso já é só do síndico). */
export const casas = new Hono<Ambiente>();

/** Volta para a tela com uma mensagem (padrão POST → redirect → GET). */
function voltar(caminho: string, msg: { ok?: string; erro?: string }) {
  const q = new URLSearchParams(msg as Record<string, string>).toString();
  return `/sindico/casas${caminho}${q ? `?${q}` : ""}`;
}

function plural(n: number, um: string, varios: string) {
  return `${n} ${n === 1 ? um : varios}`;
}

casas.get("/", async (c) => {
  const lista = await listarCasas(c.env.DB);
  return c.html(
    <Layout titulo="Casas" aba="painel">
      <a class="voltar" href="/sindico">‹ Painel</a>
      <header class="topo">
        <div>
          <span class="sub">Cadastros</span>
          <h1>Casas</h1>
        </div>
      </header>
      <div class="lista">
        {lista.map((casa) => (
          <a class="item linha" href={`/sindico/casas/${casa.id}`}>
            <div>
              <span class="titulo">{casa.identificacao}</span>
              <span class="pequeno">
                {plural(casa.moradores, "morador", "moradores")} · {plural(casa.pagadores, "pagador", "pagadores")}
              </span>
            </div>
            <span class="sub" aria-hidden="true">›</span>
          </a>
        ))}
      </div>
    </Layout>,
  );
});

casas.get("/:id", async (c) => {
  const id = lerUnidade(c.req.param("id"));
  const casa = id ? await obterCasa(c.env.DB, id) : undefined;
  if (!casa) return c.notFound();
  const eu = c.get("usuario")!;
  const pagadores = await listarPagadores(c.env.DB, casa.id);

  return c.html(
    <Layout titulo={casa.identificacao} aba="painel">
      <a class="voltar" href="/sindico/casas">‹ Casas</a>
      <h1>{casa.identificacao}</h1>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />

      <section class="cartao" aria-labelledby="moradores">
        <div class="cab">
          <h2 id="moradores">Moradores</h2>
          <span class="sub">{casa.moradores.filter((m) => m.ativo).length} com acesso</span>
        </div>
        {casa.moradores.length === 0 && <span class="sub">Nenhum morador cadastrado.</span>}
        {casa.moradores.map((m) => (
          <div class={`linha${m.ativo ? "" : " inativo"}`}>
            <div>
              <span class="titulo">
                {m.nome}
                {m.perfil === "SINDICO" ? " · síndico" : ""}
              </span>
              <span class="pequeno">
                {m.email}
                {m.ativo ? "" : " · sem acesso"}
              </span>
            </div>
            {m.id !== eu.id && (
              <form method="post" action={`/sindico/casas/${casa.id}/moradores/${m.id}/ativo`}>
                <input type="hidden" name="ativo" value={m.ativo ? "0" : "1"} />
                <button class="botao secundario" type="submit">
                  {m.ativo ? "Desativar" : "Reativar"}
                </button>
              </form>
            )}
          </div>
        ))}
      </section>

      <section class="cartao" aria-labelledby="novo-morador">
        <h2 id="novo-morador">Incluir morador</h2>
        <form class="campos" method="post" action={`/sindico/casas/${casa.id}/moradores`}>
          <label>
            Nome
            <input type="text" name="nome" required maxlength={80} autocomplete="off" />
          </label>
          <label>
            E-mail
            <input type="email" name="email" required maxlength={120} autocomplete="off" />
          </label>
          <button class="botao" type="submit">
            Incluir
          </button>
        </form>
        <div class="aviso info">
          Para o morador conseguir entrar, o e-mail também precisa estar na política do Cloudflare Access
          (Zero Trust › Access › Applications › Policies › Emails).
        </div>
      </section>

      <section class="cartao" aria-labelledby="pagadores">
        <div class="cab">
          <h2 id="pagadores">Pagadores</h2>
          <span class="sub">só o síndico vê</span>
        </div>
        <span class="pequeno">
          Nomes que aparecem no Pix recebido desta casa. Na importação do extrato, o sistema sugere a casa pelo documento e
          depois pelo nome; o síndico sempre confirma.
        </span>
        {pagadores.length === 0 && <span class="sub">Nenhum pagador cadastrado.</span>}
        {pagadores.map((p) => (
          <div class="linha">
            <div>
              <span class="titulo">{p.nome}</span>
              <span class="pequeno">{p.documento ?? "sem documento"}</span>
            </div>
            <form method="post" action={`/sindico/casas/${casa.id}/pagadores/${p.id}/remover`}>
              <button class="botao secundario" type="submit">
                Remover
              </button>
            </form>
          </div>
        ))}
        <form class="campos" method="post" action={`/sindico/casas/${casa.id}/pagadores`}>
          <label>
            Nome como aparece no Pix
            <input type="text" name="nome" required maxlength={120} autocomplete="off" />
          </label>
          <label>
            Documento (opcional)
            <input type="text" name="documento" maxlength={20} autocomplete="off" placeholder="123.456 (meio do CPF) ou CNPJ" />
          </label>
          <button class="botao" type="submit">
            Incluir pagador
          </button>
        </form>
      </section>
    </Layout>,
  );
});

casas.post("/:id/moradores", async (c) => {
  const id = lerUnidade(c.req.param("id"));
  if (!id) return c.notFound();
  const form = await c.req.parseBody();
  const v = validarMorador({ nome: form.nome, email: form.email });
  if (!v.ok) return c.redirect(voltar(`/${id}`, { erro: v.erro }), 303);

  const r = await incluirMorador(c.env.DB, id, v.valor, c.get("usuario")!.id);
  if (!r.ok) return c.redirect(voltar(`/${id}`, { erro: `O e-mail ${v.valor.email} já está cadastrado.` }), 303);
  return c.redirect(voltar(`/${id}`, { ok: `${v.valor.nome} incluído(a).` }), 303);
});

casas.post("/:id/moradores/:morador/ativo", async (c) => {
  const id = lerUnidade(c.req.param("id"));
  const moradorId = Number(c.req.param("morador"));
  if (!id || !Number.isInteger(moradorId)) return c.notFound();
  const eu = c.get("usuario")!;
  if (moradorId === eu.id) return c.redirect(voltar(`/${id}`, { erro: "Você não pode desativar o próprio acesso." }), 303);

  const ativo = (await c.req.parseBody()).ativo === "1";
  const r = await alterarAtivo(c.env.DB, moradorId, ativo, eu.id);
  if (!r) return c.notFound();
  const destino = r.unidadeId ? `/${r.unidadeId}` : "";
  return c.redirect(voltar(destino, { ok: ativo ? "Acesso reativado." : "Acesso desativado." }), 303);
});

casas.post("/:id/pagadores", async (c) => {
  const id = lerUnidade(c.req.param("id"));
  if (!id) return c.notFound();
  const form = await c.req.parseBody();
  const v = validarPagador({ nome: form.nome, documento: form.documento });
  if (!v.ok) return c.redirect(voltar(`/${id}`, { erro: v.erro }), 303);

  const conflito = await incluirPagador(c.env.DB, id, v.valor, c.get("usuario")!.id);
  if (conflito) return c.redirect(voltar(`/${id}`, { erro: conflito }), 303);
  return c.redirect(voltar(`/${id}`, { ok: `Pagador ${v.valor.nome} incluído.` }), 303);
});

casas.post("/:id/pagadores/:pagador/remover", async (c) => {
  const id = lerUnidade(c.req.param("id"));
  const pagadorId = Number(c.req.param("pagador"));
  if (!id || !Number.isInteger(pagadorId)) return c.notFound();
  const ok = await removerPagador(c.env.DB, id, pagadorId, c.get("usuario")!.id);
  if (!ok) return c.notFound();
  return c.redirect(voltar(`/${id}`, { ok: "Pagador removido." }), 303);
});
