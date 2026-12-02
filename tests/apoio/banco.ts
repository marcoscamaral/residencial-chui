import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const PASTA = join(__dirname, "..", "..", "migrations");
const MIGRATIONS = readdirSync(PASTA)
  .filter((x) => x.endsWith(".sql"))
  .sort();

/**
 * Banco SQLite em memória com as migrations aplicadas (o D1 é SQLite).
 * Serve para testar SQL e travas (triggers) sem subir o Worker.
 * Com `ate` (ex.: "0014"), para antes da migration seguinte: use `aplicarMigrations` para seguir.
 */
export function bancoDeTeste(opcoes: { ate?: string } = {}): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  aplicarMigrations(db, { ate: opcoes.ate });
  return db;
}

/** Aplica as migrations com número entre `depois` (exclusive) e `ate` (inclusive). */
export function aplicarMigrations(db: DatabaseSync, faixa: { depois?: string; ate?: string } = {}): void {
  for (const f of MIGRATIONS) {
    const n = f.slice(0, 4);
    if (faixa.depois && n <= faixa.depois) continue;
    if (faixa.ate && n > faixa.ate) continue;
    db.exec(readFileSync(join(PASTA, f), "utf8"));
  }
}
