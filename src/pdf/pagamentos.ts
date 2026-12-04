import { formatarBRL } from "../domain/dinheiro";
import { formatarData, nomeDaCompetencia } from "../domain/calendario";
import { LETRA, NOME_SITUACAO_MES, NOTA_SALDOS_DE_HOJE, type RelatorioPagamentos, type SituacaoMesCasa } from "../domain/relatorioPagamentos";
import { RelatorioPdf, type Tom } from "./documento";

const COR: Record<SituacaoMesCasa, Tom | undefined> = { PAGO: "receita", ABERTO: "despesa", ABATIDO: "azul", ANTES: "sub" };
const MES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** #56: relatório executivo de pagamentos por casa, em paisagem, pronto para imprimir. Só o síndico. */
export async function pdfPagamentos(r: RelatorioPagamentos, geradoEm: string): Promise<Uint8Array> {
  const periodo = `${nomeDaCompetencia(r.de)} a ${nomeDaCompetencia(r.ate)}`;
  const pdf = await RelatorioPdf.criar(`Pagamentos por casa · ${periodo}`, `Residencial Chuí · uso do síndico · gerado em ${formatarData(geradoEm)}`, {
    paisagem: true,
  });
  pdf.cabecalho("Residencial Chuí · documento interno do síndico (não publicar)", "Pagamentos por casa", periodo);

  // Uma tabela por ano, sempre com os 12 meses (fora do período, célula vazia): as colunas se alinham.
  const anos = [...new Set(r.meses.map((m) => m.slice(0, 4)))];
  const pesos = [0.7, 3.2, ...MES.map(() => 0.42)];
  for (const ano of anos) {
    pdf.secao(ano);
    pdf.linha(["Casa", "Responsáveis", ...MES], { cabecalho: true, pesos, ultimaADireita: false });
    for (const c of r.casas) {
      const cel = MES.map((_, i) => c.meses.find((m) => m.competencia === `${ano}-${String(i + 1).padStart(2, "0")}`));
      pdf.linha([`Casa ${c.unidadeId}`, c.responsaveis.join(", ") || "-", ...cel.map((m) => (m ? LETRA[m.situacao] : ""))], {
        pesos,
        cores: [undefined, undefined, ...cel.map((m) => (m ? COR[m.situacao] : undefined))],
        tamanho: 9,
        ultimaADireita: false,
      });
    }
  }
  pdf.paragrafo(`Legenda: ${(["PAGO", "ABERTO", "ABATIDO", "ANTES"] as const).map((s) => `${LETRA[s]} = ${NOME_SITUACAO_MES[s]}`).join(" · ")}.`);

  pdf.secao("Totais por casa");
  const pesosTotais = [0.8, 0.9, 1, 1.3, 1.4, 1.3, 1.3];
  pdf.linha(["Casa", "Meses pagos", "Meses em aberto", "Valor em aberto", "Reembolsos a compensar", "Crédito sem baixa", "Saldo a acertar"], { cabecalho: true, pesos: pesosTotais });
  for (const c of r.casas) {
    pdf.linha(
      [`Casa ${c.unidadeId}`, String(c.mesesPagos), String(c.mesesEmAberto), formatarBRL(c.emAberto), formatarBRL(c.aReembolsar), formatarBRL(c.credito), formatarBRL(c.aAcertar)],
      { pesos: pesosTotais, cores: [undefined, undefined, c.mesesEmAberto ? "despesa" : undefined], tom: c.aAcertar > 0 ? "despesa" : undefined },
    );
  }

  pdf.secao("Total do condomínio");
  pdf.linha(["Arrecadado no período", formatarBRL(r.rodape.arrecadado)], { tom: "receita" });
  pdf.linha(["Em aberto no período", formatarBRL(r.rodape.emAberto)], { tom: "despesa" });
  pdf.linha(["Adimplência (arrecadado ÷ devido)", `${r.rodape.adimplencia}%`], { negrito: true });
  pdf.linha(["Casas em dia", `${r.rodape.casasEmDia} de ${r.rodape.totalCasas}`]);
  pdf.paragrafo("Saldo a acertar = meses em aberto − reembolsos a compensar − crédito sem baixa (mesma regra do relatório de pendências). O mês corrente fica de fora.");
  pdf.paragrafo(NOTA_SALDOS_DE_HOJE);
  return pdf.salvar();
}
