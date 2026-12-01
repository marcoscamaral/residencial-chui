import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Banco SQLite em memória com todas as migrations aplicadas (o D1 é SQLite).
 * Serve para testar SQL e travas (triggers) sem subir o Worker.
 */
export function bancoDeTeste(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  const pasta = join(__dirname, "..", "..", "migrations");
  for (const f of readdirSync(pasta).filter((x) => x.endsWith(".sql")).sort()) {
    db.exec(readFileSync(join(pasta, f), "utf8"));
  }
  return db;
}
