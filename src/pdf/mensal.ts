import { formatarBRL } from "../domain/dinheiro";
import { formatarData, nomeDaCompetencia } from "../domain/calendario";
import type { RelatorioMensal } from "../dados/relatorio";
import { RelatorioPdf } from "./documento";

const NOMES_CONTA: Record<number, string> = {
  1: "Conta corrente",
  2: "Fundo de reserva (aplicação)",
  3: "Cartão de crédito",
  4: "Reembolsos a pagar a moradores",
};

/** PDF da prestação de contas mensal (RN09). Não identifica casa em nenhum ponto. */
export async function pdfMensal(r: RelatorioMensal, fechadoEm: string): Promise<Uint8Array> {
  const nome = nomeDaCompetencia(r.competencia);
  const pdf = await RelatorioPdf.criar(`Prestação de contas · ${nome}`, `Residencial Chuí · ${nome} · fechado em ${formatarData(fechadoEm)}`);
  const corrente = r.contas.find((c) => c.id === 1)!;
  pdf.cabecalho("Residencial Chuí · prestação de contas mensal", nome, `Fechado em ${formatarData(fechadoEm)}. Valores em reais.`);
  pdf.destaque("Saldo da conta corrente no fim do mês", formatarBRL(corrente.final), `Início do mês: ${formatarBRL(corrente.inicial)}`);

  pdf.secao("Resumo");
  pdf.linha(["Receitas", formatarBRL(r.receitas)], { tom: "receita" });
  pdf.linha(["Despesas", `- ${formatarBRL(r.despesas)}`], { tom: "despesa" });
  pdf.linha(["Resultado do mês", formatarBRL(r.resultado)], { negrito: true });

  pdf.secao("Saldos por conta");
  pdf.linha(["Conta", "Início do mês", "Fim do mês"], { cabecalho: true, pesos: [3, 1.3, 1.3] });
  for (const c of r.contas) {
    if (c.inicial === 0 && c.final === 0 && c.id !== 1) continue;
    pdf.linha([NOMES_CONTA[c.id] ?? c.nome, formatarBRL(c.inicial), formatarBRL(c.final)], { pesos: [3, 1.3, 1.3] });
  }

  pdf.secao("Receitas por categoria");
  if (!r.receitasPorCategoria.length) pdf.paragrafo("Nenhuma receita no mês.");
  for (const x of r.receitasPorCategoria) pdf.linha([x.categoria, formatarBRL(x.valor)], { tom: "receita" });

  pdf.secao("Despesas por categoria");
  if (!r.despesasPorCategoria.length) pdf.paragrafo("Nenhuma despesa no mês.");
  for (const x of r.despesasPorCategoria) pdf.linha([x.categoria, `- ${formatarBRL(x.valor)}`], { tom: "despesa" });

  if (r.listaDespesas.length) {
    pdf.secao("Despesas do mês");
    const pesos = [0.8, 2.6, 2, 1.1, 1.2];
    pdf.linha(["Data", "Descrição", "Categoria", "Comprovante", "Valor"], { cabecalho: true, pesos });
    // Sem comprovante (#54): selo com número; o motivo completo vai em nota abaixo da tabela.
    const notas: string[] = [];
    for (const d of r.listaDespesas) {
      let selo = d.comprovante ? "sim" : "não exigido";
      if (d.semComprovante) {
        notas.push(`(${notas.length + 1}) ${formatarData(d.data, true)} · ${d.descricao}: ${d.semComprovante}`);
        selo = `sem (${notas.length})`;
      }
      pdf.linha([formatarData(d.data, true), d.descricao, d.categoria, selo, `- ${formatarBRL(d.valor)}`], { tom: "despesa", pesos });
    }
    if (notas.length) {
      pdf.espaco(2);
      pdf.paragrafo("Sem comprovante, e por quê:");
      for (const n of notas) pdf.paragrafo(n);
    }
  }

  pdf.secao("Fundo de reserva");
  pdf.linha(["Saldo no fim do mês", formatarBRL(r.fundo.saldo)], { negrito: true });
  if (r.fundo.aplicacoes) pdf.linha([r.fundo.aplicacoes > 0 ? "Aplicações no mês" : "Resgates no mês", formatarBRL(Math.abs(r.fundo.aplicacoes))]);
  pdf.linha(["Rendimento do mês", formatarBRL(r.fundo.rendimento)], { tom: "receita" });

  pdf.secao("Contribuições");
  pdf.linha([`Recebidas do mês: ${r.contribuicoes.pagas} de ${r.contribuicoes.total} casas`, ""]);
  if (r.contribuicoes.recebidoAnteriores) pdf.linha(["Recebido no mês referente a meses anteriores", formatarBRL(r.contribuicoes.recebidoAnteriores)], { tom: "receita" });
  if (r.contribuicoes.recebidoAdiantado) pdf.linha(["Recebido no mês referente a meses seguintes", formatarBRL(r.contribuicoes.recebidoAdiantado)], { tom: "receita" });
  pdf.linha(["Em aberto do mês (inadimplência)", formatarBRL(r.contribuicoes.emAberto)], { negrito: true });
  pdf.paragrafo("Pagamentos em atraso quitam o mês de referência, como se tivessem sido pagos em dia. As casas não são identificadas.");

  if (r.reembolsos.novos.length || r.reembolsos.pagosPorPix || r.reembolsos.abatidos) {
    pdf.secao("Reembolsos de despesas pagas por moradores");
    for (const x of r.reembolsos.novos) pdf.linha([`Reembolso de despesa: ${x.descricao}`, `- ${formatarBRL(x.valor)}`], { tom: "despesa" });
    if (r.reembolsos.pagosPorPix) pdf.linha(["Devolvido por Pix no mês", formatarBRL(r.reembolsos.pagosPorPix)]);
    if (r.reembolsos.abatidos) pdf.linha(["Abatido em contribuições no mês", formatarBRL(r.reembolsos.abatidos)]);
  }
  return pdf.salvar();
}
