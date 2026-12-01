import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { protegida, validarCategoria } from "../domain/categorias";
import { atualizarCategoria, incluirCategoria, listarTodas, type CategoriaCadastro } from "../dados/categoriasCadastro";

/** Tipos de lançamento (montado em /sindico/categorias). */
export const categorias = new Hono<Ambiente>();

const TITULOS = { RECEITA: "Receitas", DESPESA: "Despesas", MOVIMENTACAO: "Movimentações (do sistema)" } as const;

function Linha(props: { k: CategoriaCadastro }) {
  const k = props.k;
  const fixa = protegida(k);
  return (
    <details class="item" style="padding:0">
      <summary class="linha" style="padding:12px 14px">
        <div>
          <span class={`titulo${k.ativa ? "" : " inativo"}`}>{k.nome}</span>
          <span class="pequeno">
            {k.usos} {k.usos === 1 ? "lançamento" : "lançamentos"}
            {k.tipo === "DESPESA" ? (k.exige_comprovante ? " · exige comprovante" : " · sem comprovante") : ""}
            {k.ativa ? "" : " · desativada"}
            {fixa ? " · usada pelo sistema" : ""}
          </span>
        </div>
        <span class="sub" aria-hidden="true">›</span>
      </summary>
      <form class="campos" method="post" action={`/sindico/categorias/${k.id}`} style="padding:0 14px 14px">
        <label>
          Nome
          <input type="text" name="nome" value={k.nome} required maxlength={60} readonly={fixa} />
        </label>
        {k.tipo === "DESPESA" && (
          <label style="flex-direction:row;align-items:center;gap:8px;font-weight:400">
            <input type="checkbox" name="exige_comprovante" value="1" checked={!!k.exige_comprovante} style="width:18px;height:18px" />
            Exige comprovante para fechar o mês
          </label>
        )}
        {!fixa && (
          <label style="flex-direction:row;align-items:center;gap:8px;font-weight:400">
            <input type="checkbox" name="ativa" value="1" checked={!!k.ativa} style="width:18px;height:18px" />
            Ativa (aparece na classificação)
          </label>
        )}
        {fixa && <input type="hidden" name="ativa" value="1" />}
        <button class="botao secundario" type="submit">Salvar</button>
      </form>
    </details>
  );
}

categorias.get("/", async (c) => {
  const lista = await listarTodas(c.env.DB);
  const grupos = (["RECEITA", "DESPESA", "MOVIMENTACAO"] as const).map((t) => ({ t, itens: lista.filter((k) => k.tipo === t) }));
  return c.html(
    <Layout titulo="Tipos de lançamento" aba="lancamentos">
      <a class="voltar" href={c.req.query("voltar")?.startsWith("/sindico/") ? c.req.query("voltar")! : "/sindico"}>‹ Voltar</a>
      <h1>Tipos de lançamento</h1>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />

      <section class="cartao">
        <h2>Novo tipo</h2>
        <form class="campos" method="post" action="/sindico/categorias">
          <input type="hidden" name="voltar" value={c.req.query("voltar") ?? ""} />
          <label>
            Nome
            <input type="text" name="nome" required maxlength={60} placeholder="Ex.: Aluguel do salão, Dedetização" />
          </label>
          <label>
            Tipo
            <select name="tipo" required>
              <option value="DESPESA">Despesa</option>
              <option value="RECEITA">Receita</option>
            </select>
          </label>
          <label style="flex-direction:row;align-items:center;gap:8px;font-weight:400">
            <input type="checkbox" name="exige_comprovante" value="1" checked style="width:18px;height:18px" />
            Exige comprovante (só para despesa)
          </label>
          <button class="botao" type="submit">Incluir</button>
        </form>
      </section>

      {grupos.map((g) => (
        <section class="lista">
          <h2>{TITULOS[g.t]}</h2>
          {g.itens.map((k) => <Linha k={k} />)}
        </section>
      ))}
    </Layout>,
  );
});

categorias.post("/", async (c) => {
  const form = await c.req.parseBody();
  const voltar = typeof form.voltar === "string" && form.voltar.startsWith("/sindico/") ? form.voltar : "";
  const lista = await listarTodas(c.env.DB);
  const v = validarCategoria(
    { nome: String(form.nome ?? ""), tipo: String(form.tipo ?? ""), exigeComprovante: form.exige_comprovante === "1" },
    lista,
  );
  const q = (k: string, m: string) => `/sindico/categorias?${k}=${encodeURIComponent(m)}${voltar ? `&voltar=${encodeURIComponent(voltar)}` : ""}`;
  if (!v.ok) return c.redirect(q("erro", v.erro), 303);
  await incluirCategoria(c.env.DB, { ...v.valor, exigeComprovante: v.valor.tipo === "DESPESA" && v.valor.exigeComprovante }, c.get("usuario")!.id);
  return c.redirect(voltar || q("ok", `“${v.valor.nome}” incluída.`), 303);
});

categorias.post("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const lista = await listarTodas(c.env.DB);
  const antes = lista.find((k) => k.id === id);
  if (!antes) return c.notFound();
  const form = await c.req.parseBody();
  const fixa = protegida(antes);
  let nome = antes.nome;
  if (!fixa) {
    const v = validarCategoria(
      { nome: String(form.nome ?? ""), tipo: antes.tipo, exigeComprovante: form.exige_comprovante === "1" },
      lista,
      id,
    );
    if (!v.ok) return c.redirect(`/sindico/categorias?erro=${encodeURIComponent(v.erro)}`, 303);
    nome = v.valor.nome;
  }
  await atualizarCategoria(
    c.env.DB,
    id,
    { nome, exigeComprovante: antes.tipo === "DESPESA" && form.exige_comprovante === "1", ativa: fixa || form.ativa === "1" },
    antes,
    c.get("usuario")!.id,
  );
  return c.redirect(`/sindico/categorias?ok=${encodeURIComponent(`“${nome}” atualizada.`)}`, 303);
});
