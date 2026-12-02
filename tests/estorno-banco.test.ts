import { describe, expect, it } from "vitest";
import { eJaEstornado } from "../src/dados/lancamentos";
import { bancoDeTeste } from "./apoio/banco";

/** Trava lancamento_estorno_unico (migration 0012): um lançamento tem no máximo um estorno (#52). */
function cenario() {
  const db = bancoDeTeste();
  const limpeza = (db.prepare("SELECT id FROM categoria WHERE nome = 'Limpeza'").get() as { id: number }).id;
  const id = Number(
    db
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem)
         VALUES (1, '2026-06-10', 'DESPESA', ?1, -17500, 'Limpeza', 'MANUAL')`,
      )
      .run(limpeza).lastInsertRowid,
  );
  db.prepare("INSERT INTO comprovante (lancamento_id, arquivo_path, content_type, nome_original) VALUES (?1, 'c/1.pdf', 'application/pdf', '1.pdf')").run(id);
  /** O batch da reclassificação, numa transação como o D1 faz. */
  const reclassificar = () => {
    db.exec("BEGIN");
    try {
      db.prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, estorno_de_id)
         SELECT conta_id, data, tipo, categoria_id, -valor_centavos, 'Estorno', 'MANUAL', id FROM lancamento WHERE id = ?1`,
      ).run(id);
      db.prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem)
         SELECT conta_id, data, tipo, categoria_id, valor_centavos, 'Jardinagem', 'MANUAL' FROM lancamento WHERE id = ?1`,
      ).run(id);
      db.prepare(
        `INSERT INTO comprovante (lancamento_id, arquivo_path, content_type, nome_original)
         SELECT (SELECT MAX(id) FROM lancamento), arquivo_path, content_type, nome_original FROM comprovante WHERE lancamento_id = ?1`,
      ).run(id);
      db.prepare("INSERT INTO auditoria (acao, entidade) VALUES ('RECLASSIFICAR', 'lancamento')").run();
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  const contar = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  return { db, id, reclassificar, contar };
}

describe("estorno único (clique duplo)", () => {
  it("o segundo pedido é recusado e nada é gravado em dobro", () => {
    const { reclassificar, contar } = cenario();
    reclassificar();
    let erro: unknown;
    try {
      reclassificar();
    } catch (e) {
      erro = e;
    }
    expect(eJaEstornado(erro)).toBe(true);
    expect(contar("SELECT COUNT(*) AS n FROM lancamento")).toBe(3); // original, estorno, novo
    expect(contar("SELECT COUNT(*) AS n FROM comprovante")).toBe(2); // original e cópia no novo
    expect(contar("SELECT COUNT(*) AS n FROM auditoria WHERE acao = 'RECLASSIFICAR'")).toBe(1);
  });

  it("o lançamento novo pode ser reclassificado de novo (estorno de outro id)", () => {
    const { db, reclassificar, contar } = cenario();
    reclassificar();
    const novo = (db.prepare("SELECT MAX(id) AS id FROM lancamento").get() as { id: number }).id;
    db.prepare(
      `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, estorno_de_id)
       SELECT conta_id, data, tipo, categoria_id, -valor_centavos, 'Estorno', 'MANUAL', id FROM lancamento WHERE id = ?1`,
    ).run(novo);
    expect(contar("SELECT COUNT(*) AS n FROM lancamento WHERE estorno_de_id IS NOT NULL")).toBe(2);
  });

  it("estorno direto em dobro é recusado pela trava", () => {
    const { db, id } = cenario();
    const estornar = () =>
      db
        .prepare(
          `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, estorno_de_id)
           VALUES (1, '2026-06-10', 'DESPESA', 1, 17500, 'Estorno', 'MANUAL', ?1)`,
        )
        .run(id);
    estornar();
    expect(estornar).toThrow(/já estornado/);
  });
});
