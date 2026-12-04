import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Aviso, Layout } from "../web/layout";
import { formatarBRL } from "../domain/dinheiro";
import { hojeEmBrasilia, nomeDaCompetencia } from "../domain/calendario";
import { NOME_SITUACAO_MES, NOTA_SALDOS_DE_HOJE, SIMBOLO, relatorioEmCsv, type FiltroPeriodo, type SituacaoMesCasa } from "../domain/relatorioPagamentos";
import { gerarRelatorioPagamentos } from "../dados/relatorioPagamentos";
import { pdfPagamentos } from "../pdf/pagamentos";

/**
 * #56: relatório executivo de pagamentos por casa (montado em /sindico/relatorios; o acesso já é só do síndico).
 * Tem nomes de responsáveis e atrasos: nunca é exposto ao morador nem publicado.
 */
export const relatorios = new Hono<Ambiente>();

const COR: Record<SituacaoMesCasa, string> = { PAGO: "var(--verde)", ABERTO: "var(--despesa)", ABATIDO: "#21549A", ANTES: "var(--sub)" };
const MES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

function lerFiltro(q: (k: string) => string | undefined): { filtro: FiltroPeriodo; soComPendencia: boolean; query: string } {
  const filtro: FiltroPeriodo = {};
  const ano = q("ano");
  if (ano) filtro.ano = ano;
  else {
    if (q("de")) filtro.de = q("de");
    if (q("ate")) filtro.ate = q("ate");
  }
  const soComPendencia = q("pendentes") === "1";
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries({ ano: filtro.ano, de: filtro.de, ate: filtro.ate, pendentes: soComPendencia ? "1" : undefined })) if (v) params.set(k, v);
  const query = params.toString();
  return { filtro, soComPendencia, query: query ? `?${query}` : "" };
}

relatorios.get("/pagamentos", async (c) => {
  const f = lerFiltro((k) => c.req.query(k));
  const hoje = hojeEmBrasilia();
  const r = await gerarRelatorioPagamentos(c.env.DB, { hoje, ...f, usuarioId: c.get("usuario")!.id, formato: "TELA" });
  const anos = Array.from({ length: Number(hoje.slice(0, 4)) - 2024 }, (_, i) => String(2025 + i));
  return c.html(
    <Layout titulo="Pagamentos por casa" aba="cobrancas">
      <a class="voltar" href="/sindico/cobrancas">‹ Cobranças</a>
      <header class="topo">
        <div>
          <span class="sub">Só o síndico vê · não é publicado</span>
          <h1>Pagamentos por casa</h1>
        </div>
      </header>
      <form class="cartao campos" method="get" action="/sindico/relatorios/pagamentos">
        <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">
          <label>
            Ano
            <select name="ano">
              <option value="">Período</option>
              {anos.map((a) => (
                <option value={a} selected={f.filtro.ano === a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
          <label>
            De
            <input type="month" name="de" value={f.filtro.de ?? ""} />
          </label>
          <label>
            Até
            <input type="month" name="ate" value={f.filtro.ate ?? ""} />
          </label>
        </div>
        <label style="flex-direction:row;align-items:center;gap:8px">
          <input type="checkbox" name="pendentes" value="1" checked={f.soComPendencia} />
          Só casas com pendência
        </label>
        <button class="botao secundario" type="submit">Filtrar</button>
        <span class="pequeno">Sem filtro: do início do sistema até o mês anterior. O mês corrente nunca entra.</span>
      </form>

      {"erro" in r ? (
        <Aviso erro={r.erro} />
      ) : (
        <>
          <section class="cartao">
            <div class="cab">
              <h2>
                {nomeDaCompetencia(r.de)} a {nomeDaCompetencia(r.ate)}
              </h2>
              <span class="sub">
                <a class="acao" href={`/sindico/relatorios/pagamentos.pdf${f.query}`} target="_blank" rel="noopener">
                  PDF
                </a>{" "}
                ·{" "}
                <a class="acao" href={`/sindico/relatorios/pagamentos.csv${f.query}`}>
                  CSV
                </a>
              </span>
            </div>
            <div style="overflow-x:auto">
              <table style="border-collapse:collapse;font-size:12px;white-space:nowrap">
                <thead>
                  <tr>
                    <th style="text-align:left;padding:4px 6px">Casa</th>
                    <th style="text-align:left;padding:4px 6px">Responsáveis</th>
                    {r.meses.map((m) => (
                      <th style="padding:4px 3px;font-weight:500;color:var(--sub)" title={nomeDaCompetencia(m)}>
                        {MES[Number(m.slice(5, 7)) - 1]}
                        <br />
                        {m.slice(2, 4)}
                      </th>
                    ))}
                    <th style="padding:4px 6px">Pagos</th>
                    <th style="padding:4px 6px">Em aberto</th>
                    <th style="padding:4px 6px">Valor em aberto</th>
                    <th style="padding:4px 6px">A compensar</th>
                    <th style="padding:4px 6px">Saldo a acertar</th>
                  </tr>
                </thead>
                <tbody>
                  {r.casas.map((casa) => (
                    <tr style="border-top:1px solid var(--borda)">
                      <td style="padding:6px">
                        <a href={`/sindico/pendencias/casa/${casa.unidadeId}`}>Casa {casa.unidadeId}</a>
                      </td>
                      <td style="padding:6px;max-width:220px;overflow:hidden;text-overflow:ellipsis" title={casa.responsaveis.join(", ")}>
                        {casa.responsaveis.join(", ") || "—"}
                      </td>
                      {casa.meses.map((m) => (
                        <td
                          style={`text-align:center;padding:4px 3px;color:${COR[m.situacao]};font-weight:600`}
                          title={`${nomeDaCompetencia(m.competencia)}: ${NOME_SITUACAO_MES[m.situacao]}${m.devido ? ` (${formatarBRL(m.devido)})` : ""}`}
                        >
                          {SIMBOLO[m.situacao]}
                        </td>
                      ))}
                      <td style="text-align:center">{casa.mesesPagos}</td>
                      <td style={`text-align:center;${casa.mesesEmAberto ? "color:var(--despesa);font-weight:600" : ""}`}>{casa.mesesEmAberto}</td>
                      <td style="text-align:right;padding:0 6px">{formatarBRL(casa.emAberto)}</td>
                      <td style="text-align:right;padding:0 6px">{formatarBRL(casa.aReembolsar + casa.credito)}</td>
                      <td style={`text-align:right;padding:0 6px;font-weight:600;${casa.aAcertar > 0 ? "color:var(--despesa)" : ""}`}>{formatarBRL(casa.aAcertar)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {r.casas.length === 0 && <span class="sub">Nenhuma casa com pendência no período.</span>}
            <span class="pequeno">
              {(["PAGO", "ABERTO", "ABATIDO", "ANTES"] as const).map((s) => `${SIMBOLO[s]} ${NOME_SITUACAO_MES[s]}`).join(" · ")}. A compensar = reembolsos a
              compensar + crédito sem baixa. {NOTA_SALDOS_DE_HOJE}
            </span>
          </section>

          <section class="cartao">
            <h2>Total do condomínio</h2>
            <div class="linha">
              <span>Arrecadado no período</span>
              <span class="valor receita">{formatarBRL(r.rodape.arrecadado)}</span>
            </div>
            <div class="linha">
              <span>Em aberto no período</span>
              <span class="valor despesa">{formatarBRL(r.rodape.emAberto)}</span>
            </div>
            <div class="linha">
              <span>Adimplência (arrecadado ÷ devido)</span>
              <strong>{r.rodape.adimplencia}%</strong>
            </div>
            <div class="linha">
              <span>Casas em dia</span>
              <strong>
                {r.rodape.casasEmDia} de {r.rodape.totalCasas}
              </strong>
            </div>
          </section>
        </>
      )}
    </Layout>,
  );
});

relatorios.get("/pagamentos.pdf", async (c) => {
  const f = lerFiltro((k) => c.req.query(k));
  const hoje = hojeEmBrasilia();
  const r = await gerarRelatorioPagamentos(c.env.DB, { hoje, ...f, usuarioId: c.get("usuario")!.id, formato: "PDF" });
  if ("erro" in r) return c.redirect(`/sindico/relatorios/pagamentos${f.query}`, 303);
  const bytes = await pdfPagamentos(r, hoje);
  return new Response(bytes, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="pagamentos-por-casa-${r.de}-a-${r.ate}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
});

relatorios.get("/pagamentos.csv", async (c) => {
  const f = lerFiltro((k) => c.req.query(k));
  const r = await gerarRelatorioPagamentos(c.env.DB, { hoje: hojeEmBrasilia(), ...f, usuarioId: c.get("usuario")!.id, formato: "CSV" });
  if ("erro" in r) return c.redirect(`/sindico/relatorios/pagamentos${f.query}`, 303);
  return new Response(relatorioEmCsv(r), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="pagamentos-por-casa-${r.de}-a-${r.ate}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
});
