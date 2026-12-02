import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { formatarBRL } from "../domain/dinheiro";
import { formatarData, nomeDaCompetencia } from "../domain/calendario";
import { ordenarPorPeriodo } from "../domain/importacao";
import type { ExtratoOfx } from "../domain/ofx";
import { CATEGORIA_CONTRIBUICAO, CATEGORIAS_ESPECIAIS, validarComprovante, type Classificacao } from "../domain/classificacao";
import { listarCategorias } from "../dados/categorias";
import {
  carregarContexto,
  classificarLinha,
  confirmarSugestoes,
  lancamentosDaLinha,
  listarPendentes,
  obterLinha,
  proximaPendente,
  sugestaoPara,
  TAMANHO_MAXIMO_LOTE,
  type ArquivoComprovante,
} from "../dados/classificacao";
import type { Sugestao } from "../domain/sugestao";
import { resumirMemo } from "../domain/pix";
import { contarPendentes, importarExtrato, importarPosicao, lerArquivo, ultimasImportacoes, type ResultadoImportacao } from "../dados/extrato";

/** Extrato do banco (montado em /sindico/extrato; acesso só do síndico). */
export const extrato = new Hono<Ambiente>();

const TAMANHO_MAXIMO = 2 * 1024 * 1024;

extrato.get("/importar", async (c) => {
  const [importacoes, pendentes] = await Promise.all([ultimasImportacoes(c.env.DB), contarPendentes(c.env.DB)]);
  return c.html(
    <Layout titulo="Importar extrato" aba="lancamentos">
      <a class="voltar" href="/sindico">‹ Painel</a>
      <h1>Importar extrato</h1>
      <section class="cartao">
        <span class="sub">
          No app do Nubank: Conta › Extrato › exportar em <strong>OFX</strong>, um arquivo por mês. Pode enviar vários de
          uma vez; linhas já importadas são ignoradas.
        </span>
        <form class="campos" method="post" action="/sindico/extrato/importar" enctype="multipart/form-data">
          <label>
            Arquivos OFX
            <input type="file" name="arquivos" accept=".ofx,application/x-ofx" multiple required />
          </label>
          <button class="botao" type="submit">
            Importar
          </button>
        </form>
      </section>
      {pendentes > 0 && (
        <a class="botao largo" href="/sindico/extrato/classificar">
          Classificar {pendentes} {pendentes === 1 ? "linha" : "linhas"}
        </a>
      )}
      <section class="cartao">
        <h2>Últimas importações</h2>
        {importacoes.length === 0 && <span class="sub">Nenhum extrato importado ainda.</span>}
        {importacoes.map((i) => (
          <div class="linha">
            <div>
              <span class="titulo">{nomeDaCompetencia(i.periodo_inicio.slice(0, 7))}</span>
              <span class="pequeno">
                {formatarData(i.periodo_inicio, true)} a {formatarData(i.periodo_fim, true)} · {i.linhas} novas · enviado em{" "}
                {formatarData(i.importado_em)}
              </span>
            </div>
            <span class="valor">{formatarBRL(i.saldo_final_arquivo)}</span>
          </div>
        ))}
      </section>
    </Layout>,
  );
});

extrato.post("/importar", async (c) => {
  const form = await c.req.parseBody({ all: true });
  const enviados = ([] as unknown[]).concat(form.arquivos ?? []).filter((f): f is File => f instanceof File && f.size > 0);
  const usuarioId = c.get("usuario")!.id;

  const resultados: ResultadoImportacao[] = [];
  const lidos: { nome: string; bytes: ArrayBuffer; extrato: ExtratoOfx }[] = [];
  for (const f of enviados) {
    if (f.size > TAMANHO_MAXIMO) {
      resultados.push({ ok: false, nome: f.name, erro: "Arquivo maior que 2 MB." });
      continue;
    }
    const bytes = await f.arrayBuffer();
    const lido = lerArquivo({ nome: f.name, bytes });
    if (!lido.ok) resultados.push({ ok: false, nome: f.name, erro: lido.erro });
    else if ("somentePosicao" in lido) resultados.push(await importarPosicao(c.env.DB, f.name, lido.somentePosicao, usuarioId));
    else lidos.push({ nome: f.name, bytes, extrato: lido.extrato });
  }

  // Importa em ordem de data: o saldo de cada mês depende do anterior.
  for (const a of ordenarPorPeriodo(lidos)) {
    resultados.push(await importarExtrato(c.env, a, a.extrato, usuarioId));
  }
  const pendentes = await contarPendentes(c.env.DB);

  return c.html(
    <Layout titulo="Importação" aba="lancamentos">
      <a class="voltar" href="/sindico/extrato/importar">‹ Importar extrato</a>
      <h1>Resultado da importação</h1>
      {enviados.length === 0 && <div class="aviso erro">Nenhum arquivo enviado.</div>}
      <div class="lista">
        {resultados.map((r) =>
          r.ok && "somentePosicao" in r ? (
            <section class="cartao">
              <div class="cab">
                <h2>Fundo de reserva</h2>
                <span class="sub">{r.nome}</span>
              </div>
              <span class="sub">
                Saldo da aplicação em {formatarData(r.somentePosicao.data)}: {formatarBRL(r.somentePosicao.valor)} · card do fundo atualizado
              </span>
            </section>
          ) : r.ok ? (
            <section class="cartao">
              <div class="cab">
                <h2>{nomeDaCompetencia(r.plano.competencia)}</h2>
                <span class="sub">{r.nome}</span>
              </div>
              <span class="sub">
                {formatarData(r.extrato.inicio)} a {formatarData(r.extrato.fim)} · saldo final {formatarBRL(r.extrato.saldoFinal)}
              </span>
              <span class="sub">
                {r.plano.novas.length} {r.plano.novas.length === 1 ? "linha nova" : "linhas novas"}
                {r.plano.repetidas ? ` · ${r.plano.repetidas} já importadas` : ""}
                {r.automaticas ? ` · ${r.automaticas} classificadas automaticamente` : ""}
                {r.aClassificar ? ` · ${r.aClassificar} a classificar` : ""}
                {r.plano.estornos.size ? ` · ${r.plano.estornos.size} de estorno do banco` : ""}
                {r.plano.rendimento ? ` · rendimento ${formatarBRL(r.plano.rendimento)} lançado` : ""}
              </span>
              {r.extrato.saldoAplicacao && (
                <span class="sub">
                  Saldo da aplicação em {formatarData(r.extrato.saldoAplicacao.data)}: {formatarBRL(r.extrato.saldoAplicacao.valor)} · card do fundo atualizado
                </span>
              )}
            </section>
          ) : (
            <div class="aviso erro" role="alert">
              <strong>{r.nome}</strong>: {r.erro}
            </div>
          ),
        )}
      </div>
      {pendentes > 0 ? (
        <a class="botao largo" href="/sindico/extrato/classificar">
          Classificar {pendentes} {pendentes === 1 ? "linha" : "linhas"}
        </a>
      ) : (
        <div class="aviso ok">Nenhuma linha aguardando classificação.</div>
      )}
    </Layout>,
  );
});

// ===== Fila de classificação =====

function textoSugestao(s: Sugestao): string {
  const c = s.classificacao;
  if (!c) return s.motivo;
  const o =
    c.tipo === "CONTRIBUICAO"
      ? `Contribuição · Casa ${c.unidadeId}`
      : c.tipo === "REEMBOLSO"
        ? `Pagamento de reembolso · Casa ${c.unidadeId}`
        : c.tipo === "A_CLASSIFICAR"
          ? "A classificar"
          : `${c.categoria} · “${c.descricao}”`;
  return `${o} (${s.motivo})`;
}

/** Campos ocultos para confirmar a sugestão com um clique. */
function CamposSugestao(props: { c: Classificacao }) {
  const c = props.c;
  if (c.tipo === "CONTRIBUICAO")
    return (
      <>
        <input type="hidden" name="tipo" value="CONTRIBUICAO" />
        <input type="hidden" name="unidade" value={String(c.unidadeId)} />
        <input type="hidden" name="aprender_pagador" value="1" />
      </>
    );
  if (c.tipo === "REEMBOLSO")
    return (
      <>
        <input type="hidden" name="tipo" value="REEMBOLSO" />
        <input type="hidden" name="unidade" value={String(c.unidadeId)} />
      </>
    );
  if (c.tipo === "A_CLASSIFICAR") return <input type="hidden" name="tipo" value="A_CLASSIFICAR" />;
  return (
    <>
      <input type="hidden" name="tipo" value={c.tipo} />
      <input type="hidden" name="categoria" value={c.categoria} />
      <input type="hidden" name="descricao" value={c.descricao} />
    </>
  );
}

function Valor(props: { valor: number }) {
  return (
    <span class={`valor ${props.valor < 0 ? "despesa" : "receita"}`}>
      {props.valor < 0 ? "− " : "+ "}
      {formatarBRL(Math.abs(props.valor))}
    </span>
  );
}

extrato.get("/classificar", async (c) => {
  const [linhas, total, ctx] = await Promise.all([
    listarPendentes(c.env.DB),
    contarPendentes(c.env.DB),
    carregarContexto(c.env.DB),
  ]);
  const itens = linhas.map((l) => ({ l, s: sugestaoPara(l, ctx) }));
  const comSugestao = itens.filter((i) => i.s?.classificacao);
  const marcadas = new Set(comSugestao.filter((i) => !i.s!.conferir).slice(0, TAMANHO_MAXIMO_LOTE));
  return c.html(
    <Layout titulo="Classificar" aba="lancamentos">
      <a class="voltar" href="/sindico">‹ Painel</a>
      <header class="topo">
        <div>
          <span class="sub">Extrato</span>
          <h1>Classificar</h1>
        </div>
        <span class="sub">{total} pendentes</span>
      </header>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />
      {total === 0 && <div class="aviso ok">Tudo classificado.</div>}
      <form method="post" action="/sindico/extrato/classificar/lote" class="lista">
        {comSugestao.length > 0 && (
          <div class="aviso info">
            {comSugestao.length} {comSugestao.length === 1 ? "linha tem" : "linhas têm"} sugestão. As marcadas com “Confira”
            vêm desmarcadas. Revise, ajuste as marcações e confirme (até {TAMANHO_MAXIMO_LOTE} por vez).
          </div>
        )}
        {itens.map(({ l, s }, i) => (
          <div class="item linha">
            {s?.classificacao && (
              <input
                type="checkbox"
                name="ids"
                value={String(l.id)}
                checked={marcadas.has(itens[i]!)}
                aria-label="Confirmar sugestão"
                style="width:20px;height:20px;flex:none"
              />
            )}
            <a href={`/sindico/extrato/classificar/${l.id}`} style="flex:1;min-width:0;text-decoration:none;color:inherit;display:flex;flex-direction:column;gap:2px">
              <span class="titulo" style="word-break:break-word">{resumirMemo(l.memo) || "(sem descrição)"}</span>
              <span class="pequeno">{formatarData(l.data)}</span>
              {s && (
                <span class={s.classificacao && !s.conferir ? "pequeno receita" : "pequeno atencao"}>
                  {s.classificacao ? (s.conferir ? "Confira: " : "Sugestão: ") : ""}
                  {textoSugestao(s)}
                </span>
              )}
            </a>
            <Valor valor={l.valor} />
          </div>
        ))}
        {comSugestao.length > 0 && (
          <button class="botao largo" type="submit">
            Confirmar sugestões marcadas
          </button>
        )}
      </form>
      {total > linhas.length && <span class="sub">Mostrando as {linhas.length} mais antigas.</span>}
    </Layout>,
  );
});

extrato.post("/classificar/lote", async (c) => {
  const form = await c.req.parseBody({ all: true });
  const ids = ([] as unknown[]).concat(form.ids ?? []).map(Number).filter(Number.isInteger);
  const r = await confirmarSugestoes(c.env.DB, ids, c.get("usuario")!.id);
  const msg = `${r.confirmadas} ${r.confirmadas === 1 ? "linha classificada" : "linhas classificadas"}.`;
  return c.redirect(`/sindico/extrato/classificar?ok=${encodeURIComponent(msg)}`, 303);
});

extrato.get("/classificar/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const linha = Number.isInteger(id) ? await obterLinha(c.env.DB, id) : null;
  if (!linha) return c.notFound();
  const categorias = (await listarCategorias(c.env.DB)).filter(
    (k) => k.nome !== CATEGORIA_CONTRIBUICAO && !CATEGORIAS_ESPECIAIS.has(k.nome),
  );
  const credito = linha.valor > 0;
  const opcoes = (tipo: string) => categorias.filter((k) => k.tipo === tipo);
  const [ctx, atuais] = await Promise.all([carregarContexto(c.env.DB), lancamentosDaLinha(c.env.DB, linha.id)]);
  const pendente = linha.status !== "CLASSIFICADA";
  const sugestao = pendente ? sugestaoPara(linha, ctx) : undefined;
  const saldoPorCasa = new Map<number, number>();
  for (const r of ctx.reembolsosAbertos ?? []) saldoPorCasa.set(r.unidadeId, (saldoPorCasa.get(r.unidadeId) ?? 0) + r.saldo);

  return c.html(
    <Layout titulo="Classificar linha" aba="lancamentos">
      {linha.status === "CLASSIFICADA" ? (
        <a class="voltar" href={`/sindico/lancamentos?mes=${linha.data.slice(0, 7)}`}>‹ Lançamentos</a>
      ) : (
        <a class="voltar" href="/sindico/extrato/classificar">‹ Fila</a>
      )}
      <h1>{linha.status === "CLASSIFICADA" ? "Reclassificar" : "Classificar"}</h1>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />

      <section class="cartao">
        <div class="linha">
          <div>
            <span class="titulo">{formatarData(linha.data)}</span>
            <span class="pequeno">Descrição no extrato (só o síndico vê)</span>
          </div>
          <Valor valor={linha.valor} />
        </div>
        <div class="aviso info" style="word-break:break-word">{linha.memo || "(sem descrição)"}</div>
        {!pendente && (
          <div class="aviso ok">
            Classificada como:{" "}
            {atuais
              .filter((l) => l.conta === "Corrente")
              .map((l) => `${l.categoria} · “${l.descricao}”${l.unidadeId ? ` · Casa ${l.unidadeId}` : ""}`)
              .join("; ")}
            . Para mudar, escolha abaixo: a classificação anterior é estornada e a nova entra no lugar.
          </div>
        )}
      </section>

      {sugestao && (
        <section class="cartao">
          <h2>{sugestao.classificacao ? (sugestao.conferir ? "Sugestão (confira)" : "Sugestão") : "Atenção"}</h2>
          <span class={sugestao.classificacao ? "sub" : "sub atencao"}>{textoSugestao(sugestao)}</span>
          {sugestao.classificacao && (
            <form method="post" action={`/sindico/extrato/classificar/${linha.id}`}>
              <input type="hidden" name="versao" value={linha.versao ?? ""} />
              <CamposSugestao c={sugestao.classificacao} />
              <button class="botao largo" type="submit">Confirmar sugestão</button>
            </form>
          )}
        </section>
      )}

      {(
        <>
          {!pendente && (
            <form method="post" action={`/sindico/extrato/classificar/${linha.id}`} class="nao-imprimir">
              <input type="hidden" name="versao" value={linha.versao ?? ""} />
              <input type="hidden" name="tipo" value="A_CLASSIFICAR" />
              <button class="botao secundario" type="submit">Voltar para “A classificar”</button>
            </form>
          )}
          {credito && (
            <details class="cartao" open={!sugestao?.classificacao}>
              <summary><h2 style="display:inline">Contribuição de uma casa</h2></summary>
              <form class="campos" method="post" action={`/sindico/extrato/classificar/${linha.id}`}>
                <input type="hidden" name="versao" value={linha.versao ?? ""} />
                {!pendente && <input type="hidden" name="origem" value="reclassificar" />}
                <input type="hidden" name="tipo" value="CONTRIBUICAO" />
                <label>
                  Casa
                  <select name="unidade" required>
                    <option value="">Escolha…</option>
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                      <option value={String(n)}>Casa {n}</option>
                    ))}
                  </select>
                </label>
                <label style="flex-direction:row;align-items:center;gap:8px;font-weight:400">
                  <input type="checkbox" name="aprender_pagador" value="1" checked style="width:18px;height:18px" />
                  Cadastrar quem pagou como pagador desta casa
                </label>
                {!pendente && (
                  <label style="flex-direction:row;align-items:center;gap:8px;font-weight:400">
                    <input type="checkbox" name="corrigir_pagador" value="1" style="width:18px;height:18px" />
                    Se quem pagou estiver cadastrado em outra casa, passar para esta
                  </label>
                )}
                <span class="pequeno">A baixa por mês de referência é feita na tela de Cobranças (Sprint 3).</span>
                <button class="botao" type="submit">Confirmar</button>
              </form>
            </details>
          )}

          <details class="cartao" open={!credito && !sugestao?.classificacao}>
            <summary><h2 style="display:inline">{credito ? "Outra receita" : "Despesa"}</h2></summary>
            <form class="campos" method="post" action={`/sindico/extrato/classificar/${linha.id}`} enctype="multipart/form-data">
                <input type="hidden" name="versao" value={linha.versao ?? ""} />
                {!pendente && <input type="hidden" name="origem" value="reclassificar" />}
              <input type="hidden" name="tipo" value={credito ? "RECEITA" : "DESPESA"} />
              <label>
                Categoria
                <select name="categoria" required>
                  <option value="">Escolha…</option>
                  {opcoes(credito ? "RECEITA" : "DESPESA").map((k) => (
                    <option value={k.nome}>{k.nome}</option>
                  ))}
                </select>
              </label>
              <label>
                Descrição para os moradores
                <input type="text" name="descricao" maxlength={80} placeholder="Ex.: Limpeza das áreas comuns" />
              </label>
              {!credito && (
                <label>
                  Comprovante (PDF ou foto)
                  <input type="file" name="comprovante" accept="application/pdf,image/*" />
                </label>
              )}
              <span class="pequeno">
                Não coloque nomes de moradores na descrição: ela aparece para todos. Falta um tipo?{" "}
                <a class="acao" href={`/sindico/categorias?voltar=${encodeURIComponent(`/sindico/extrato/classificar/${linha.id}`)}`}>Incluir novo tipo</a>
              </span>
              <button class="botao" type="submit">Confirmar</button>
            </form>
          </details>

          {!credito && (
            <details class="cartao">
              <summary><h2 style="display:inline">Pagamento de reembolso a morador</h2></summary>
              {saldoPorCasa.size === 0 ? (
                <span class="sub">
                  Nenhum reembolso em aberto. Registre antes a despesa paga pelo morador em{" "}
                  <a class="acao" href="/sindico/reembolsos">Reembolsos</a>.
                </span>
              ) : (
                <form class="campos" method="post" action={`/sindico/extrato/classificar/${linha.id}`}>
                <input type="hidden" name="versao" value={linha.versao ?? ""} />
                {!pendente && <input type="hidden" name="origem" value="reclassificar" />}
                  <input type="hidden" name="tipo" value="REEMBOLSO" />
                  <label>
                    Casa
                    <select name="unidade" required>
                      <option value="">Escolha…</option>
                      {[...saldoPorCasa].sort((a, b) => a[0] - b[0]).map(([casa, saldo]) => (
                        <option value={String(casa)}>
                          Casa {casa} · a reembolsar {formatarBRL(saldo)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <span class="pequeno">Abate os reembolsos em aberto da casa, do mais antigo para o mais novo.</span>
                  <button class="botao" type="submit">Confirmar</button>
                </form>
              )}
            </details>
          )}

          <details class="cartao">
            <summary><h2 style="display:inline">Movimentação entre contas</h2></summary>
            <form class="campos" method="post" action={`/sindico/extrato/classificar/${linha.id}`}>
                <input type="hidden" name="versao" value={linha.versao ?? ""} />
                {!pendente && <input type="hidden" name="origem" value="reclassificar" />}
              <input type="hidden" name="tipo" value="MOVIMENTACAO" />
              <label>
                Tipo
                <select name="categoria" required>
                  <option value="">Escolha…</option>
                  {opcoes("MOVIMENTACAO").map((k) => (
                    <option value={k.nome}>{k.nome}</option>
                  ))}
                </select>
              </label>
              <label>
                Descrição para os moradores
                <input type="text" name="descricao" maxlength={80} />
              </label>
              <button class="botao" type="submit">Confirmar</button>
            </form>
          </details>


        </>
      )}
    </Layout>,
  );
});

extrato.post("/classificar/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.notFound();
  const form = await c.req.parseBody();
  const tipo = String(form.tipo ?? "");
  let classificacao: Classificacao;
  if (tipo === "CONTRIBUICAO" || tipo === "REEMBOLSO") classificacao = { tipo, unidadeId: Number(form.unidade) };
  else if (tipo === "A_CLASSIFICAR") classificacao = { tipo };
  else if (tipo === "RECEITA" || tipo === "DESPESA" || tipo === "MOVIMENTACAO")
    classificacao = { tipo, categoria: String(form.categoria ?? ""), descricao: String(form.descricao ?? "") };
  else return c.redirect(`/sindico/extrato/classificar/${id}?erro=${encodeURIComponent("Opção inválida.")}`, 303);

  let comprovante: ArquivoComprovante | undefined;
  const arquivo = form.comprovante;
  if (arquivo instanceof File && arquivo.size > 0) {
    const erro = validarComprovante(arquivo);
    if (erro) return c.redirect(`/sindico/extrato/classificar/${id}?erro=${encodeURIComponent(erro)}`, 303);
    comprovante = { nome: arquivo.name, type: arquivo.type, bytes: await arquivo.arrayBuffer() };
  }

  const r = await classificarLinha(c.env, id, classificacao, c.get("usuario")!.id, {
    versao: typeof form.versao === "string" ? form.versao : null,
    comprovante,
    aprenderPagador: form.aprender_pagador === "1",
    corrigirPagador: form.corrigir_pagador === "1",
  });
  if (!r.ok) return c.redirect(`/sindico/extrato/classificar/${id}?erro=${encodeURIComponent(r.erro)}`, 303);

  const linha = (await obterLinha(c.env.DB, id))!;
  if (form.origem === "reclassificar") {
    return c.redirect(`/sindico/extrato/classificar/${id}?ok=${encodeURIComponent(`Reclassificado.${r.aprendeu ? ` ${r.aprendeu}` : ""}`)}`, 303);
  }
  const proxima = await proximaPendente(c.env.DB, linha);
  const ok = encodeURIComponent(`${tipo === "A_CLASSIFICAR" ? "Linha voltou para a fila." : "Linha classificada."}${r.aprendeu ? ` ${r.aprendeu}` : ""}`);
  return c.redirect(proxima ? `/sindico/extrato/classificar/${proxima}?ok=${ok}` : `/sindico/extrato/classificar?ok=${ok}`, 303);
});
