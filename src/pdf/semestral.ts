import { MOTIVO_HISTORICO } from "../domain/comprovantes";
import { NOME_SITUACAO } from "../domain/obras";
import { formatarBRL } from "../domain/dinheiro";
import { formatarData, nomeDaCompetencia } from "../domain/calendario";
import { nomeDoSemestre } from "../domain/fechamento";
import type { RelatorioSemestral } from "../dados/relatorio";
import { RelatorioPdf } from "./documento";

const NOMES_CONTA: Record<number, string> = {
  1: "Conta corrente",
  2: "Fundo de reserva (aplicação)",
  3: "Cartão de crédito",
  4: "Reembolsos a pagar a moradores",
};
const mesCurto = (c: string) => nomeDaCompetencia(c).slice(0, 3).toLowerCase();

/** PDF do fechamento semestral (RN10). Não identifica casa em nenhum ponto. */
export async function pdfSemestral(r: RelatorioSemestral, geradoEm: string): Promise<Uint8Array> {
  const nome = nomeDoSemestre(r.semestre);
  const pdf = await RelatorioPdf.criar(`Prestação de contas · ${nome}`, `Residencial Chuí · ${nome} · gerado em ${formatarData(geradoEm)}`);
  pdf.cabecalho("Residencial Chuí · fechamento semestral", nome, `Gerado em ${formatarData(geradoEm)}, com os ${r.meses.length} meses fechados.`);
  pdf.destaque("Resultado do semestre", formatarBRL(r.receitas - r.despesas), `Receitas ${formatarBRL(r.receitas)} · despesas ${formatarBRL(r.despesas)}`);

  pdf.secao("Saldos por conta");
  pdf.linha(["Conta", "Início do semestre", "Fim do semestre"], { cabecalho: true, pesos: [3, 1.4, 1.4] });
  for (const c of r.contas) {
    if (c.inicial === 0 && c.final === 0 && c.id !== 1) continue;
    pdf.linha([NOMES_CONTA[c.id] ?? c.nome, formatarBRL(c.inicial), formatarBRL(c.final)], { pesos: [3, 1.4, 1.4] });
  }

  pdf.secao("Mês a mês");
  pdf.barras(
    r.meses.map((m) => mesCurto(m.competencia)),
    [
      { nome: "Receitas", valores: r.meses.map((m) => m.receitas), cor: "receita" },
      { nome: "Despesas", valores: r.meses.map((m) => m.despesas), cor: "despesa" },
    ],
    formatarBRL,
  );
  pdf.linha(["Mês", "Receitas", "Despesas", "Resultado"], { cabecalho: true, pesos: [2, 1.3, 1.3, 1.3] });
  for (const m of r.meses) {
    pdf.linha([nomeDaCompetencia(m.competencia), formatarBRL(m.receitas), `- ${formatarBRL(m.despesas)}`, formatarBRL(m.resultado)], {
      pesos: [2, 1.3, 1.3, 1.3],
    });
  }
  pdf.linha(["Total", formatarBRL(r.receitas), `- ${formatarBRL(r.despesas)}`, formatarBRL(r.receitas - r.despesas)], {
    negrito: true,
    pesos: [2, 1.3, 1.3, 1.3],
  });

  pdf.secao("Despesas por categoria");
  if (!r.despesasPorCategoria.length) pdf.paragrafo("Nenhuma despesa no semestre.");
  for (const x of r.despesasPorCategoria) {
    const pct = r.despesas ? Math.round((x.valor / r.despesas) * 100) : 0;
    pdf.linha([x.categoria, `${pct}%`, `- ${formatarBRL(x.valor)}`], { tom: "despesa", pesos: [3, 0.6, 1.4] });
  }
  if (r.maioresGastos.length) {
    pdf.espaco(4);
    pdf.linha(["Maiores gastos do semestre", ""], { cabecalho: true, pesos: [5, 1] });
    for (const g of r.maioresGastos) {
      const cat = g.semComprovante ? `${g.categoria} · sem comprovante` : g.categoria;
      pdf.linha([formatarData(g.data, true), g.descricao, cat, `- ${formatarBRL(g.valor)}`], { tom: "despesa", pesos: [0.8, 2.6, 2, 1.2] });
    }
  }

  // #54: nada fica escondido. Histórico em resumo (detalhe nos relatórios mensais); justificadas uma a uma.
  if (r.semComprovante.length) {
    pdf.secao("Despesas sem comprovante");
    const historico = r.semComprovante.filter((d) => d.motivo === MOTIVO_HISTORICO);
    if (historico.length) {
      const total = historico.reduce((t, d) => t + d.valor, 0);
      pdf.paragrafo(
        `${historico.length} ${historico.length === 1 ? "despesa" : "despesas"} sem comprovante (${MOTIVO_HISTORICO.toLowerCase()}), somando ${formatarBRL(total)}. Cada uma aparece no relatório do mês.`,
      );
    }
    for (const d of r.semComprovante.filter((x) => x.motivo !== MOTIVO_HISTORICO)) {
      pdf.paragrafo(`${formatarData(d.data, true)} · ${d.descricao} · - ${formatarBRL(d.valor)} · Motivo: ${d.motivo}`);
    }
  }

  pdf.secao("Fundo de reserva");
  pdf.linha(["Mês", "Aplicações/resgates", "Rendimento", "Saldo"], { cabecalho: true, pesos: [2, 1.4, 1.2, 1.3] });
  for (const m of r.meses) {
    pdf.linha([nomeDaCompetencia(m.competencia), formatarBRL(m.fundo.aplicacoes), formatarBRL(m.fundo.rendimento), formatarBRL(m.fundo.saldo)], {
      pesos: [2, 1.4, 1.2, 1.3],
    });
  }
  pdf.linha(
    ["Total do semestre", formatarBRL(r.meses.reduce((s, m) => s + m.fundo.aplicacoes, 0)), formatarBRL(r.meses.reduce((s, m) => s + m.fundo.rendimento, 0)), ""],
    { negrito: true, pesos: [2, 1.4, 1.2, 1.3] },
  );

  pdf.secao("Contribuições");
  const pct = r.contribuicoes.total ? Math.round((r.contribuicoes.pagas / r.contribuicoes.total) * 100) : 0;
  pdf.linha([`Recebidas: ${r.contribuicoes.pagas} de ${r.contribuicoes.total} (${pct}%)`, ""]);
  pdf.linha(["Em aberto no semestre", formatarBRL(r.contribuicoes.emAberto)], { negrito: true });
  pdf.paragrafo("As casas não são identificadas. Pagamentos em atraso quitam o mês de referência.");

  if (r.obras.length) {
    pdf.secao("Obras do semestre");
    const pesos = [2.6, 1.3, 1.2, 1.2];
    pdf.linha(["Obra", "Situação", "Estimado", "Realizado"], { cabecalho: true, pesos });
    for (const o of r.obras) {
      const situacao = o.situacao === "CONCLUIDA" && o.dataConclusao ? `concluída ${formatarData(o.dataConclusao, true)}` : NOME_SITUACAO[o.situacao].toLowerCase();
      pdf.linha([o.titulo, situacao, o.estimado === null ? "—" : formatarBRL(o.estimado), formatarBRL(o.realizado)], { pesos });
    }
    pdf.paragrafo("Realizado: despesas ligadas à obra até o fim do semestre, com os estornos descontados.");
  }

  if (r.reembolsos || r.chamadasExtras) {
    pdf.secao("Reembolsos e chamadas extras");
    if (r.reembolsos) pdf.linha(["Despesas pagas por moradores (reembolsos)", formatarBRL(r.reembolsos)]);
    if (r.chamadasExtras) pdf.linha(["Chamadas extras (rateio)", formatarBRL(r.chamadasExtras)]);
  }
  return pdf.salvar();
}
