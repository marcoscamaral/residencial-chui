import { formatarBRL } from "../domain/dinheiro";
import { formatarData } from "../domain/calendario";
import { NOME_PRIORIDADE, NOME_SITUACAO, agruparObras } from "../domain/obras";
import type { ObraDetalhe, ObraLista } from "../dados/obras";

/** Peças de tela comuns ao síndico e ao morador (#55). */

export function EstimadoRealizado(props: { o: ObraLista }) {
  const { custoEstimado: est, realizado } = props.o;
  return (
    <span class="pequeno">
      Estimado {est === null ? "—" : formatarBRL(est)} · realizado {formatarBRL(realizado)}
      {est !== null && est > 0 ? ` (${Math.round((realizado / est) * 100)}%)` : ""}
    </span>
  );
}

export function ListaObras(props: { obras: ObraLista[]; href: (id: number) => string; vazio: string }) {
  const grupos = agruparObras(props.obras);
  if (!grupos.length) return <div class="aviso info">{props.vazio}</div>;
  return (
    <>
      {grupos.map((g) => (
        <section class="cartao">
          <div class="cab">
            <h2>{g.nome}</h2>
            <span class="sub">{g.obras.length}</span>
          </div>
          <div class="lista">
            {g.obras.map((o) => (
              <a class="item linha" href={props.href(o.id)}>
                <div>
                  <span class="titulo">{o.titulo}</span>
                  <span class="pequeno">
                    Prioridade {NOME_PRIORIDADE[o.prioridade].toLowerCase()} · {o.local}
                    {o.dataConclusao ? ` · concluída em ${formatarData(o.dataConclusao)}` : o.dataPrevista ? ` · prevista para ${formatarData(o.dataPrevista)}` : ""}
                  </span>
                  <EstimadoRealizado o={o} />
                </div>
                <span class="sub" aria-hidden="true">›</span>
              </a>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

/** Situação, datas, estimado × realizado, descrição, anexos, despesas e histórico. */
/** Compra parcelada no cartão ligada à obra (#69): "parcelado em 6 vezes: 2 pagas, 4 a vencer". */
export interface CompraParceladaObra {
  descricao: string;
  valorTotal: number;
  resumo: { total: number; pagas: number; aVencer: number; canceladas: number };
}

export function DetalheObra(props: { o: ObraDetalhe; hrefAnexo: (anexo: number) => string; notaDespesas?: string; compras?: CompraParceladaObra[] }) {
  const o = props.o;
  return (
    <>
      <section class="cartao">
        <div class="cab">
          <span class="selo">{NOME_SITUACAO[o.situacao]}</span>
          <span class="sub">Prioridade {NOME_PRIORIDADE[o.prioridade].toLowerCase()}</span>
        </div>
        <span class="pequeno">Local: {o.local}</span>
        {o.descricao && <p style="margin:0;white-space:pre-line;font-size:14px;line-height:1.5">{o.descricao}</p>}
        <span class="pequeno">
          {o.dataPrevista ? `Prevista para ${formatarData(o.dataPrevista)}` : "Sem data prevista"}
          {o.dataConclusao ? ` · concluída em ${formatarData(o.dataConclusao)}` : ""}
        </span>
        <EstimadoRealizado o={o} />
      </section>

      {o.anexos.length > 0 && (
        <section class="cartao">
          <h2>Fotos e orçamentos</h2>
          {o.anexos.map((a) => (
            <a class="acao" href={props.hrefAnexo(a.id)} target="_blank" rel="noopener">
              {a.nome} · {formatarData(a.enviadoEm)}
            </a>
          ))}
        </section>
      )}

      <section class="cartao">
        <div class="cab">
          <h2>Despesas da obra</h2>
          <span class="sub">{formatarBRL(o.realizado)}</span>
        </div>
        {props.notaDespesas && <span class="pequeno">{props.notaDespesas}</span>}
        {o.despesas.length === 0 && <span class="sub">Nenhuma despesa ligada a esta obra.</span>}
        {o.despesas.map((d) => (
          <div class="linha">
            <div>
              <span class="titulo" style={d.estornada || d.estorno ? "text-decoration:line-through;opacity:.6" : ""}>
                {d.descricao}
              </span>
              <span class="pequeno">
                {formatarData(d.data)} · {d.categoria}
                {d.estorno ? " · estorno" : d.estornada ? " · estornada" : ""}
              </span>
            </div>
            <span class={`valor ${d.valor > 0 ? "despesa" : "receita"}`}>{d.valor > 0 ? `− ${formatarBRL(d.valor)}` : `+ ${formatarBRL(-d.valor)}`}</span>
          </div>
        ))}
      </section>

      {props.compras && props.compras.length > 0 && (
        <section class="cartao">
          <h2>Compras no cartão</h2>
          {props.compras.map((k) => (
            <div class="linha">
              <div>
                <span class="titulo">{k.descricao}</span>
                <span class="pequeno">
                  {k.resumo.total === 1 ? "à vista" : `parcelado em ${k.resumo.total} vezes`}: {k.resumo.pagas} {k.resumo.pagas === 1 ? "paga" : "pagas"},{" "}
                  {k.resumo.aVencer} a vencer{k.resumo.canceladas ? `, ${k.resumo.canceladas} cancelada(s)` : ""}
                </span>
              </div>
              <span class="valor despesa">− {formatarBRL(k.valorTotal)}</span>
            </div>
          ))}
          <span class="pequeno">O custo realizado soma só as parcelas já vencidas.</span>
        </section>
      )}

      <section class="cartao">
        <h2>Histórico</h2>
        {o.historico.map((h) => (
          <div style="display:flex;flex-direction:column;gap:2px">
            <span class="titulo" style="font-size:14px">
              {h.de ? `${NOME_SITUACAO[h.de]} → ${NOME_SITUACAO[h.para]}` : `Cadastrada como ${NOME_SITUACAO[h.para].toLowerCase()}`}
            </span>
            <span class="pequeno">
              {formatarData(h.quando)} · {h.quem}
              {h.observacao ? ` · ${h.observacao}` : ""}
            </span>
          </div>
        ))}
      </section>
    </>
  );
}
