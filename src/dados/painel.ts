import type { Centavos } from "../domain/dinheiro";
import type { Competencia } from "../domain/calendario";

export interface UltimoLancamento {
  data: string;
  descricao: string;
  categoria: string;
  valor: Centavos;
}

export interface ResumoPainel {
  saldoCorrente: Centavos;
  atualizadoEm: string | null;
  receitasMes: Centavos;
  despesasMes: Centavos;
  contribuicoes: { total: number; quitadas: number; emAberto: Centavos };
  ultimos: UltimoLancamento[];
}

const CONTA_CORRENTE = 1;

/** Números do painel do síndico. Estornos entram com sinal invertido e se anulam na soma. */
export async function resumoPainel(db: D1Database, competencia: Competencia): Promise<ResumoPainel> {
  const [saldo, mes, contrib, ultimos] = await db.batch([
    db
      .prepare("SELECT COALESCE(SUM(valor_centavos),0) AS saldo, MAX(data) AS ultima FROM lancamento WHERE conta_id = ?1")
      .bind(CONTA_CORRENTE),
    db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN tipo = 'RECEITA' THEN valor_centavos END),0) AS receitas,
           COALESCE(-SUM(CASE WHEN tipo = 'DESPESA' THEN valor_centavos END),0) AS despesas
         FROM lancamento WHERE substr(data,1,7) = ?1`,
      )
      .bind(competencia),
    db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(status = 'QUITADA'),0) AS quitadas,
                COALESCE(SUM(CASE WHEN status = 'EM_ABERTO' THEN valor_centavos END),0) AS em_aberto
         FROM contribuicao WHERE competencia = ?1`,
      )
      .bind(competencia),
    db.prepare(
      `SELECT l.data, l.descricao_publica AS descricao, c.nome AS categoria, l.valor_centavos AS valor
       FROM lancamento l JOIN categoria c ON c.id = l.categoria_id
       ORDER BY l.data DESC, l.id DESC LIMIT 5`,
    ),
  ]);

  const s = saldo!.results[0] as { saldo: number; ultima: string | null };
  const m = mes!.results[0] as { receitas: number; despesas: number };
  const k = contrib!.results[0] as { total: number; quitadas: number; em_aberto: number };
  return {
    saldoCorrente: s.saldo,
    atualizadoEm: s.ultima,
    receitasMes: m.receitas,
    despesasMes: m.despesas,
    contribuicoes: { total: k.total, quitadas: k.quitadas, emAberto: k.em_aberto },
    ultimos: ultimos!.results as unknown as UltimoLancamento[],
  };
}
