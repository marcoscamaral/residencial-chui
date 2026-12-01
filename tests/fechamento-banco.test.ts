import { describe, expect, it } from "vitest";
import { SQL_RENDIMENTO_APLICACAO } from "../src/dados/fechamento";
import { bancoDeTeste } from "./apoio/banco";

/** O D1 usa ?1, ?2…; o SQLite do Node aceita os mesmos parâmetros numerados. */
const rendimentos = (db: ReturnType<typeof bancoDeTeste>) =>
  db.prepare("SELECT id, valor_centavos AS valor FROM lancamento WHERE conta_id = 2 AND origem = 'SISTEMA'").all() as { id: number; valor: number }[];

describe("fechamento: rendimento do fundo de reserva", () => {
  it("clique duplo em Fechar grava o rendimento uma vez só", () => {
    const db = bancoDeTeste();
    const inserir = db.prepare(SQL_RENDIMENTO_APLICACAO);
    expect(inserir.run("2026-06-30", 1234, null).changes).toBe(1);
    expect(inserir.run("2026-06-30", 1234, null).changes).toBe(0);
    expect(rendimentos(db)).toHaveLength(1);
  });

  it("outro mês recebe o próprio rendimento", () => {
    const db = bancoDeTeste();
    const inserir = db.prepare(SQL_RENDIMENTO_APLICACAO);
    inserir.run("2026-06-30", 1234, null);
    expect(inserir.run("2026-07-31", 1500, null).changes).toBe(1);
    expect(rendimentos(db).map((r) => r.valor)).toEqual([1234, 1500]);
  });

  it("rendimento estornado pode ser lançado de novo", () => {
    const db = bancoDeTeste();
    const inserir = db.prepare(SQL_RENDIMENTO_APLICACAO);
    inserir.run("2026-06-30", 1234, null);
    const [r] = rendimentos(db);
    db.prepare(
      `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, estorno_de_id)
       SELECT conta_id, data, tipo, categoria_id, -valor_centavos, 'Estorno', 'MANUAL', id FROM lancamento WHERE id = ?1`,
    ).run(r!.id);
    expect(inserir.run("2026-06-30", 1300, null).changes).toBe(1);
  });
});
