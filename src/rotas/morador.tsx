import { DetalheObra, ListaObras } from "../web/obras";
import { listarObras, obterAnexo, obterObra } from "../dados/obras";
import { CartaoFundo } from "../web/fundo";
import { saldoFundoPublicado } from "../dados/fundo";
import { Hono } from "hono";
import { raw } from "hono/html";
import type { Ambiente } from "../types";
import { Layout } from "../web/layout";
import { formatarBRL } from "../domain/dinheiro";
import { competenciaAtual, formatarData, hojeEmBrasilia, nomeDaCompetencia } from "../domain/calendario";
import { faixasDeMeses } from "../domain/pendencias";
import { lerUnidade } from "../domain/cadastro";
import { nomeDoSemestre, ultimoDiaDoMes } from "../domain/fechamento";
import { pixCopiaECola } from "../domain/pix-cobranca";
import { garantirContribuicoes } from "../dados/contribuicoes";
import { pendencias } from "../dados/pendencias";
import { pdfDoMes, pdfDoSemestre } from "../dados/fechamento";
import { correcoesPublicas, correcoesSemestrePublicas, pdfVersaoAnterior, pdfVersaoSemestre } from "../dados/reabertura";
import { listarCompras, parcelasPorLancamento } from "../dados/cartao";
import {
  comprovantePublico,
  despesasPorCategoria,
  despesasPublicadas,
  mesesPublicados,
  publicado,
  resumoPublicado,
  semestresPublicados,
} from "../dados/morador";

/**
 * Área do morador (somente leitura). Morador vê a própria casa e a prestação de contas publicada.
 * O síndico é morador (#53): sem ?casa vê a própria casa, como qualquer morador; com ?casa=N pré-visualiza outra.
 */
export const morador = new Hono<Ambiente & { Variables: { casa: number; sufixo: string } }>();

morador.use("*", async (c, next) => {
  const u = c.get("usuario")!;
  const previa = u.sindico ? lerUnidade(c.req.query("casa") ?? "") : undefined;
  if (previa !== undefined || (u.sindico && !u.unidade_id)) {
    // Pré-visualização do síndico (ou síndico antigo ainda sem casa).
    const casa = previa ?? 1;
    c.set("casa", casa);
    c.set("sufixo", `?casa=${casa}`);
  } else {
    if (!u.unidade_id) return c.text("Seu acesso ainda não está ligado a uma casa. Fale com o síndico.", 403);
    c.set("casa", u.unidade_id);
    c.set("sufixo", "");
  }
  return next();
});

const COPIAR = `
  document.querySelectorAll('[data-copiar]').forEach(function (b) {
    b.addEventListener('click', function () {
      var t = b.getAttribute('data-copiar');
      (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () {
        b.textContent = b.getAttribute('data-ok');
      }, function () { window.prompt('Copie:', t); });
    });
  });`;

/** Aviso só na pré-visualização (com ?casa); na própria casa, o síndico vê o mesmo que qualquer morador. */
function AvisoPrevia(props: { casa: number; sufixo: string }) {
  if (!props.sufixo) return null;
  return (
    <div class="aviso info">
      Pré-visualização do síndico como Casa {props.casa}. Trocar:{" "}
      {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
        <>
          <a class="acao" href={`?casa=${n}`}>{n}</a>{" "}
        </>
      ))}
      · <a class="acao" href="/sindico">voltar ao painel</a>
    </div>
  );
}

morador.get("/", async (c) => {
  const casa = c.get("casa");
  const atual = competenciaAtual();
  await garantirContribuicoes(c.env.DB, atual);
  const [[minha], publicados, fundo] = await Promise.all([
    pendencias(c.env.DB, atual, casa),
    mesesPublicados(c.env.DB),
    saldoFundoPublicado(c.env.DB, hojeEmBrasilia()),
  ]);
  const ultimo = publicados[0];
  const [resumo, gastos] = ultimo ? await Promise.all([resumoPublicado(c.env.DB, ultimo), despesasPorCategoria(c.env.DB, ultimo)]) : [undefined, []];
  const mesAtualAberto = minha!.meses.find((m) => m.competencia === atual);
  const maior = Math.max(1, ...gastos.map((g) => g.valor));
  const chave = c.env.CHAVE_PIX;
  const valorPix = Math.max(0, minha!.aAcertar);
  const copiaECola =
    chave && c.env.PIX_CIDADE
      ? pixCopiaECola({ chave, nome: "Residencial Chui", cidade: c.env.PIX_CIDADE, valor: valorPix || undefined, txid: `CASA${casa}` })
      : undefined;
  const nomeAtual = nomeDaCompetencia(atual).split(" ")[0]!.toLowerCase();

  return c.html(
    <Layout titulo="Início" abaMorador="inicio" sufixo={c.get("sufixo")} sindico={c.get("usuario")!.sindico}>
      <AvisoPrevia casa={casa} sufixo={c.get("sufixo")} />
      <header class="topo">
        <div>
          <span class="sub">Residencial Chuí</span>
          <h1>Olá, Casa {casa}</h1>
        </div>
      </header>

      <section class="cartao">
        <div class="cab">
          <h2>Sua contribuição de {nomeAtual}</h2>
          <span
            class="pequeno"
            style={`font-weight:600;padding:5px 10px;border-radius:99px;${mesAtualAberto ? "color:#8A3F08;background:#FDF0E4" : "color:#1F4D3D;background:#E6F2EC"}`}
          >
            {mesAtualAberto ? "Em aberto" : "Paga"}
          </span>
        </div>
        <div class="linha">
          <span style="font-size:28px;font-weight:700">{formatarBRL(minha!.aAcertar > 0 ? minha!.aAcertar : 0)}</span>
          <span class="sub">{minha!.aAcertar > 0 ? "a acertar" : "nada a pagar"}</span>
        </div>
        {minha!.meses.length > 0 && (
          <span class="sub">
            {minha!.meses.length} {minha!.meses.length === 1 ? "mês" : "meses"} em aberto: {faixasDeMeses(minha!.meses.map((m) => m.competencia))}
            {minha!.aReembolsar > 0 ? ` · já descontado o reembolso de ${formatarBRL(minha!.aReembolsar)}` : ""}
            {minha!.credito > 0 ? ` · já descontado o crédito de ${formatarBRL(minha!.credito)}` : ""}
          </span>
        )}
        {minha!.aAcertar < 0 && <span class="sub receita">O condomínio deve {formatarBRL(-minha!.aAcertar)} à sua casa.</span>}
        {chave && (
          <>
            {copiaECola && minha!.aAcertar > 0 && (
              <button class="botao largo" type="button" data-copiar={copiaECola} data-ok="Código Pix copiado">
                Copiar Pix copia e cola ({formatarBRL(valorPix)})
              </button>
            )}
            <button class={`botao ${copiaECola && minha!.aAcertar > 0 ? "secundario" : ""} largo`} type="button" data-copiar={chave} data-ok="Chave Pix copiada">
              Copiar chave Pix ({chave})
            </button>
            <span class="pequeno" style="text-align:center">Pague pelo app do seu banco. A baixa é feita pelo síndico. Sem multa nem juros.</span>
          </>
        )}
      </section>

      {fundo && <CartaoFundo saldo={fundo} />}

      {resumo ? (
        <>
          <section class="destaque linha" style="flex-direction:row">
            <div style="display:flex;flex-direction:column;gap:2px">
              <span class="rot">Saldo do condomínio</span>
              <span class="valor" style="font-size:22px">{formatarBRL(resumo.saldoCorrente + resumo.saldoFundo)}</span>
              <span class="pequeno">
                conta {formatarBRL(resumo.saldoCorrente)} · fundo de reserva {formatarBRL(resumo.saldoFundo)}
              </span>
            </div>
            <span class="pequeno" style="text-align:right">em {formatarData(ultimoDiaDoMes(resumo.competencia))}</span>
          </section>

          <section class="cartao">
            <h2>Para onde foi o dinheiro em {nomeDaCompetencia(resumo.competencia).toLowerCase()}</h2>
            {gastos.length === 0 && <span class="sub">Nenhuma despesa no mês.</span>}
            {gastos.map((g) => (
              <div style="display:flex;flex-direction:column;gap:4px">
                <div class="linha" style="font-size:13px">
                  <span>{g.categoria}</span>
                  <span style="font-weight:600">{formatarBRL(g.valor)}</span>
                </div>
                <div style="height:6px;background:#EEF0EC;border-radius:99px">
                  <div style={`height:6px;border-radius:99px;background:#1F6F54;width:${Math.round((g.valor / maior) * 100)}%`} />
                </div>
              </div>
            ))}
            <span class="pequeno">
              Total de despesas: {formatarBRL(resumo.despesas)} · contribuições recebidas: {resumo.pagas} de {resumo.total} · em aberto no
              mês: {formatarBRL(resumo.emAberto)}
            </span>
            <a class="acao" href={`/morador/prestacao${c.get("sufixo")}`}>Ver prestação de contas ›</a>
          </section>
        </>
      ) : (
        <div class="aviso info">A prestação de contas aparece aqui quando o síndico publicar os meses fechados.</div>
      )}
      <script>{raw(COPIAR)}</script>
    </Layout>,
  );
});

morador.get("/prestacao", async (c) => {
  const [meses, semestres, correcoes] = await Promise.all([mesesPublicados(c.env.DB), semestresPublicados(c.env.DB), correcoesPublicas(c.env.DB)]);
  const resumos = await Promise.all(meses.map((m) => resumoPublicado(c.env.DB, m)));
  const corrSem = await correcoesSemestrePublicas(c.env.DB, new Set(semestres.map((x) => x.periodo)));
  // #67: mês publicado que foi reaberto. Até a republicação, o morador vê a versão publicada (PDF guardado).
  const emCorrecao = correcoes.filter((x) => x.situacao === "EM_CORRECAO");
  const corrigida = new Map(correcoes.filter((x) => x.situacao === "CORRIGIDA").map((x) => [x.competencia, x]));
  const semEmCorrecao = corrSem.filter((x) => x.situacao === "EM_CORRECAO");
  const semCorrigido = new Map(corrSem.filter((x) => x.situacao === "CORRIGIDA").map((x) => [x.periodo, x]));
  const itens = [
    ...resumos.map((r) => ({ competencia: r.competencia, r, correcao: undefined as (typeof emCorrecao)[number] | undefined })),
    ...emCorrecao.map((x) => ({ competencia: x.competencia, r: undefined, correcao: x })),
  ].sort((a, b) => b.competencia.localeCompare(a.competencia));
  const s = c.get("sufixo");
  return c.html(
    <Layout titulo="Prestação de contas" abaMorador="prestacao" sufixo={s} sindico={c.get("usuario")!.sindico}>
      <AvisoPrevia casa={c.get("casa")} sufixo={c.get("sufixo")} />
      <header class="topo">
        <div>
          <span class="sub">Meses fechados pelo síndico</span>
          <h1>Prestação de contas</h1>
        </div>
      </header>
      {(semestres.length > 0 || semEmCorrecao.length > 0) && (
        <section class="cartao">
          <h2>Semestres</h2>
          {semestres.map((x) => {
            const corr = semCorrigido.get(x.periodo);
            return (
              <div class="linha">
                <div>
                  <span class="titulo">{nomeDoSemestre(x.periodo)}</span>
                  {corr && (
                    <span class="pequeno">
                      Corrigido · motivo: {corr.motivo} ·{" "}
                      <a class="acao" href={`/morador/semestre/${x.periodo}/versao/${corr.versaoId}/pdf${s}`} target="_blank" rel="noopener">versão anterior</a>
                    </span>
                  )}
                </div>
                <a class="acao" href={`/morador/semestre/${x.periodo}/pdf${s}`} target="_blank" rel="noopener">PDF</a>
              </div>
            );
          })}
          {semEmCorrecao.map((x) => (
            <div class="linha">
              <div>
                <span class="titulo">{nomeDoSemestre(x.periodo)}</span>
                <span class="pequeno">
                  <span class="selo">Em correção</span> desde {formatarData(x.desde)} · motivo: {x.motivo}
                </span>
              </div>
              <a class="acao" href={`/morador/semestre/${x.periodo}/versao/${x.versaoId}/pdf${s}`} target="_blank" rel="noopener">PDF publicado</a>
            </div>
          ))}
        </section>
      )}
      {itens.length === 0 && <div class="aviso info">Nenhum mês publicado ainda.</div>}
      {itens.map(({ r, correcao }, i) =>
        correcao ? (
          <div class="item" style="display:flex;flex-direction:column;gap:8px">
            <div class="linha">
              <span class="titulo" style="font-size:15px;font-weight:600">{nomeDaCompetencia(correcao.competencia)}</span>
              <span class="selo">Em correção</span>
            </div>
            <span class="pequeno">
              O síndico reabriu este mês em {formatarData(correcao.desde)} para correção. Motivo: {correcao.motivo}. Até a nova publicação, vale a
              versão publicada:
            </span>
            <a class="botao secundario" href={`/morador/prestacao/${correcao.competencia}/versao/${correcao.versaoId}/pdf${s}`} target="_blank" rel="noopener" style="font-size:13px">
              Baixar a versão publicada (PDF)
            </a>
          </div>
        ) : r ? (
        <details class="item" style="padding:0" open={i === 0}>
          <summary class="linha" style="padding:12px 16px;min-height:64px">
            <div>
              <span class="titulo" style="font-size:15px;font-weight:600">{nomeDaCompetencia(r.competencia)}</span>
              <span class="pequeno">Fechado em {formatarData(r.fechadaEm)}</span>
            </div>
            <span class="valor" style="color:var(--verde-escuro)">
              {r.resultado >= 0 ? "+ " : "− "}
              {formatarBRL(Math.abs(r.resultado))}
            </span>
          </summary>
          <div style="border-top:1px solid var(--borda);padding:12px 16px 14px;display:flex;flex-direction:column;gap:10px">
            {corrigida.has(r.competencia) && (
              <div class="aviso info" style="font-size:13px">
                Corrigida em {formatarData(corrigida.get(r.competencia)!.corrigidaEm ?? "")} — motivo: {corrigida.get(r.competencia)!.motivo} ·{" "}
                <a class="acao" href={`/morador/prestacao/${r.competencia}/versao/${corrigida.get(r.competencia)!.versaoId}/pdf${s}`} target="_blank" rel="noopener">
                  versão anterior
                </a>
              </div>
            )}
            <div class="linha" style="font-size:13px"><span class="sub">Receitas</span><span class="valor receita">+ {formatarBRL(r.receitas)}</span></div>
            <div class="linha" style="font-size:13px"><span class="sub">Despesas</span><span class="valor despesa">− {formatarBRL(r.despesas)}</span></div>
            <div class="linha" style="font-size:13px"><span class="sub">Contribuições recebidas</span><span>{r.pagas} de {r.total}</span></div>
            <div class="linha" style="font-size:13px"><span class="sub">Inadimplência no mês</span><span>{formatarBRL(r.emAberto)}</span></div>
            <div class="linha" style="font-size:13px"><span class="sub">Saldo final (conta)</span><strong>{formatarBRL(r.saldoCorrente)}</strong></div>
            <div class="grade2" style="margin-top:4px">
              <a class="botao" href={`/morador/prestacao/${r.competencia}/pdf${s}`} target="_blank" rel="noopener" style="font-size:13px">Baixar PDF</a>
              <a class="botao secundario" href={`/morador/prestacao/${r.competencia}/comprovantes${s}`} style="font-size:13px">Ver comprovantes</a>
            </div>
          </div>
        </details>
        ) : null,
      )}
      <p class="pequeno" style="margin:4px 2px 0;line-height:1.45">
        Um mês aparece aqui quando o síndico fecha e publica. Se precisar de correção, o síndico reabre o mês com o motivo registrado e a
        versão anterior continua disponível.
      </p>
    </Layout>,
  );
});

morador.get("/prestacao/:mes/comprovantes", async (c) => {
  const mes = c.req.param("mes");
  if (!(await publicado(c.env.DB, mes))) return c.notFound();
  const lista = await despesasPublicadas(c.env.DB, mes);
  const cartao = await parcelasPorLancamento(c.env.DB, lista.map((d) => d.id));
  const s = c.get("sufixo");
  return c.html(
    <Layout titulo="Comprovantes" abaMorador="prestacao" sufixo={s} sindico={c.get("usuario")!.sindico}>
      <a class="voltar" href={`/morador/prestacao${s}`}>‹ Prestação de contas</a>
      <header class="topo">
        <div>
          <span class="sub">{nomeDaCompetencia(mes)}</span>
          <h1>Despesas</h1>
        </div>
      </header>
      <div class="lista">
        {lista.length === 0 && <span class="sub">Nenhuma despesa no mês.</span>}
        {lista.map((d) => (
          <div class="item linha">
            <div>
              <span class="titulo">{d.descricao}</span>
              <span class="pequeno">
                {formatarData(d.data, true)} · {d.categoria} ·{" "}
                {cartao.has(d.id) && (
                  <>
                    <span class="selo">cartão · {cartao.get(d.id)}</span>{" "}
                  </>
                )}
                {d.comprovante ? (
                  <a class="acao" href={`/morador/comprovantes/${d.id}${s}`} target="_blank" rel="noopener">comprovante</a>
                ) : d.semComprovante ? (
                  <span class="selo">Sem comprovante</span>
                ) : (
                  "comprovante não exigido"
                )}
              </span>
              {d.semComprovante && <span class="pequeno">Motivo: {d.semComprovante}</span>}
            </div>
            <span class="valor despesa">− {formatarBRL(d.valor)}</span>
          </div>
        ))}
      </div>
    </Layout>,
  );
});

morador.get("/prestacao/:mes/pdf", async (c) => {
  const mes = c.req.param("mes");
  if (!(await publicado(c.env.DB, mes))) return c.notFound();
  const obj = await pdfDoMes(c.env, mes);
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="prestacao-de-contas-${mes}.pdf"`, "Cache-Control": "private, max-age=3600" },
  });
});

/** #67: versão publicada guardada de um mês ou semestre que foi corrigido (só versões que os moradores chegaram a ver). */
morador.get("/prestacao/:mes/versao/:id{[0-9]+}/pdf", async (c) => {
  const mes = c.req.param("mes");
  const obj = await pdfVersaoAnterior(c.env, mes, Number(c.req.param("id")), true);
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="prestacao-de-contas-${mes}-versao-publicada.pdf"`, "Cache-Control": "private, max-age=3600" },
  });
});

morador.get("/semestre/:periodo/versao/:id{[0-9]+}/pdf", async (c) => {
  const periodo = c.req.param("periodo");
  const obj = await pdfVersaoSemestre(c.env, periodo, Number(c.req.param("id")), true);
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="prestacao-de-contas-semestre-${periodo}-versao-publicada.pdf"`, "Cache-Control": "private, max-age=3600" },
  });
});

morador.get("/semestre/:periodo/pdf", async (c) => {
  const periodo = c.req.param("periodo");
  if (!(await semestresPublicados(c.env.DB)).some((x) => x.periodo === periodo)) return c.notFound();
  const obj = await pdfDoSemestre(c.env, periodo);
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="prestacao-de-contas-semestre-${periodo}.pdf"`, "Cache-Control": "private, max-age=3600" },
  });
});

morador.get("/comprovantes/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const comp = Number.isInteger(id) ? await comprovantePublico(c.env.DB, id) : null;
  const obj = comp ? await c.env.ARQUIVOS.get(comp.arquivo_path) : null;
  if (!comp || !obj) return c.notFound();
  return new Response(obj.body, {
    headers: { "Content-Type": comp.content_type, "Content-Disposition": "inline", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
});

// ===== Obras (#55): visíveis a todos os moradores =====

const NOTA_PUBLICADOS = "Entram as despesas dos meses já publicados na prestação de contas.";

morador.get("/obras", async (c) => {
  const lista = await listarObras(c.env.DB, { publico: true });
  const s = c.get("sufixo");
  return c.html(
    <Layout titulo="Obras" abaMorador="obras" sufixo={s} sindico={c.get("usuario")!.sindico}>
      <header class="topo">
        <div>
          <span class="sub">Residencial Chuí</span>
          <h1>Obras e melhorias</h1>
        </div>
      </header>
      <span class="pequeno">Previstas, em andamento e concluídas, com o custo estimado e o realizado. {NOTA_PUBLICADOS}</span>
      <ListaObras obras={lista} href={(id) => `/morador/obras/${id}${s}`} vazio="Nenhuma obra cadastrada ainda." />
    </Layout>,
  );
});

morador.get("/obras/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const o = Number.isInteger(id) ? await obterObra(c.env.DB, id, { publico: true }) : undefined;
  if (!o) return c.notFound();
  const s = c.get("sufixo");
  // #69: compras parceladas no cartão. RN14: só as que já têm parcela em mês publicado; "pagas" = parcelas de meses publicados.
  const [todas, publicados] = await Promise.all([listarCompras(c.env.DB, hojeEmBrasilia(), { obraId: o.id }), mesesPublicados(c.env.DB)]);
  const pub = new Set(publicados);
  const compras = todas
    .map((k) => {
      const ativas = k.parcelas.filter((p) => !p.estornada);
      const pagas = ativas.filter((p) => pub.has(p.data.slice(0, 7))).length;
      return { descricao: k.descricao, valorTotal: k.valorTotal, resumo: { ...k.resumo, pagas, aVencer: ativas.length - pagas } };
    })
    .filter((k) => k.resumo.pagas > 0);
  return c.html(
    <Layout titulo={o.titulo} abaMorador="obras" sufixo={s} sindico={c.get("usuario")!.sindico}>
      <a class="voltar" href={`/morador/obras${s}`}>‹ Obras</a>
      <h1>{o.titulo}</h1>
      <DetalheObra o={o} hrefAnexo={(a) => `/morador/obras/${o.id}/anexos/${a}${s}`} notaDespesas={NOTA_PUBLICADOS} compras={compras} />
    </Layout>,
  );
});

morador.get("/obras/:id/anexos/:anexo", async (c) => {
  const a = await obterAnexo(c.env.DB, Number(c.req.param("id")), Number(c.req.param("anexo")));
  const obj = a ? await c.env.ARQUIVOS.get(a.arquivo_path) : null;
  if (!a || !obj) return c.notFound();
  return new Response(obj.body, { headers: { "Content-Type": a.content_type, "Content-Disposition": "inline", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
});
