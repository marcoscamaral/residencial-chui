import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { formatarBRL } from "../domain/dinheiro";
import { competenciaAtual, formatarData, nomeDaCompetencia } from "../domain/calendario";
import { mesVizinho, totaisDoMes, type Conciliacao } from "../domain/lancamentos";
import { resumirMemo } from "../domain/pix";
import { listarCategorias } from "../dados/categorias";
import { anexarComprovante, comprovanteDoLancamento, despesasSemComprovante, justificarSemComprovante, type DespesaSemComprovante } from "../dados/comprovantes";
import {
  JUSTIFICATIVA_MAX,
  JUSTIFICATIVA_MIN,
  MOTIVO_HISTORICO,
  TEXTO_LIMITE_VALOR,
  situacaoSemComprovante,
} from "../domain/comprovantes";
import { validarComprovante } from "../domain/classificacao";
import { hojeEmBrasilia } from "../domain/calendario";
import { conciliacoes, estornar, listarDoMes, trocarCategoria, obterLancamento, ultimoMesComMovimento, type LancamentoTela } from "../dados/lancamentos";
import { recategorizarLote, TAMANHO_MAXIMO_LOTE_RECATEGORIZAR } from "../dados/recategorizar";
import { reaberturaPendente } from "../dados/reabertura";
import { CATEGORIA_A_CLASSIFICAR, CATEGORIA_CONTRIBUICAO, CATEGORIAS_ESPECIAIS, CONTRAPARTIDA } from "../domain/classificacao";

/** Lançamentos do mês, estorno e conciliação (montado em /sindico/lancamentos). */
export const lancamentos = new Hono<Ambiente>();

const FILTROS = [
  { id: "todos", nome: "Todos" },
  { id: "receitas", nome: "Receitas" },
  { id: "despesas", nome: "Despesas" },
  { id: "movimentacoes", nome: "Movimentações" },
] as const;

const resumoValor = (v: number) => (v < 0 ? "saída" : "entrada");

function passaFiltro(l: LancamentoTela, f: string) {
  if (f === "receitas") return l.tipo === "RECEITA";
  if (f === "despesas") return l.tipo === "DESPESA";
  if (f === "movimentacoes") return l.tipo === "MOVIMENTACAO";
  return true;
}

/** Categoria com fluxo próprio (contribuição, reembolso, contrapartida): não muda por reclassificação simples (#68). */
const fluxoProprio = (nome: string) => CATEGORIAS_ESPECIAIS.has(nome) || CONTRAPARTIDA[nome] !== undefined || nome === CATEGORIA_CONTRIBUICAO;

/** Pode entrar na re-categorização em lote (#68). */
const recategorizavel = (l: LancamentoTela) =>
  l.estornoDeId === null && !l.estornado && l.origem !== "SISTEMA" && l.categoria !== CATEGORIA_A_CLASSIFICAR && !fluxoProprio(l.categoria);

const NOME_TIPO = { DESPESA: "Despesas", RECEITA: "Receitas", MOVIMENTACAO: "Movimentações" } as const;

/** Select de categoria agrupado por tipo, sem as de fluxo próprio. */
function OpcoesCategoria(props: { categorias: { nome: string; tipo: keyof typeof NOME_TIPO }[]; atual?: string }) {
  return (
    <>
      {(["DESPESA", "RECEITA", "MOVIMENTACAO"] as const).map((t) => (
        <optgroup label={NOME_TIPO[t]}>
          {props.categorias
            .filter((k) => k.tipo === t && !fluxoProprio(k.nome) && k.nome !== CATEGORIA_A_CLASSIFICAR)
            .map((k) => (
              <option value={k.nome} selected={k.nome === props.atual}>{k.nome}</option>
            ))}
        </optgroup>
      ))}
    </>
  );
}

function Valor(props: { valor: number; riscado?: boolean }) {
  return (
    <span class={`valor ${props.valor < 0 ? "despesa" : "receita"}`} style={props.riscado ? "text-decoration:line-through;opacity:.6" : ""}>
      {props.valor < 0 ? "− " : "+ "}
      {formatarBRL(Math.abs(props.valor))}
    </span>
  );
}

export function CartaoConciliacao(props: { c: Conciliacao | undefined; competencia: string }) {
  const c = props.c;
  if (!c) {
    return (
      <section class="cartao">
        <h2>Conciliação</h2>
        <span class="sub">Nenhum extrato importado para {nomeDaCompetencia(props.competencia).toLowerCase()}.</span>
      </section>
    );
  }
  return (
    <section class="cartao" aria-label="Conciliação com o extrato">
      <div class="cab">
        <h2>Conciliação</h2>
        <span class={c.ok ? "sub receita" : "sub atencao"}>{c.ok ? "Confere com o extrato" : "Pendente"}</span>
      </div>
      <div class="grade2">
        <div class="linha"><div><span class="pequeno">Saldo no extrato</span><span class="titulo">{formatarBRL(c.saldoExtrato)}</span></div></div>
        <div class="linha"><div><span class="pequeno">Saldo no sistema</span><span class="titulo">{formatarBRL(c.saldoCalculado)}</span></div></div>
      </div>
      {c.diferenca !== 0 && <span class="atencao sub">Diferença: {formatarBRL(c.diferenca)}</span>}
      {c.pendentes > 0 && (
        <span class="sub">
          {c.pendentes} {c.pendentes === 1 ? "linha" : "linhas"} do mês a classificar ·{" "}
          <a class="acao" href="/sindico/extrato/classificar">Classificar</a>
        </span>
      )}
      {c.ignoradas > 0 && <span class="pequeno">{c.ignoradas} ignorada(s) no mês.</span>}
    </section>
  );
}

lancamentos.get("/", async (c) => {
  const pedido = c.req.query("mes");
  const competencia =
    pedido && /^\d{4}-(0[1-9]|1[0-2])$/.test(pedido) ? pedido : (await ultimoMesComMovimento(c.env.DB)) ?? competenciaAtual();
  const filtro = FILTROS.some((f) => f.id === c.req.query("f")) ? c.req.query("f")! : "todos";
  const [lista, [conc], semComprovante, categorias, fechada, reaberta] = await Promise.all([
    listarDoMes(c.env.DB, competencia),
    conciliacoes(c.env.DB, competencia),
    despesasSemComprovante(c.env.DB, competencia),
    listarCategorias(c.env.DB),
    c.env.DB.prepare("SELECT 1 FROM competencia WHERE ano_mes = ?1 AND status = 'FECHADA'").bind(competencia).first(),
    reaberturaPendente(c.env.DB, competencia),
  ]);
  const elegiveis = lista.filter((l) => passaFiltro(l, filtro) && recategorizavel(l)).length;
  const totais = totaisDoMes(lista);
  const url = (mes: string, f = filtro) => `/sindico/lancamentos?mes=${mes}${f === "todos" ? "" : `&f=${f}`}`;

  return c.html(
    <Layout titulo="Lançamentos" aba="lancamentos">
      <header class="topo">
        <h1>Lançamentos</h1>
        <div style="display:flex;gap:8px">
          <a class="botao secundario" href="/sindico/cartao">Cartão</a>
          <a class="botao secundario" href="/sindico/extrato/importar">Importar extrato</a>
        </div>
      </header>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />

      <nav class="item linha" aria-label="Mês" style="padding:0 4px">
        <a class="botao secundario" style="border:0" href={url(mesVizinho(competencia, -1))} aria-label="Mês anterior">‹</a>
        <span class="titulo" style="font-weight:600">{nomeDaCompetencia(competencia)}</span>
        <a class="botao secundario" style="border:0" href={url(mesVizinho(competencia, 1))} aria-label="Próximo mês">›</a>
      </nav>

      <div style="display:flex;gap:8px;flex-wrap:wrap">
        {FILTROS.map((f) => (
          <a
            href={url(competencia, f.id)}
            class="botao secundario"
            style={f.id === filtro ? "background:var(--texto);color:#fff;border-color:var(--texto);border-radius:99px" : "border-radius:99px"}
          >
            {f.nome}
          </a>
        ))}
      </div>

      <section class="cartao" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">
        <div class="indicador" style="border:0;padding:0"><span class="rot">Receitas</span><span class="valor receita" style="font-size:15px">{formatarBRL(totais.receitas)}</span></div>
        <div class="indicador" style="border:0;padding:0"><span class="rot">Despesas</span><span class="valor despesa" style="font-size:15px">{formatarBRL(totais.despesas)}</span></div>
        <div class="indicador" style="border:0;padding:0"><span class="rot">Resultado</span><span class="valor" style="font-size:15px">{formatarBRL(totais.resultado)}</span></div>
      </section>

      <CartaoConciliacao c={conc} competencia={competencia} />
      {pendentesComprovante(semComprovante) > 0 && (
        <a class="aviso info linha" href={`/sindico/lancamentos/sem-comprovante?mes=${competencia}`} style="text-decoration:none">
          <span>
            {pendentesComprovante(semComprovante)} {pendentesComprovante(semComprovante) === 1 ? "despesa" : "despesas"} sem comprovante
          </span>
          <strong>Resolver ›</strong>
        </a>
      )}

      {fechada ? (
        <div class="aviso info">
          Mês fechado: correções entram na data de hoje. Para corrigir na data original, reabra o mês em{" "}
          <a class="acao" href={`/sindico/fechamento?mes=${competencia}`}>Fechamento</a>.
        </div>
      ) : reaberta ? (
        <div class="aviso info">Mês reaberto para correção ({reaberta.motivo}): reclassificações entram na data original.</div>
      ) : null}

      {elegiveis > 0 && (
        <details class="cartao">
          <summary><h2 style="display:inline">Re-categorizar vários</h2></summary>
          <form id="lote" class="campos" method="post" action="/sindico/lancamentos/lote" onsubmit="this.querySelector('[type=submit]').disabled = true">
            <input type="hidden" name="voltar" value={url(competencia)} />
            <span class="pequeno">
              Marque os lançamentos na lista (até {TAMANHO_MAXIMO_LOTE_RECATEGORIZAR}) e escolha a nova categoria. Cada um é estornado e lançado de novo
              {fechada ? " na data de hoje" : " na data original"}; comprovante, justificativa, obra e reembolso acompanham.
            </span>
            <label>
              Nova categoria
              <select name="categoria" required>
                <option value="">Escolha…</option>
                <OpcoesCategoria categorias={categorias} />
              </select>
            </label>
            <button class="botao" type="submit">Re-categorizar marcados</button>
          </form>
        </details>
      )}

      <div class="lista">
        {lista.filter((l) => passaFiltro(l, filtro)).length === 0 && <span class="sub">Nenhum lançamento.</span>}
        {lista
          .filter((l) => passaFiltro(l, filtro))
          .map((l) => (
            <div style="display:flex;align-items:center;gap:8px">
            {elegiveis > 0 &&
              (recategorizavel(l) ? (
                <input type="checkbox" name="ids" value={String(l.id)} form="lote" aria-label={`Marcar ${l.descricao}`} style="width:20px;height:20px;flex:none;accent-color:#1F6F54" />
              ) : (
                <span style="width:20px;flex:none" />
              ))}
            <a class="item linha" style="flex:1;min-width:0" href={`/sindico/lancamentos/${l.id}`}>
              <div>
                <span
                  class={`titulo${l.categoria === "A classificar" && !l.estornado ? " atencao" : ""}`}
                  style={l.estornado ? "text-decoration:line-through;opacity:.6" : ""}
                >
                  {l.categoria === "A classificar" && !l.estornado ? `A classificar · ${resumoValor(l.valor)}` : l.descricao}
                </span>
                <span class="pequeno">
                  {formatarData(l.data, true)} · {l.categoria}
                  {l.conta !== 1 ? ` · ${l.contaNome}` : ""}
                  {l.unidadeId ? ` · Casa ${l.unidadeId}` : ""}
                  {l.tipo === "DESPESA" && l.estornoDeId === null ? (l.comprovante ? " · comprovante" : " · sem comprovante") : ""}
                  {l.estornado ? " · estornado" : ""}
                </span>
              </div>
              <Valor valor={l.valor} riscado={l.estornado} />
            </a>
            </div>
          ))}
      </div>
      <p class="pequeno" style="margin:4px 2px 0;line-height:1.45">
        Lançamentos não são apagados. Para corrigir, abra o lançamento e use <strong>Estornar</strong>: o original fica no
        histórico.
      </p>
    </Layout>,
  );
});

/** Despesas que ainda bloqueiam o fechamento: acima de R$ 100,00 ou sem justificativa (#54). */
function pendentesComprovante(lista: DespesaSemComprovante[]): number {
  return lista.filter((d) => d.situacao === "FALTA" || d.situacao === "A_JUSTIFICAR").length;
}

/** Formulário de justificativa (despesa de até R$ 100,00 sem comprovante, #54). */
function FormJustificativa(props: { id: number; atual: string | null; voltar: string }) {
  return (
    <form class="campos" method="post" action={`/sindico/lancamentos/${props.id}/justificativa`} onsubmit="this.querySelector('[type=submit]').disabled = true">
      <input type="hidden" name="voltar" value={props.voltar} />
      <label>
        Justificativa (aparece na prestação de contas)
        <textarea name="justificativa" rows={2} required minlength={JUSTIFICATIVA_MIN} maxlength={JUSTIFICATIVA_MAX} placeholder="Ex.: Caixinha de Natal do coletor de lixo">
          {props.atual ?? ""}
        </textarea>
      </label>
      <button class="botao secundario" type="submit">{props.atual ? "Trocar justificativa" : "Justificar"}</button>
    </form>
  );
}

/** RN07 + #54: despesas sem comprovante do mês — pendentes (anexar ou justificar) e dispensadas (com o motivo). */
lancamentos.get("/sem-comprovante", async (c) => {
  const mes = c.req.query("mes");
  const competencia = mes && /^\d{4}-(0[1-9]|1[0-2])$/.test(mes) ? mes : ((await ultimoMesComMovimento(c.env.DB)) ?? competenciaAtual());
  const lista = await despesasSemComprovante(c.env.DB, competencia);
  const voltar = c.req.query("voltar")?.startsWith("/sindico/") ? c.req.query("voltar")! : `/sindico/lancamentos?mes=${competencia}`;
  const aqui = `/sindico/lancamentos/sem-comprovante?mes=${competencia}&voltar=${encodeURIComponent(voltar)}`;
  const pendentes = lista.filter((d) => d.situacao === "FALTA" || d.situacao === "A_JUSTIFICAR");
  const dispensadas = lista.filter((d) => d.situacao === "HISTORICO" || d.situacao === "JUSTIFICADA");
  return c.html(
    <Layout titulo="Despesas sem comprovante" aba="lancamentos">
      <a class="voltar" href={voltar}>‹ Voltar</a>
      <header class="topo">
        <div>
          <span class="sub">{nomeDaCompetencia(competencia)}</span>
          <h1>Sem comprovante</h1>
        </div>
      </header>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />
      {lista.length === 0 && <div class="aviso ok">Todas as despesas do mês têm comprovante.</div>}
      {lista.length > 0 && pendentes.length === 0 && <div class="aviso ok">Nada bloqueia o fechamento: as despesas abaixo estão dispensadas de comprovante.</div>}
      {pendentes.length > 0 && (
        <section class="cartao">
          <h2>Pendentes</h2>
          <span class="pequeno">
            Despesa de até {TEXTO_LIMITE_VALOR} pode ficar sem comprovante com uma justificativa. Acima disso, anexe o comprovante.
          </span>
          <div class="lista">
            {pendentes.map((d) => (
              <div class="item">
                <a class="linha" href={`/sindico/lancamentos/${d.id}`} style="text-decoration:none;color:inherit">
                  <div>
                    <span class="titulo">{d.descricao}</span>
                    <span class="pequeno">
                      {formatarData(d.data, true)} · {d.categoria} · anexar ›
                    </span>
                  </div>
                  <Valor valor={d.valor} />
                </a>
                {d.situacao === "A_JUSTIFICAR" && <FormJustificativa id={d.id} atual={d.justificativa} voltar={aqui} />}
              </div>
            ))}
          </div>
        </section>
      )}
      {dispensadas.length > 0 && (
        <section class="cartao">
          <h2>Dispensadas</h2>
          <div class="lista">
            {dispensadas.map((d) => (
              <div class="item">
                <a class="linha" href={`/sindico/lancamentos/${d.id}`} style="text-decoration:none;color:inherit">
                  <div>
                    <span class="titulo">{d.descricao}</span>
                    <span class="pequeno">
                      {formatarData(d.data, true)} · {d.categoria} · <span class="selo">Sem comprovante</span>
                    </span>
                    <span class="pequeno">Motivo: {d.situacao === "HISTORICO" ? MOTIVO_HISTORICO : d.justificativa}</span>
                  </div>
                  <Valor valor={d.valor} />
                </a>
              </div>
            ))}
          </div>
        </section>
      )}
    </Layout>,
  );
});

lancamentos.post("/:id/justificativa", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.notFound();
  const form = await c.req.parseBody();
  const voltar = String(form.voltar ?? "").startsWith("/sindico/") ? String(form.voltar) : `/sindico/lancamentos/${id}`;
  const sep = voltar.includes("?") ? "&" : "?";
  const r = await justificarSemComprovante(c.env.DB, id, String(form.justificativa ?? ""), c.get("usuario")!.id);
  if (!r.ok) return c.redirect(`${voltar}${sep}erro=${encodeURIComponent(r.erro)}`, 303);
  return c.redirect(`${voltar}${sep}ok=${encodeURIComponent("Justificativa gravada.")}`, 303);
});

lancamentos.get("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const dados = Number.isInteger(id) ? await obterLancamento(c.env.DB, id) : undefined;
  if (!dados) return c.notFound();
  const l = dados.lancamento;
  const ativo = l.estornoDeId === null && !l.estornado;
  // Do extrato: corrige-se reclassificando (o movimento continua no caixa). Manual: estorno.
  const podeReclassificar = ativo && l.linhaExtratoId !== null;
  const podeEstornar = ativo && l.linhaExtratoId === null && l.origem !== "SISTEMA";
  // #68: troca também de tipo (o sinal precisa combinar); categorias com fluxo próprio ficam de fora.
  const podeTrocar = podeEstornar && !fluxoProprio(l.categoria) && l.categoria !== CATEGORIA_A_CLASSIFICAR;
  const categorias = podeTrocar
    ? (await listarCategorias(c.env.DB)).filter((k) => k.tipo === "MOVIMENTACAO" || (k.tipo === "RECEITA" ? l.valor > 0 : l.valor < 0))
    : [];
  const contrapartidas = dados.mesmaLinha.filter((x) => x.id !== l.id && !x.estornado);
  const comp = await comprovanteDoLancamento(c.env.DB, l.id);
  const situacao = situacaoSemComprovante({ data: l.data, valor: l.valor, justificativa: comp.justificativa });

  return c.html(
    <Layout titulo="Lançamento" aba="lancamentos">
      <a class="voltar" href={`/sindico/lancamentos?mes=${l.data.slice(0, 7)}`}>‹ Lançamentos</a>
      <h1>{l.descricao}</h1>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />
      <section class="cartao">
        <div class="linha">
          <div>
            <span class="titulo">{formatarData(l.data)}</span>
            <span class="pequeno">
              {l.categoria} · conta {l.contaNome}
              {l.unidadeId ? ` · Casa ${l.unidadeId}` : ""}
            </span>
          </div>
          <Valor valor={l.valor} riscado={l.estornado} />
        </div>
        <span class="pequeno">
          Origem: {{ OFX: "extrato do banco", MANUAL: "lançamento manual", CARGA: "carga inicial", SISTEMA: "automático (extrato)" }[l.origem]}
          {l.estornoDeId ? " · estorno de outro lançamento" : ""}
          {l.estornado ? " · estornado" : ""}
        </span>
        {dados.memo && (
          <div class="aviso info" style="word-break:break-word">
            Extrato (só o síndico vê): {resumirMemo(dados.memo)}
          </div>
        )}
        {l.comprovante && (
          <a class="botao secundario" href={`/sindico/comprovantes/${l.id}`} target="_blank" rel="noopener">
            Ver comprovante
          </a>
        )}
        {l.estornoDeId && <a class="acao" href={`/sindico/lancamentos/${l.estornoDeId}`}>Ver lançamento original</a>}
      </section>

      {ativo && l.tipo === "DESPESA" && !l.comprovante && comp.exige && (
        <section class="cartao">
          <h2>Sem comprovante</h2>
          {situacao === "HISTORICO" && <span class="pequeno">Dispensado: {MOTIVO_HISTORICO.toLowerCase()}. Anexar o comprovante continua possível.</span>}
          {situacao === "FALTA" && <span class="pequeno">Acima de {TEXTO_LIMITE_VALOR}: anexe o comprovante para fechar o mês.</span>}
          {(situacao === "A_JUSTIFICAR" || situacao === "JUSTIFICADA") &&
            (comp.fechado ? (
              <span class="pequeno">Justificativa: {comp.justificativa ?? "—"} (mês fechado)</span>
            ) : (
              <>
                <span class="pequeno">Até {TEXTO_LIMITE_VALOR}: pode ficar sem comprovante com uma justificativa, que aparece na prestação de contas.</span>
                <FormJustificativa id={l.id} atual={comp.justificativa} voltar={`/sindico/lancamentos/${l.id}`} />
              </>
            ))}
        </section>
      )}

      {ativo && l.tipo === "DESPESA" && (
        <details class="cartao" open={!l.comprovante}>
          <summary><h2 style="display:inline">{l.comprovante ? "Trocar comprovante" : "Anexar comprovante"}</h2></summary>
          <form class="campos" method="post" action={`/sindico/lancamentos/${l.id}/comprovante`} enctype="multipart/form-data">
            <label>
              Arquivo (PDF ou foto, até 10 MB)
              <input type="file" name="comprovante" accept="application/pdf,image/*" required />
            </label>
            <span class="pequeno">O lançamento não muda; os moradores verão o comprovante quando o mês for publicado.</span>
            <button class="botao" type="submit">Enviar</button>
          </form>
        </details>
      )}

      {podeReclassificar && (
        <a class="botao largo" href={`/sindico/extrato/classificar/${l.linhaExtratoId}`}>
          {l.categoria === "A classificar" ? "Classificar" : "Reclassificar"}
        </a>
      )}

      {podeTrocar && (
        <details class="cartao" open>
          <summary><h2 style="display:inline">Reclassificar</h2></summary>
          <form class="campos" method="post" action={`/sindico/lancamentos/${l.id}/reclassificar`} onsubmit="this.querySelector('[type=submit]').disabled = true">
            <label>
              Categoria
              <select name="categoria" required>
                <OpcoesCategoria categorias={categorias} atual={l.categoria} />
              </select>
            </label>
            <label>
              Descrição para os moradores
              <input type="text" name="descricao" maxlength={80} value={l.descricao} />
            </label>
            <span class="pequeno">
              O lançamento atual é estornado e o novo entra no lugar; reembolso e comprovante acompanham. Escolher uma categoria de outro grupo
              troca o tipo (ex.: movimentação lançada por engano vira despesa).
            </span>
            <button class="botao" type="submit">Salvar</button>
          </form>
        </details>
      )}

      {podeEstornar && (
        <details class="cartao">
          <summary><h2 style="display:inline">Estornar</h2></summary>
          <form class="campos" method="post" action={`/sindico/lancamentos/${l.id}/estornar`} onsubmit="this.querySelector('[type=submit]').disabled = true">
            <span class="sub">
              Cria o lançamento inverso
              {contrapartidas.length ? ` (e estorna a contrapartida na conta ${contrapartidas.map((x) => x.contaNome).join(", ")})` : ""}
.
            </span>
            <label>
              Motivo
              <input type="text" name="motivo" required minlength={3} maxlength={200} />
            </label>
            <button class="botao" type="submit">Estornar</button>
          </form>
        </details>
      )}
    </Layout>,
  );
});

lancamentos.post("/:id/estornar", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.notFound();
  const form = await c.req.parseBody();
  const r = await estornar(c.env.DB, id, String(form.motivo ?? ""), c.get("usuario")!.id);
  if (!r.ok) return c.redirect(`/sindico/lancamentos/${id}?erro=${encodeURIComponent(r.erro)}`, 303);
  const msg = r.reabriuLinha ? "Estornado. A linha do extrato voltou para a fila." : "Estornado.";
  return c.redirect(`/sindico/lancamentos/${id}?ok=${encodeURIComponent(msg)}`, 303);
});

lancamentos.post("/lote", async (c) => {
  const form = await c.req.parseBody({ all: true });
  const voltar = String(form.voltar ?? "").startsWith("/sindico/lancamentos") ? String(form.voltar) : "/sindico/lancamentos";
  const sep = voltar.includes("?") ? "&" : "?";
  const bruto = form.ids;
  const ids = (Array.isArray(bruto) ? bruto : bruto === undefined ? [] : [bruto]).map((x) => Number(x));
  const r = await recategorizarLote(c.env.DB, ids, String(form.categoria ?? ""), c.get("usuario")!.id, hojeEmBrasilia());
  if (!r.ok) return c.redirect(`${voltar}${sep}erro=${encodeURIComponent(r.erro)}`, 303);
  const partes = [`${r.alterados} ${r.alterados === 1 ? "lançamento re-categorizado" : "lançamentos re-categorizados"}`];
  if (r.ignorados.length) {
    const motivos = [...new Set(r.ignorados.map((x) => x.motivo))].join("; ");
    partes.push(`${r.ignorados.length} ${r.ignorados.length === 1 ? "ficou" : "ficaram"} como estava(m) (${motivos})`);
  }
  const msg = `${partes.join(". ")}.`;
  return c.redirect(`${voltar}${sep}${r.alterados ? "ok" : "erro"}=${encodeURIComponent(msg)}`, 303);
});

lancamentos.post("/:id/reclassificar", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.notFound();
  const form = await c.req.parseBody();
  const r = await trocarCategoria(
    c.env.DB,
    id,
    { categoria: String(form.categoria ?? ""), descricao: String(form.descricao ?? "") },
    c.get("usuario")!.id,
    hojeEmBrasilia(),
  );
  if (!r.ok) return c.redirect(`/sindico/lancamentos/${id}?erro=${encodeURIComponent(r.erro)}`, 303);
  return c.redirect(`/sindico/lancamentos/${r.novoId}?ok=${encodeURIComponent("Reclassificado.")}`, 303);
});

lancamentos.post("/:id/comprovante", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.notFound();
  const arquivo = (await c.req.parseBody()).comprovante;
  if (!(arquivo instanceof File) || arquivo.size === 0) {
    return c.redirect(`/sindico/lancamentos/${id}?erro=${encodeURIComponent("Escolha o arquivo.")}`, 303);
  }
  const erro = validarComprovante(arquivo);
  if (erro) return c.redirect(`/sindico/lancamentos/${id}?erro=${encodeURIComponent(erro)}`, 303);
  const r = await anexarComprovante(c.env, id, { nome: arquivo.name, type: arquivo.type, bytes: await arquivo.arrayBuffer() }, c.get("usuario")!.id);
  if (!r.ok) return c.redirect(`/sindico/lancamentos/${id}?erro=${encodeURIComponent(r.erro)}`, 303);
  return c.redirect(`/sindico/lancamentos/${id}?ok=${encodeURIComponent(r.trocou ? "Comprovante trocado." : "Comprovante anexado.")}`, 303);
});
