import type { Centavos } from "./dinheiro";
import type { Competencia } from "./calendario";
import { formatarBRL } from "./dinheiro";

/**
 * Baixa de contribuições (RN03): créditos de uma casa quitam meses de referência.
 * - Um crédito pode quitar vários meses (atrasados ou adiantados); vários créditos podem quitar o mesmo mês.
 * - Cada mês escolhido fica quitado por inteiro (pagamento parcial está fora do MVP).
 * - A sobra do último crédito fica como crédito da casa, para uma próxima baixa.
 * - Reembolso a compensar (RN06) entra como fonte depois dos créditos: completa o mês sem caixa.
 * - Baixa de mês antigo muda só a contribuição; o caixa continua na data do Pix (RN02, RN04).
 */
export interface MesDevido {
  competencia: Competencia;
  /** Quanto falta para quitar o mês */
  devido: Centavos;
}

export interface Fonte {
  /** Identificador da fonte: "L<id>" crédito (lançamento) ou "R<id>" reembolso compensado */
  chave: string;
  data: string;
  disponivel: Centavos;
}

export interface QuitacaoPlanejada {
  competencia: Competencia;
  chave: string;
  valor: Centavos;
}

export function planejarBaixa(
  meses: MesDevido[],
  fontes: Fonte[],
): { ok: true; quitacoes: QuitacaoPlanejada[]; sobra: Centavos } | { ok: false; erro: string } {
  if (!meses.length) return { ok: false, erro: "Escolha ao menos um mês." };
  if (!fontes.length) return { ok: false, erro: "Escolha ao menos um crédito." };
  const ordMeses = [...meses].sort((a, b) => a.competencia.localeCompare(b.competencia));
  // Créditos (dinheiro) primeiro; o reembolso completa o que faltar e o saldo dele segue para os próximos meses.
  const ordFontes = [...fontes].sort(
    (a, b) => a.chave[0]!.localeCompare(b.chave[0]!) || a.data.localeCompare(b.data) || a.chave.localeCompare(b.chave),
  );
  const devido = ordMeses.reduce((s, m) => s + m.devido, 0);
  const disponivel = ordFontes.reduce((s, f) => s + f.disponivel, 0);
  if (ordMeses.some((m) => m.devido <= 0)) return { ok: false, erro: "Algum mês escolhido já está quitado." };
  if (disponivel < devido) {
    return { ok: false, erro: `Os créditos escolhidos não cobrem os meses: faltam ${formatarBRL(devido - disponivel)}.` };
  }

  const quitacoes: QuitacaoPlanejada[] = [];
  let i = 0;
  let restante = ordFontes[0]!.disponivel;
  for (const m of ordMeses) {
    let falta = m.devido;
    while (falta > 0) {
      const usado = Math.min(falta, restante);
      if (usado > 0) quitacoes.push({ competencia: m.competencia, chave: ordFontes[i]!.chave, valor: usado });
      falta -= usado;
      restante -= usado;
      if (restante === 0 && falta > 0) restante = ordFontes[++i]!.disponivel;
    }
  }
  const usadas = new Set(quitacoes.map((q) => q.chave));
  const ociosa = ordFontes.find((f) => !usadas.has(f.chave));
  if (ociosa) return { ok: false, erro: "Algum crédito ou reembolso escolhido não seria usado: desmarque-o." };
  // Sobra só conta para créditos em dinheiro; sobra de reembolso continua como saldo do reembolso.
  const usadoEmCreditos = quitacoes.filter((q) => q.chave.startsWith("L")).reduce((s, q) => s + q.valor, 0);
  const totalCreditos = ordFontes.filter((f) => f.chave.startsWith("L")).reduce((s, f) => s + f.disponivel, 0);
  return { ok: true, quitacoes, sobra: totalCreditos - usadoEmCreditos };
}

export interface PropostaAutomatica {
  chave: string;
  data: string;
  valor: Centavos;
  meses: Competencia[];
}

/**
 * Baixa automática de uma casa: cada crédito, em ordem de data, quita os meses em aberto mais antigos
 * quando o valor fecha exato (ex.: R$ 480,00 = 4 meses de R$ 120,00). O que não fecha fica para a baixa manual.
 * `meses` deve trazer os meses em aberto e os futuros que podem ser pagos adiantado.
 */
export function baixaAutomatica(
  meses: MesDevido[],
  creditos: Fonte[],
): { propostas: PropostaAutomatica[]; naoFecham: Fonte[] } {
  const abertos = [...meses].filter((m) => m.devido > 0).sort((a, b) => a.competencia.localeCompare(b.competencia));
  const propostas: PropostaAutomatica[] = [];
  const naoFecham: Fonte[] = [];
  for (const c of [...creditos].sort((a, b) => a.data.localeCompare(b.data) || a.chave.localeCompare(b.chave))) {
    let soma = 0;
    let k = 0;
    while (k < abertos.length && soma < c.disponivel) soma += abertos[k++]!.devido;
    if (k > 0 && soma === c.disponivel) {
      propostas.push({ chave: c.chave, data: c.data, valor: c.disponivel, meses: abertos.splice(0, k).map((m) => m.competencia) });
    } else {
      naoFecham.push(c);
    }
  }
  return { propostas, naoFecham };
}
