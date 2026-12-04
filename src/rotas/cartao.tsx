import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { formatarBRL } from "../domain/dinheiro";
import { formatarData, hojeEmBrasilia, nomeDaCompetencia } from "../domain/calendario";
import { lerValor } from "../domain/fechamento";
import { validarComprovante } from "../domain/classificacao";
import { DESCRICAO_MAX, PARCELAS_MAX } from "../domain/cartao";
import { listarCategorias } from "../dados/categorias";
import { listarObras } from "../dados/obras";
import { cancelarCompra, conciliacoesCartao, listarCompras, registrarCompra } from "../dados/cartao";
import type { ArquivoComprovante } from "../dados/classificacao";

/** #69: compras no cartão de crédito do condomínio (montado em /sindico/cartao). */
export const cartao = new Hono<Ambiente>();

const ir = (msg: { ok?: string; erro?: string } = {}) => {
  const q = new URLSearchParams(msg as Record<string, string>).toString();
  return `/sindico/cartao${q ? `?${q}` : ""}`;
};

cartao.get("/", async (c) => {
  const hoje = hojeEmBrasilia();
  const [compras, meses, categorias, obras] = await Promise.all([
    listarCompras(c.env.DB, hoje),
    conciliacoesCartao(c.env.DB),
    listarCategorias(c.env.DB),
    listarObras(c.env.DB, { publico: false }),
  ]);
  const destaque = c.req.query("mes");
  const despesas = categorias.filter((k) => k.tipo === "DESPESA");
  const ativas = obras.filter((o) => o.situacao !== "CANCELADA");

  return c.html(
    <Layout titulo="Cartão de crédito" aba="lancamentos">
      <a class="voltar" href="/sindico/lancamentos">‹ Lançamentos</a>
      <header class="topo">
        <div>
          <span class="sub">Conta Cartão de crédito</span>
          <h1>Compras no cartão</h1>
        </div>
      </header>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />
      <span class="pequeno">
        O extrato da conta corrente traz só o pagamento da fatura. Lance aqui o que foi comprado: cada parcela vira uma despesa no mês da
        fatura em que vence, com a categoria real. O pagamento da fatura continua como movimentação e não conta duas vezes.
      </span>

      <section class="cartao">
        <h2>Fatura × compras lançadas</h2>
        {meses.length === 0 && <span class="sub">Nenhum movimento no cartão ainda.</span>}
        {meses.map((m) => (
          <div class="linha" style={m.competencia === destaque ? "background:#FFF6E5;border-radius:8px;padding:4px 6px" : ""}>
            <div>
              <span class="titulo">{nomeDaCompetencia(m.competencia)}</span>
              <span class="pequeno">
                fatura paga {formatarBRL(m.pagamentos)} · compras {formatarBRL(m.despesas)}
              </span>
            </div>
            <span class={m.ok ? "sub receita" : "sub atencao"}>{m.ok ? "confere" : `diferença ${formatarBRL(m.diferenca)}`}</span>
          </div>
        ))}
      </section>

      <details class="cartao" open={compras.length === 0 || !!destaque}>
        <summary><h2 style="display:inline">Nova compra no cartão</h2></summary>
        <form class="campos" method="post" action="/sindico/cartao" enctype="multipart/form-data" onsubmit="this.querySelector('[type=submit]').disabled = true">
          <input type="hidden" name="chave" value={crypto.randomUUID()} />
          <label>
            Descrição para os moradores
            <input type="text" name="descricao" required minlength={2} maxlength={DESCRICAO_MAX} placeholder="Material da obra do portão" />
          </label>
          <label>
            Categoria
            <select name="categoria" required>
              {despesas.map((k) => (
                <option value={k.nome}>{k.nome}</option>
              ))}
            </select>
          </label>
          <div class="grade2">
            <label>
              Data da compra
              <input type="date" name="data_compra" required value={hoje} />
            </label>
            <label>
              Valor total (R$)
              <input type="text" name="valor" inputmode="decimal" required placeholder="1.200,00" />
            </label>
          </div>
          <div class="grade2">
            <label>
              Parcelas
              <input type="number" name="parcelas" min={1} max={PARCELAS_MAX} value="1" required />
            </label>
            <label>
              Vencimento da 1ª parcela
              <input type="date" name="vencimento" required />
            </label>
          </div>
          <span class="pequeno">
            As parcelas seguintes vencem no mesmo dia dos meses seguintes. Se o mês de alguma parcela já estiver fechado, ela entra no próximo
            mês aberto. O arredondamento em centavos vai na última parcela.
          </span>
          <label>
            Obra (opcional)
            <select name="obra">
              <option value="">Nenhuma</option>
              {ativas.map((o) => (
                <option value={String(o.id)}>{o.titulo}</option>
              ))}
            </select>
          </label>
          <label>
            Comprovante (PDF ou foto, opcional; vale para todas as parcelas)
            <input type="file" name="comprovante" accept="application/pdf,image/*" />
          </label>
          <button class="botao" type="submit">Lançar compra</button>
        </form>
      </details>

      <section class="cartao">
        <h2>Compras</h2>
        {compras.length === 0 && <span class="sub">Nenhuma compra lançada.</span>}
        {compras.map((k) => (
          <details>
            <summary class="linha" style="cursor:pointer">
              <div>
                <span class="titulo" style={k.canceladaEm ? "text-decoration:line-through;opacity:.6" : ""}>{k.descricao}</span>
                <span class="pequeno">
                  {formatarData(k.dataCompra, true)} · {k.categoria} ·{" "}
                  {k.resumo.total === 1 ? "à vista" : `${k.resumo.total}x: ${k.resumo.pagas} pagas, ${k.resumo.aVencer} a vencer`}
                  {k.obra ? ` · obra: ${k.obra.titulo}` : ""}
                  {k.canceladaEm ? ` · cancelada em ${formatarData(k.canceladaEm)} (${k.motivoCancelamento})` : ""}
                </span>
              </div>
              <span class="valor despesa">− {formatarBRL(k.valorTotal)}</span>
            </summary>
            <div style="display:flex;flex-direction:column;gap:6px;padding:8px 0 4px 8px">
              {k.parcelas.map((p) => (
                <a class="linha" href={`/sindico/lancamentos/${p.lancamentoId}`} style="text-decoration:none;color:inherit">
                  <span class="pequeno" style={p.estornada ? "text-decoration:line-through" : ""}>
                    {p.numero}/{k.resumo.total} · {formatarData(p.data)} {p.estornada ? "· estornada" : p.data <= hoje ? "· vencida" : "· a vencer"}
                  </span>
                  <span class="pequeno">{formatarBRL(p.valor)}</span>
                </a>
              ))}
              {!k.canceladaEm && k.resumo.aVencer > 0 && (
                <form class="campos" method="post" action={`/sindico/cartao/${k.id}/cancelar`} onsubmit="this.querySelector('[type=submit]').disabled = true">
                  <label>
                    Motivo do cancelamento
                    <input type="text" name="motivo" required minlength={3} maxlength={200} />
                  </label>
                  <span class="pequeno">Estorna as {k.resumo.aVencer} parcelas a vencer. As vencidas se corrigem pelo estorno de cada lançamento.</span>
                  <button class="botao secundario" type="submit">Cancelar compra</button>
                </form>
              )}
            </div>
          </details>
        ))}
      </section>
    </Layout>,
  );
});

cartao.post("/", async (c) => {
  const f = await c.req.parseBody();
  const valor = lerValor(String(f.valor ?? ""));
  const obraTexto = String(f.obra ?? "");
  const obraId = obraTexto ? Number(obraTexto) : null;
  if (obraId !== null && !Number.isInteger(obraId)) return c.redirect(ir({ erro: "Obra inválida." }), 303);
  let comprovante: ArquivoComprovante | undefined;
  const arquivo = f.comprovante;
  if (arquivo instanceof File && arquivo.size > 0) {
    const erro = validarComprovante(arquivo);
    if (erro) return c.redirect(ir({ erro }), 303);
    comprovante = { nome: arquivo.name, type: arquivo.type, bytes: await arquivo.arrayBuffer() };
  }
  const r = await registrarCompra(
    c.env,
    {
      chave: String(f.chave ?? ""),
      dataCompra: String(f.data_compra ?? ""),
      descricao: String(f.descricao ?? ""),
      categoria: String(f.categoria ?? ""),
      valorTotal: valor ?? 0,
      parcelas: Number(f.parcelas),
      primeiroVencimento: String(f.vencimento ?? ""),
      obraId,
    },
    c.get("usuario")!.id,
    comprovante,
  );
  if (!r.ok) return c.redirect(ir({ erro: r.erro }), 303);
  return c.redirect(ir({ ok: ["Compra lançada.", ...r.avisos].join(" ") }), 303);
});

cartao.post("/:id/cancelar", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.notFound();
  const f = await c.req.parseBody();
  const r = await cancelarCompra(c.env.DB, id, String(f.motivo ?? ""), c.get("usuario")!.id, hojeEmBrasilia());
  if (!r.ok) return c.redirect(ir({ erro: r.erro }), 303);
  return c.redirect(ir({ ok: `Compra cancelada: ${r.estornadas} ${r.estornadas === 1 ? "parcela estornada" : "parcelas estornadas"}.` }), 303);
});
