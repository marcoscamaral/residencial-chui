import { saldoSugeridoNoFechamento } from "../dados/fundo";
import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { formatarBRL } from "../domain/dinheiro";
import { formatarData, nomeDaCompetencia } from "../domain/calendario";
import { lerValor, nomeDoSemestre, ultimoDiaDoMes } from "../domain/fechamento";
import {
  fecharMes,
  gerarSemestral,
  mesesDoSistema,
  pdfDoMes,
  pdfDoSemestre,
  previaFechamento,
  proximoAFechar,
  semestresDoSistema,
} from "../dados/fechamento";
import { mesesPublicados, publicarAte } from "../dados/morador";
import { planejarReabertura, MOTIVO_MAX, MOTIVO_MIN } from "../domain/reabertura";
import {
  pdfVersaoAnterior,
  pdfVersaoSemestre,
  reaberturaPendente,
  reabrirMes,
  reabrirSemestre,
  versoesDoMes,
  versoesDoSemestre,
  type VersaoAnterior,
  type VersaoSemestre,
} from "../dados/reabertura";

/** Fechamento mensal (montado em /sindico/fechamento). */
export const fechamento = new Hono<Ambiente>();

const reais = (v: number) => (v / 100).toFixed(2).replace(".", ",");

function Icone(props: { ok: boolean }) {
  return props.ok ? (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#1F6F54" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="OK" style="flex:none;margin-top:1px">
      <path d="M5 12.5l4.5 4.5L19 7" />
    </svg>
  ) : (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#C2560C" stroke-width="2.2" stroke-linecap="round" role="img" aria-label="Pendente" style="flex:none;margin-top:1px">
      <path d="M12 7v6M12 17h.01" />
      <circle cx="12" cy="12" r="9" />
    </svg>
  );
}

/** Campo de motivo + confirmação, comum à reabertura do mês e do semestre (#67). */
function CamposReabertura(props: { confirmacao: string; botao: string }) {
  return (
    <>
      <label>
        Motivo da reabertura
        <textarea name="motivo" required minlength={MOTIVO_MIN} maxlength={MOTIVO_MAX} rows={3} placeholder="Ex.: despesa de material lançada como manutenção" />
      </label>
      <label style="flex-direction:row;align-items:flex-start;gap:10px;font-weight:400;min-height:44px">
        <input type="checkbox" name="confirmo" value="1" required style="width:20px;height:20px;accent-color:#1F6F54;flex:none" />
        <span style="font-size:14px;line-height:1.4">{props.confirmacao}</span>
      </label>
      <button class="botao secundario" type="submit">{props.botao}</button>
    </>
  );
}

function VersoesMes(props: { competencia: string; versoes: VersaoAnterior[] }) {
  if (!props.versoes.length) return null;
  return (
    <section class="cartao">
      <h2>Versões anteriores</h2>
      {props.versoes.map((v) => (
        <div class="linha">
          <div>
            <span class="titulo">Versão {v.versao}{v.fechadaEm ? ` · fechada em ${formatarData(v.fechadaEm)}` : ""}</span>
            <span class="pequeno">
              Reaberta em {formatarData(v.reabertaEm)} · {v.estavaPublicada ? "estava publicada" : "não publicada"} · motivo: {v.motivo}
            </span>
          </div>
          {v.pdf && (
            <a class="acao" href={`/sindico/fechamento/${props.competencia}/versao/${v.id}/pdf`} target="_blank" rel="noopener">PDF</a>
          )}
        </div>
      ))}
    </section>
  );
}

function VersoesSemestre(props: { semestre: string; versoes: VersaoSemestre[] }) {
  if (!props.versoes.length) return null;
  return (
    <span class="pequeno">
      Versões anteriores:{" "}
      {props.versoes.map((v, i) => (
        <>
          {i > 0 && " · "}
          <a class="acao" href={`/sindico/fechamento/semestre/${props.semestre}/versao/${v.id}/pdf`} target="_blank" rel="noopener">
            gerada em {formatarData(v.geradoEm)}
          </a>{" "}
          (reaberta em {formatarData(v.reabertaEm)}: {v.motivo})
        </>
      ))}
    </span>
  );
}

fechamento.get("/", async (c) => {
  const meses = await mesesDoSistema(c.env.DB);
  const proximo = proximoAFechar(meses);
  const pedido = c.req.query("mes");
  // #75: qualquer mês do sistema pode ser aberto na tela; tudo fechado → o último (para navegar e reabrir).
  const competencia = pedido && meses.some((m) => m.competencia === pedido) ? pedido : (proximo ?? meses[meses.length - 1]?.competencia);
  const fechados = meses.filter((m) => m.status === "FECHADA").reverse();
  const semestres = (await semestresDoSistema(c.env.DB, meses)).reverse();
  const versoesSem = new Map(await Promise.all(semestres.map(async (x) => [x.semestre, await versoesDoSemestre(c.env.DB, x.semestre)] as const)));
  const publicados = new Set(await mesesPublicados(c.env.DB));
  const naoPublicados = meses.filter((m) => m.status === "FECHADA" && !publicados.has(m.competencia));
  const reabertos = new Set(
    (
      await c.env.DB.prepare(
        "SELECT DISTINCT r.competencia FROM reabertura r JOIN competencia k ON k.ano_mes = r.competencia WHERE k.status = 'ABERTA'",
      ).all<{ competencia: string }>()
    ).results.map((r) => r.competencia),
  );
  const situacao = (m: (typeof meses)[number]) =>
    m.status === "FECHADA" ? (publicados.has(m.competencia) ? "fechado e publicado" : "fechado") : reabertos.has(m.competencia) ? "reaberto" : "aberto";
  const SecaoPublicacao = () =>
    fechados.length ? (
      <section class="cartao">
        <div class="cab">
          <h2>Publicação aos moradores</h2>
          <a class="acao" href="/morador?casa=1">Ver como morador</a>
        </div>
        <span class="sub">
          {publicados.size} de {fechados.length} meses fechados publicados. O morador só vê meses publicados (RN14): publique o
          histórico depois da janela de acerto, para que os relatórios já reflitam os pagamentos.
        </span>
        {naoPublicados.length > 0 && (
          <form class="campos" method="post" action="/sindico/fechamento/publicar">
            <label>
              Publicar os meses fechados até
              <select name="ate" required>
                {[...naoPublicados].reverse().map((m) => (
                  <option value={m.competencia}>{nomeDaCompetencia(m.competencia)}</option>
                ))}
              </select>
            </label>
            <span class="pequeno">Depois de publicado, o mês fica visível para todos os moradores.</span>
            <button class="botao secundario" type="submit">Publicar</button>
          </form>
        )}
      </section>
    ) : null;
  const SecaoSemestres = () =>
    semestres.length ? (
      <section class="cartao">
        <h2>Semestres</h2>
        {semestres.map((s) => (
          <div style="display:flex;flex-direction:column;gap:6px">
            <div class="linha">
              <div>
                <span class="titulo">{nomeDoSemestre(s.semestre)}</span>
                <span class="pequeno">
                  {s.geradoEm ? `Gerado em ${formatarData(s.geradoEm)}` : `${s.fechados} de ${s.existentes} meses fechados`}
                </span>
              </div>
              {s.geradoEm ? (
                <a class="acao" href={`/sindico/fechamento/semestre/${s.semestre}/pdf`} target="_blank" rel="noopener">PDF</a>
              ) : s.pronto ? (
                <form method="post" action={`/sindico/fechamento/semestre/${s.semestre}`}>
                  <button class="botao secundario" type="submit">Gerar PDF</button>
                </form>
              ) : (
                <span class="pequeno">aguardando</span>
              )}
            </div>
            <VersoesSemestre semestre={s.semestre} versoes={versoesSem.get(s.semestre) ?? []} />
            {s.geradoEm && (
              <details>
                <summary class="acao" style="cursor:pointer;font-size:13px">Reabrir semestre para correção</summary>
                <form class="campos" method="post" action={`/sindico/fechamento/semestre/${s.semestre}/reabrir`} onsubmit="this.querySelector('[type=submit]').disabled = true">
                  <span class="pequeno">
                    O PDF atual fica guardado como versão anterior. Depois de reaberto, os meses do semestre podem ser reabertos; o PDF é
                    gerado de novo quando todos estiverem fechados.
                  </span>
                  <CamposReabertura confirmacao="Entendi: o semestre volta a ser gerado depois da correção." botao="Reabrir semestre" />
                </form>
              </details>
            )}
          </div>
        ))}
      </section>
    ) : null;

  if (!competencia) {
    return c.html(
      <Layout titulo="Fechamento" aba="fechamento">
        <h1>Fechamento</h1>
        <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />
        <div class="aviso info">{meses.length ? "Todos os meses estão fechados." : "Ainda não há movimento para fechar."}</div>
        <SecaoPublicacao />
        <SecaoSemestres />
      </Layout>,
    );
  }
  const mes = meses.find((m) => m.competencia === competencia)!;
  const p = mes.status === "ABERTA" ? await previaFechamento(c.env.DB, competencia, meses) : undefined;
  // #57: saldo do último dia lido do extrato do banco (ou informado) pré-preenche o campo; o síndico só confirma.
  const sugerido = p ? await saldoSugeridoNoFechamento(c.env.DB, competencia) : null;
  const versoes = await versoesDoMes(c.env.DB, competencia);
  const pendente = mes.status === "ABERTA" ? await reaberturaPendente(c.env.DB, competencia) : null;
  const planoReabrir =
    mes.status === "FECHADA"
      ? planejarReabertura(meses, competencia, semestres.filter((x) => x.geradoEm).map((x) => x.semestre))
      : null;
  const nomeMes = nomeDaCompetencia(competencia);
  const mesCurto = nomeMes.split(" ")[0]!.toLowerCase();
  const idx = meses.findIndex((m) => m.competencia === competencia);
  const anterior = idx > 0 ? meses[idx - 1]!.competencia : null;
  const seguinte = idx < meses.length - 1 ? meses[idx + 1]!.competencia : null;
  const link = (m: string) => `/sindico/fechamento?mes=${m}`;

  return c.html(
    <Layout titulo="Fechamento" aba="fechamento">
      <header class="topo">
        <div>
          <span class="sub">Fechamento</span>
          <h1>{nomeMes}</h1>
        </div>
        {proximo && proximo !== competencia && (
          <a class="botao secundario" href="/sindico/fechamento">Próximo a fechar</a>
        )}
      </header>
      <Aviso ok={c.req.query("ok")} erro={c.req.query("erro")} />
      {!proximo && <div class="aviso info">Todos os meses estão fechados.</div>}

      <nav class="item linha" aria-label="Mês" style="padding:0 4px">
        {anterior ? (
          <a class="botao secundario" style="border:0" href={link(anterior)} aria-label="Mês anterior">‹</a>
        ) : (
          <span class="botao secundario" style="border:0;opacity:.35" aria-disabled="true">‹</span>
        )}
        <div style="align-items:center">
          <span class="titulo" style="font-weight:600">{nomeMes}</span>
          <span class="pequeno">{situacao(mes)}</span>
        </div>
        {seguinte ? (
          <a class="botao secundario" style="border:0" href={link(seguinte)} aria-label="Próximo mês">›</a>
        ) : (
          <span class="botao secundario" style="border:0;opacity:.35" aria-disabled="true">›</span>
        )}
      </nav>
      <form class="campos" method="get" action="/sindico/fechamento" style="flex-direction:row;align-items:flex-end;gap:8px">
        <label style="flex:1">
          Ir para o mês
          <select name="mes" onchange="this.form.submit()">
            {[...meses].reverse().map((m) => (
              <option value={m.competencia} selected={m.competencia === competencia}>
                {nomeDaCompetencia(m.competencia)} — {situacao(m)}
              </option>
            ))}
          </select>
        </label>
        <button class="botao secundario" type="submit">Ir</button>
      </form>

      {mes.status === "FECHADA" ? (
        <>
          <section class="cartao">
            <span class="sub">Fechado em {formatarData(mes.fechadaEm ?? "")}. Para corrigir, reabra o mês: o PDF atual fica guardado.</span>
            <a class="botao" href={`/sindico/fechamento/${competencia}/pdf`} target="_blank" rel="noopener">Abrir PDF</a>
          </section>
          <section class="cartao">
            <h2>Reabrir para correção</h2>
            {planoReabrir && !planoReabrir.ok ? (
              <div class="aviso info">{planoReabrir.erro}</div>
            ) : (
              <form class="campos" method="post" action={`/sindico/fechamento/${competencia}/reabrir`} onsubmit="this.querySelector('[type=submit]').disabled = true">
                <span class="pequeno">
                  {planoReabrir && planoReabrir.ok && planoReabrir.meses.length > 1
                    ? `O saldo inicial de cada mês depende do anterior: reabrem juntos ${planoReabrir.meses
                        .slice()
                        .reverse()
                        .map((m) => nomeDaCompetencia(m))
                        .join(", ")}.`
                    : `Só ${nomeDaCompetencia(competencia)} reabre.`}{" "}
                  Lançamentos, classificação e estornos voltam a valer na data original. Mês publicado: os moradores continuam vendo a versão
                  publicada, com o aviso "em correção", até você fechar e publicar de novo.
                </span>
                <CamposReabertura confirmacao="Entendi: o mês sai do fechamento e precisa ser fechado e publicado de novo." botao={`Reabrir ${mesCurto}`} />
              </form>
            )}
          </section>
        </>
      ) : (
        <>
          {pendente && (
            <div class="aviso info">
              Mês reaberto em {formatarData(pendente.reaberta_em)}
              {pendente.pedida_em !== competencia ? ` (junto com ${nomeDaCompetencia(pendente.pedida_em)})` : ""}. Motivo: {pendente.motivo}.
              {pendente.estava_publicada ? " Os moradores continuam vendo a versão publicada até você fechar e publicar de novo." : ""} Ao fechar, sai um
              PDF novo; a versão anterior fica guardada.
            </div>
          )}
          <section class="cartao">
            <h2>Resumo do mês (conta corrente)</h2>
            <div class="linha"><span class="sub">Saldo inicial</span><span>{formatarBRL(p!.saldoInicialCorrente)}</span></div>
            <div class="linha"><span class="sub">Receitas</span><span class="valor receita">+ {formatarBRL(p!.receitas)}</span></div>
            <div class="linha"><span class="sub">Despesas</span><span class="valor despesa">− {formatarBRL(p!.despesas)}</span></div>
            <div style="height:1px;background:var(--borda)" />
            <div class="linha"><strong>Saldo final</strong><strong>{formatarBRL(p!.saldoFinalCorrente)}</strong></div>
            <span class="pequeno">Receitas e despesas somam todas as contas; movimentações entre contas não entram.</span>
          </section>

          <form class="lista" method="post" action={`/sindico/fechamento/${competencia}`} onsubmit="this.querySelector('[type=submit]').disabled = true">
            <section class="cartao">
              <h2>Conferência</h2>
              {p!.itens.map((i) => (
                <div style="display:flex;gap:10px;align-items:flex-start">
                  <Icone ok={i.ok} />
                  <span style="font-size:14px;line-height:1.4;flex:1">
                    {i.texto}
                    {i.acao && (
                      <>
                        {" · "}
                        <a class="acao" href={i.acao.href}>{i.acao.texto}</a>
                      </>
                    )}
                  </span>
                </div>
              ))}
              {p!.creditosSemBaixa > 0 && (
                <div style="display:flex;gap:10px;align-items:flex-start">
                  <Icone ok={false} />
                  <span style="font-size:14px;line-height:1.4">
                    {p!.creditosSemBaixa} {p!.creditosSemBaixa === 1 ? "crédito" : "créditos"} de contribuição sem baixa. Faça a baixa antes de
                    fechar: o PDF não muda depois e mostraria essas contribuições em aberto ·{" "}
                    <a class="acao" href="/sindico/cobrancas/automatica">Baixar</a>
                  </span>
                </div>
              )}
              {p!.cartao && !p!.cartao.ok && (
                <div style="display:flex;gap:10px;align-items:flex-start">
                  <Icone ok={false} />
                  <span style="font-size:14px;line-height:1.4">
                    Cartão: fatura paga {formatarBRL(p!.cartao.pagamentos)} × compras lançadas {formatarBRL(p!.cartao.despesas)} (diferença{" "}
                    {formatarBRL(p!.cartao.diferenca)}). {p!.cartao.diferenca > 0 ? "Faltam compras do cartão neste mês" : "Há compras a mais no mês"}. Não
                    impede o fechamento ·{" "}
                    <a class="acao" href={`/sindico/cartao?mes=${competencia}`}>Lançar compras</a>
                  </span>
                </div>
              )}
              {p!.cartao?.ok && (
                <div style="display:flex;gap:10px;align-items:flex-start">
                  <Icone ok={true} />
                  <span style="font-size:14px;line-height:1.4">Cartão: fatura paga confere com as compras lançadas ({formatarBRL(p!.cartao.despesas)})</span>
                </div>
              )}
              {p!.abertasDoMes > 0 && (
                <div style="display:flex;gap:10px;align-items:flex-start">
                  <Icone ok={false} />
                  <span style="font-size:14px;line-height:1.4">
                    {p!.abertasDoMes} {p!.abertasDoMes === 1 ? "contribuição" : "contribuições"} em aberto ({formatarBRL(p!.emAberto)}). Não
                    impede o fechamento: entra no relatório como inadimplência do mês, sem identificar as casas.
                  </span>
                </div>
              )}
            </section>

            <section class="cartao">
              <h2>Fundo de reserva</h2>
              <label>
                Saldo da aplicação em {formatarData(ultimoDiaDoMes(competencia))} (R$)
                <input type="text" name="saldo_aplicacao" inputmode="decimal" required value={reais(sugerido?.valor ?? p!.saldoAplicacaoCalculado)} />
              </label>
              {sugerido && (
                <span class="pequeno receita">
                  Preenchido com o saldo {sugerido.origem === "EXTRATO" ? "lido do extrato do banco" : "informado no painel"} em{" "}
                  {formatarData(ultimoDiaDoMes(competencia))}. Confira e confirme.
                </span>
              )}
              <span class="pequeno">
                Confira no app do banco. O rendimento do mês é a diferença para {formatarBRL(p!.saldoAplicacaoCalculado)} (saldo anterior{" "}
                {formatarBRL(p!.saldoAplicacaoAnterior)}
                {p!.movimentoAplicacao ? `, ${p!.movimentoAplicacao > 0 ? "aplicações" : "resgates"} ${formatarBRL(Math.abs(p!.movimentoAplicacao))}` : ""}). Se não souber
                o saldo deste mês, deixe como está: o rendimento entra quando você informar o saldo num mês seguinte.
              </span>
            </section>

            <section class="cartao">
              <label style="flex-direction:row;align-items:center;gap:10px;font-weight:400;min-height:44px">
                <input type="checkbox" name="conferido" value="1" required style="width:20px;height:20px;accent-color:#1F6F54" />
                <span style="font-size:14px;line-height:1.4">Conferi o saldo final com o extrato do banco</span>
              </label>
            </section>

            <div class="aviso info">
              Depois de fechado, {mesCurto} só muda se for reaberto, com motivo registrado e o PDF anterior guardado.
            </div>
            <button class="botao largo" type="submit" disabled={!p!.pode} style={p!.pode ? "" : "background:#DDE1DB;color:#56615B;cursor:not-allowed"}>
              Fechar {mesCurto} e gerar PDF
            </button>
          </form>
        </>
      )}

      <VersoesMes competencia={competencia} versoes={versoes} />
      <SecaoPublicacao />
      <SecaoSemestres />

      {fechados.length > 0 && (
        <section class="cartao">
          <h2>Meses fechados</h2>
          {fechados.map((m) => (
            <div class="linha" aria-current={m.competencia === competencia ? "page" : undefined}>
              <div>
                <span class="titulo" style={m.competencia === competencia ? "font-weight:700" : ""}>{nomeDaCompetencia(m.competencia)}</span>
                <span class="pequeno">
                  Fechado em {formatarData(m.fechadaEm ?? "")}
                  {publicados.has(m.competencia) ? " · publicado" : ""}
                </span>
              </div>
              <div style="flex-direction:row;gap:14px;align-items:center">
                {m.competencia !== competencia && <a class="acao" href={link(m.competencia)}>Ver / reabrir</a>}
                <a class="acao" href={`/sindico/fechamento/${m.competencia}/pdf`} target="_blank" rel="noopener">PDF</a>
              </div>
            </div>
          ))}
        </section>
      )}
    </Layout>,
  );
});

fechamento.post("/:mes{[0-9]{4}-[0-9]{2}}", async (c) => {
  const competencia = c.req.param("mes");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia)) return c.notFound();
  const form = await c.req.parseBody();
  const volta = (k: string, m: string) => c.redirect(`/sindico/fechamento?mes=${competencia}&${k}=${encodeURIComponent(m)}`, 303);
  if (form.conferido !== "1") return volta("erro", "Confirme que conferiu o saldo final com o extrato do banco.");
  const saldo = lerValor(String(form.saldo_aplicacao ?? ""));
  if (saldo === undefined || saldo < 0) return volta("erro", "Saldo da aplicação inválido.");
  const r = await fecharMes(c.env, competencia, saldo, c.get("usuario")!.id);
  if (!r.ok) return volta("erro", r.erro);
  const nome = nomeDaCompetencia(competencia);
  return c.redirect(
    `/sindico/fechamento?ok=${encodeURIComponent(
      `${nome} fechado${r.rendimento ? `; rendimento do fundo de ${formatarBRL(r.rendimento)} lançado` : ""}${r.semestral ? "; relatório do semestre gerado" : ""}.`,
    )}`,
    303,
  );
});

fechamento.post("/:mes{[0-9]{4}-[0-9]{2}}/reabrir", async (c) => {
  const competencia = c.req.param("mes");
  const form = await c.req.parseBody();
  const volta = (k: string, m: string, mes = competencia) => c.redirect(`/sindico/fechamento?mes=${mes}&${k}=${encodeURIComponent(m)}`, 303);
  if (form.confirmo !== "1") return volta("erro", "Confirme a reabertura.");
  const r = await reabrirMes(c.env.DB, competencia, String(form.motivo ?? ""), c.get("usuario")!.id);
  if (!r.ok) return volta("erro", r.erro);
  const nomes = r.meses.slice().reverse().map((m) => nomeDaCompetencia(m));
  return volta("ok", `${nomes.join(", ")} ${nomes.length === 1 ? "reaberto" : "reabertos"} para correção.`, r.meses[r.meses.length - 1]);
});

fechamento.post("/semestre/:periodo/reabrir", async (c) => {
  const periodo = c.req.param("periodo");
  if (!/^\d{4}-[12]$/.test(periodo)) return c.notFound();
  const form = await c.req.parseBody();
  const volta = (k: string, m: string) => c.redirect(`/sindico/fechamento?${k}=${encodeURIComponent(m)}`, 303);
  if (form.confirmo !== "1") return volta("erro", "Confirme a reabertura.");
  const r = await reabrirSemestre(c.env.DB, periodo, String(form.motivo ?? ""), c.get("usuario")!.id);
  return volta(r.ok ? "ok" : "erro", r.ok ? `${nomeDoSemestre(periodo)} reaberto. O PDF anterior ficou guardado.` : r.erro);
});

const pdf = (obj: R2ObjectBody, nome: string) =>
  new Response(obj.body, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${nome}"`, "Cache-Control": "private, max-age=3600" },
  });

fechamento.get("/:mes{[0-9]{4}-[0-9]{2}}/versao/:id{[0-9]+}/pdf", async (c) => {
  const mes = c.req.param("mes");
  const id = Number(c.req.param("id"));
  const obj = await pdfVersaoAnterior(c.env, mes, id, false);
  return obj ? pdf(obj, `prestacao-de-contas-${mes}-versao-anterior-${id}.pdf`) : c.notFound();
});

fechamento.get("/semestre/:periodo/versao/:id{[0-9]+}/pdf", async (c) => {
  const periodo = c.req.param("periodo");
  const id = Number(c.req.param("id"));
  const obj = await pdfVersaoSemestre(c.env, periodo, id, false);
  return obj ? pdf(obj, `prestacao-de-contas-semestre-${periodo}-versao-anterior-${id}.pdf`) : c.notFound();
});

fechamento.post("/publicar", async (c) => {
  const ate = String((await c.req.parseBody()).ate ?? "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ate)) return c.redirect(`/sindico/fechamento?erro=${encodeURIComponent("Mês inválido.")}`, 303);
  const n = await publicarAte(c.env.DB, ate, c.get("usuario")!.id);
  return c.redirect(`/sindico/fechamento?ok=${encodeURIComponent(`${n} ${n === 1 ? "mês publicado" : "meses publicados"} aos moradores.`)}`, 303);
});

fechamento.post("/semestre/:periodo", async (c) => {
  const periodo = c.req.param("periodo");
  if (!/^\d{4}-[12]$/.test(periodo)) return c.notFound();
  const r = await gerarSemestral(c.env, periodo, c.get("usuario")!.id);
  return c.redirect(`/sindico/fechamento?${r.ok ? "ok" : "erro"}=${encodeURIComponent(r.ok ? `${nomeDoSemestre(periodo)}: PDF gerado.` : r.erro)}`, 303);
});

fechamento.get("/semestre/:periodo/pdf", async (c) => {
  const obj = await pdfDoSemestre(c.env, c.req.param("periodo"));
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="prestacao-de-contas-semestre-${c.req.param("periodo")}.pdf"`,
      "Cache-Control": "private, max-age=3600",
    },
  });
});

fechamento.get("/:mes{[0-9]{4}-[0-9]{2}}/pdf", async (c) => {
  const obj = await pdfDoMes(c.env, c.req.param("mes"));
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="prestacao-de-contas-${c.req.param("mes")}.pdf"`,
      "Cache-Control": "private, max-age=3600",
    },
  });
});
