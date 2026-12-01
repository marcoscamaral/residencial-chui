import { describe, expect, it } from "vitest";
import { bancoDeTeste } from "./apoio/banco";

/** Trava de imutabilidade (migration 0011): só o provisório "A classificar" muda, uma vez, e nunca em mês fechado. */
function cenario() {
  const db = bancoDeTeste();
  const cat = (nome: string) => (db.prepare("SELECT id FROM categoria WHERE nome = ?1").get(nome) as { id: number }).id;
  const provisorio = (data = "2026-06-10", valor = -17500) =>
    Number(
      db
        .prepare(
          `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem)
           VALUES (1, ?1, 'MOVIMENTACAO', ?2, ?3, 'A classificar', 'OFX')`,
        )
        .run(data, cat("A classificar"), valor).lastInsertRowid,
    );
  const classificar = (id: number) =>
    db.prepare("UPDATE lancamento SET tipo = 'DESPESA', categoria_id = ?2, descricao_publica = 'Limpeza' WHERE id = ?1").run(id, cat("Limpeza"));
  return { db, cat, provisorio, classificar };
}

describe("trava do lançamento provisório", () => {
  it("primeira classificação altera o provisório", () => {
    const { db, provisorio, classificar } = cenario();
    const id = provisorio();
    classificar(id);
    expect(db.prepare("SELECT tipo, descricao_publica AS d FROM lancamento WHERE id = ?1").get(id)).toMatchObject({ tipo: "DESPESA", d: "Limpeza" });
  });

  it("depois de classificado, o lançamento volta a ser imutável", () => {
    const { db, provisorio, classificar } = cenario();
    const id = provisorio();
    classificar(id);
    expect(() => db.prepare("UPDATE lancamento SET descricao_publica = 'Outra' WHERE id = ?1").run(id)).toThrow(/imutável/);
  });

  it("nem o provisório pode mudar conta, valor ou data", () => {
    const { db, provisorio } = cenario();
    const id = provisorio();
    expect(() => db.prepare("UPDATE lancamento SET valor_centavos = -1 WHERE id = ?1").run(id)).toThrow(/imutável/);
    expect(() => db.prepare("UPDATE lancamento SET conta_id = 2 WHERE id = ?1").run(id)).toThrow(/imutável/);
    expect(() => db.prepare("UPDATE lancamento SET data = '2026-06-11' WHERE id = ?1").run(id)).toThrow(/imutável/);
  });

  it("em mês fechado, nem o provisório muda", () => {
    const { db, provisorio, classificar } = cenario();
    const id = provisorio();
    db.prepare("INSERT INTO competencia (ano_mes, status) VALUES ('2026-06', 'FECHADA')").run();
    expect(() => classificar(id)).toThrow(/imutável/);
  });

  it("lançamento que não é provisório continua imutável", () => {
    const { db, cat } = cenario();
    const id = Number(
      db
        .prepare(
          `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem)
           VALUES (1, '2026-06-10', 'DESPESA', ?1, -17500, 'Limpeza', 'MANUAL')`,
        )
        .run(cat("Limpeza")).lastInsertRowid,
    );
    expect(() => db.prepare("UPDATE lancamento SET descricao_publica = 'Outra' WHERE id = ?1").run(id)).toThrow(/imutável/);
  });
});
