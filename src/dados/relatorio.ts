import type { Competencia } from "../domain/calendario";
import { ultimoDiaDoMes } from "../domain/fechamento";
import { mesVizinho } from "../domain/lancamentos";
import { CATEGORIA_A_CLASSIFICAR } from "../domain/classificacao";
import { motivoSemComprovante } from "../domain/comprovantes";
import { obrasDoSemestre, type Situacao } from "../domain/obras";
import { mesesDoSemestre } from "../domain/fechamento";

/**
 * Números de um mês para a prestação de contas (PDF e telas do morador).
 * Nada aqui identifica casa: contribuições só em quantidade e total; reembolsos sem casa.
 */
export interface RelatorioMensal {
  competencia: Competencia;
  contas: { id: number; nome: string; inicial: number; final: number }[];
  receitas: number;
  despesas: number;
  resultado: number;
  receitasPorCategoria: { categoria: string; valor: number }[];
  despesasPorCategoria: { categoria: string; valor: number }[];
  listaDespesas: DespesaDoRelatorio[];
  fundo: { saldo: number; rendimento: number; aplicacoes: number };
  contribuicoes: { pagas: number; total: number; emAberto: number; recebidoAnteriores: number; recebidoAdiantado: number };
  reembolsos: { novos: { descricao: string; valor: number }[]; pagosPorPix: number; abatidos: number };
}

/**
 * Despesa na prestação de contas. Sem comprovante em categoria que exige: selo "Sem comprovante"
 * com o motivo (histórico anterior a 2027 ou a justificativa do síndico, #54). Nada fica escondido.
 */
export interface DespesaDoRelatorio {
  id: number;
  data: string;
  descricao: string;
  categoria: string;
  valor: number;
  comprovante: boolean;
  exigeComprovante: boolean;
  /** Preenchido quando a categoria exige comprovante e a despesa não tem. */
  semComprovante: string | null;
}

const ATIVO = `l.estorno_de_id IS NULL AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)`;

export async function relatorioMensal(db: D1Database, c: Competencia): Promise<RelatorioMensal> {
  const fim = ultimoDiaDoMes(c);
  const fimAnterior = ultimoDiaDoMes(mesVizinho(c, -1));
  const [contas, porTipo, porCategoria, despesas, fundo, contrib, recebido, reembNovos, reembMov] = await db.batch([
    db
      .prepare(
        `SELECT k.id, k.nome,
                COALESCE((SELECT SUM(valor_centavos) FROM lancamento WHERE conta_id = k.id AND data <= ?1), 0) AS inicial,
                COALESCE((SELECT SUM(valor_centavos) FROM lancamento WHERE conta_id = k.id AND data <= ?2), 0) AS final
         FROM conta k ORDER BY k.id`,
      )
      .bind(fimAnterior, fim),
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN tipo = 'RECEITA' THEN valor_centavos END), 0) AS receitas,
                COALESCE(-SUM(CASE WHEN tipo = 'DESPESA' THEN valor_centavos END), 0) AS despesas
         FROM lancamento WHERE substr(data, 1, 7) = ?1`,
      )
      .bind(c),
    db
      .prepare(
        `SELECT l.tipo, c.nome AS categoria, SUM(l.valor_centavos) AS valor
         FROM lancamento l JOIN categoria c ON c.id = l.categoria_id
         WHERE substr(l.data, 1, 7) = ?1 AND l.tipo IN ('RECEITA', 'DESPESA')
         GROUP BY l.tipo, c.nome HAVING SUM(l.valor_centavos) <> 0 ORDER BY ABS(SUM(l.valor_centavos)) DESC`,
      )
      .bind(c),
    db
      .prepare(
        `SELECT l.id, l.data, l.descricao_publica AS descricao, c.nome AS categoria, -l.valor_centavos AS valor,
                EXISTS (SELECT 1 FROM comprovante p WHERE p.lancamento_id = l.id) AS comprovante, c.exige_comprovante AS exige,
                (SELECT j.texto FROM justificativa_sem_comprovante j WHERE j.lancamento_id = l.id) AS justificativa
         FROM lancamento l JOIN categoria c ON c.id = l.categoria_id
         WHERE substr(l.data, 1, 7) = ?1 AND l.tipo = 'DESPESA' AND ${ATIVO}
         ORDER BY l.data, l.id`,
      )
      .bind(c),
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN l.origem = 'SISTEMA' THEN l.valor_centavos END), 0) AS rendimento,
                COALESCE(SUM(CASE WHEN l.origem <> 'SISTEMA' THEN l.valor_centavos END), 0) AS aplicacoes
         FROM lancamento l WHERE l.conta_id = 2 AND substr(l.data, 1, 7) = ?1`,
      )
      .bind(c),
    db
      .prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(status = 'QUITADA'), 0) AS pagas,
                COALESCE(SUM(valor_centavos - COALESCE((SELECT SUM(q.valor_centavos) FROM quitacao q
                   WHERE q.unidade_id = x.unidade_id AND q.competencia = x.competencia), 0)), 0) AS emAberto
         FROM contribuicao x WHERE competencia = ?1`,
      )
      .bind(c),
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN q.competencia < ?1 THEN q.valor_centavos END), 0) AS anteriores,
                COALESCE(SUM(CASE WHEN q.competencia > ?1 THEN q.valor_centavos END), 0) AS adiantado
         FROM quitacao q JOIN lancamento l ON l.id = q.lancamento_id WHERE substr(l.data, 1, 7) = ?1`,
      )
      .bind(c),
    db
      .prepare(
        `SELECT l.descricao_publica AS descricao, -l.valor_centavos AS valor FROM lancamento l
         WHERE l.conta_id = 4 AND l.tipo = 'DESPESA' AND substr(l.data, 1, 7) = ?1 AND ${ATIVO} ORDER BY l.data`,
      )
      .bind(c),
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN l.tipo = 'MOVIMENTACAO' THEN l.valor_centavos END), 0) AS pix,
                COALESCE(SUM(CASE WHEN l.tipo = 'RECEITA' THEN l.valor_centavos END), 0) AS abatido
         FROM lancamento l WHERE l.conta_id = 4 AND substr(l.data, 1, 7) = ?1`,
      )
      .bind(c),
  ]);
  const t = porTipo!.results[0] as { receitas: number; despesas: number };
  const cats = porCategoria!.results as { tipo: string; categoria: string; valor: number }[];
  const f = fundo!.results[0] as { rendimento: number; aplicacoes: number };
  const k = contrib!.results[0] as { total: number; pagas: number; emAberto: number };
  const r = recebido!.results[0] as { anteriores: number; adiantado: number };
  const m = reembMov!.results[0] as { pix: number; abatido: number };
  const lista = (contas!.results as { id: number; nome: string; inicial: number; final: number }[]);
  return {
    competencia: c,
    contas: lista,
    receitas: t.receitas,
    despesas: t.despesas,
    resultado: t.receitas - t.despesas,
    receitasPorCategoria: cats.filter((x) => x.tipo === "RECEITA").map((x) => ({ categoria: x.categoria, valor: x.valor })),
    despesasPorCategoria: cats.filter((x) => x.tipo === "DESPESA").map((x) => ({ categoria: x.categoria, valor: -x.valor })),
    listaDespesas: (despesas!.results as (Omit<DespesaDoRelatorio, "exigeComprovante" | "semComprovante"> & { exige: number; justificativa: string | null })[]).map(
      ({ exige, justificativa, ...d }) => ({
        ...d,
        comprovante: Boolean(d.comprovante),
        exigeComprovante: Boolean(exige),
        semComprovante: exige && !d.comprovante ? motivoSemComprovante({ data: d.data, valor: d.valor, justificativa }) : null,
      }),
    ),
    fundo: { saldo: lista.find((x) => x.id === 2)?.final ?? 0, rendimento: f.rendimento, aplicacoes: f.aplicacoes },
    contribuicoes: { pagas: k.pagas, total: k.total, emAberto: k.emAberto, recebidoAnteriores: r.anteriores, recebidoAdiantado: r.adiantado },
    reembolsos: { novos: reembNovos!.results as { descricao: string; valor: number }[], pagosPorPix: m.pix, abatidos: m.abatido },
  };
}

/** Guarda de segurança: relatório nunca deve sair com lançamento provisório. */
export async function temProvisorio(db: D1Database, c: Competencia): Promise<boolean> {
  const r = await db
    .prepare(
      `SELECT 1 FROM lancamento l JOIN categoria k ON k.id = l.categoria_id
       WHERE k.nome = ?1 AND substr(l.data, 1, 7) = ?2 AND ${ATIVO} LIMIT 1`,
    )
    .bind(CATEGORIA_A_CLASSIFICAR, c)
    .first();
  return !!r;
}

export interface RelatorioSemestral {
  semestre: string;
  meses: RelatorioMensal[];
  contas: { id: number; nome: string; inicial: number; final: number }[];
  receitas: number;
  despesas: number;
  despesasPorCategoria: { categoria: string; valor: number }[];
  maioresGastos: { data: string; descricao: string; categoria: string; valor: number; semComprovante: string | null }[];
  /** Despesas do semestre sem comprovante, com o motivo (#54). */
  semComprovante: { data: string; descricao: string; valor: number; motivo: string }[];
  contribuicoes: { pagas: number; total: number; emAberto: number };
  reembolsos: number;
  chamadasExtras: number;
  /** #55: obras concluídas no semestre e em andamento, com o realizado até o fim do semestre. */
  obras: { titulo: string; situacao: Situacao; dataConclusao: string | null; estimado: number | null; realizado: number }[];
}

/** Soma os meses do semestre (já fechados) para o relatório semestral. */
export async function relatorioSemestral(db: D1Database, semestre: string, competencias: string[]): Promise<RelatorioSemestral> {
  const meses: RelatorioMensal[] = [];
  for (const c of competencias) meses.push(await relatorioMensal(db, c));
  const primeiro = meses[0]!;
  const ultimo = meses[meses.length - 1]!;
  const porCategoria = new Map<string, number>();
  for (const m of meses) for (const d of m.despesasPorCategoria) porCategoria.set(d.categoria, (porCategoria.get(d.categoria) ?? 0) + d.valor);
  const contrib = await db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(status = 'QUITADA'), 0) AS pagas,
              COALESCE(SUM(valor_centavos - COALESCE((SELECT SUM(q.valor_centavos) FROM quitacao q
                 WHERE q.unidade_id = x.unidade_id AND q.competencia = x.competencia), 0)), 0) AS emAberto
       FROM contribuicao x WHERE competencia IN (SELECT value FROM json_each(?1))`,
    )
    .bind(JSON.stringify(competencias))
    .first<{ total: number; pagas: number; emAberto: number }>();
  return {
    semestre,
    meses,
    contas: primeiro.contas.map((k) => ({ ...k, final: ultimo.contas.find((x) => x.id === k.id)!.final })),
    receitas: meses.reduce((s, m) => s + m.receitas, 0),
    despesas: meses.reduce((s, m) => s + m.despesas, 0),
    despesasPorCategoria: [...porCategoria].map(([categoria, valor]) => ({ categoria, valor })).sort((a, b) => b.valor - a.valor),
    maioresGastos: meses
      .flatMap((m) => m.listaDespesas)
      .sort((a, b) => b.valor - a.valor)
      .slice(0, 5)
      .map(({ data, descricao, categoria, valor, semComprovante }) => ({ data, descricao, categoria, valor, semComprovante })),
    semComprovante: meses
      .flatMap((m) => m.listaDespesas)
      .filter((d) => d.semComprovante)
      .map((d) => ({ data: d.data, descricao: d.descricao, valor: d.valor, motivo: d.semComprovante! })),
    contribuicoes: contrib ?? { total: 0, pagas: 0, emAberto: 0 },
    reembolsos: meses.reduce((s, m) => s + m.reembolsos.novos.reduce((t, x) => t + x.valor, 0), 0),
    chamadasExtras: meses.reduce((s, m) => s + (m.receitasPorCategoria.find((x) => x.categoria === "Chamada extra (rateio)")?.valor ?? 0), 0),
    obras: await obrasDoRelatorio(db, semestre),
  };
}

/** #55: obras do semestre para o PDF; o realizado conta só despesas (e estornos) até o último dia do semestre. */
async function obrasDoRelatorio(db: D1Database, semestre: string): Promise<RelatorioSemestral["obras"]> {
  const meses = mesesDoSemestre(semestre);
  const fim = ultimoDiaDoMes(meses[5]!);
  const r = await db
    .prepare(
      `SELECT o.titulo, o.situacao, o.data_conclusao AS dataConclusao, o.custo_estimado AS estimado,
              (SELECT COALESCE(-SUM(l.valor_centavos), 0) FROM lancamento l
               WHERE (l.id IN (SELECT d.lancamento_id FROM obra_despesa d WHERE d.obra_id = o.id)
                      OR l.estorno_de_id IN (SELECT d.lancamento_id FROM obra_despesa d WHERE d.obra_id = o.id))
                 AND l.data <= ?1) AS realizado
       FROM obra o ORDER BY o.situacao, o.titulo`,
    )
    .bind(fim)
    .all<RelatorioSemestral["obras"][number]>();
  return obrasDoSemestre(r.results, meses);
}
