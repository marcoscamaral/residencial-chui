import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { bancoDeTeste } from "./banco";

type Param = SQLInputValue;

/** Imitação mínima do D1 sobre o SQLite do Node, para testar as funções de src/dados/ (#54). */
class Comando {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    readonly params: Param[] = [],
  ) {}
  bind(...params: unknown[]) {
    return new Comando(this.db, this.sql, params.map((p) => (p === undefined ? null : typeof p === "boolean" ? Number(p) : (p as Param))));
  }
  async all<T>() {
    return { results: this.db.prepare(this.sql).all(...this.params) as T[], success: true, meta: {} };
  }
  async first<T>(coluna?: string) {
    const r = this.db.prepare(this.sql).get(...this.params) as Record<string, unknown> | undefined;
    if (!r) return null;
    return (coluna ? r[coluna] : r) as T;
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.params);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  /** Execução dentro do batch: SELECT devolve linhas; o resto, a contagem de alterações. */
  executar() {
    const s = this.db.prepare(this.sql);
    if (/^\s*(SELECT|WITH)\b/i.test(this.sql)) return { results: s.all(...this.params), success: true, meta: {} };
    const r = s.run(...this.params);
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

export interface D1DeTeste {
  db: D1Database;
  sqlite: DatabaseSync;
}

/** D1 de teste: migrations aplicadas; batch em transação (tudo ou nada), como o D1. */
export function d1DeTeste(sqlite = bancoDeTeste()): D1DeTeste {
  const db = {
    prepare: (sql: string) => new Comando(sqlite, sql),
    async batch(cmds: Comando[]) {
      sqlite.exec("BEGIN");
      try {
        const r = cmds.map((c) => c.executar());
        sqlite.exec("COMMIT");
        return r;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 0, duration: 0 };
    },
  };
  return { db: db as unknown as D1Database, sqlite };
}

/** Insere um lançamento e devolve o id. */
export function lancar(
  sqlite: DatabaseSync,
  l: { conta?: number; data: string; tipo?: string; categoria: string; valor: number; descricao?: string; origem?: string },
): number {
  return Number(
    sqlite
      .prepare(
        `INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem)
         VALUES (?1, ?2, ?3, (SELECT id FROM categoria WHERE nome = ?4), ?5, ?6, ?7)`,
      )
      .run(l.conta ?? 1, l.data, l.tipo ?? "DESPESA", l.categoria, l.valor, l.descricao ?? l.categoria, l.origem ?? "MANUAL").lastInsertRowid,
  );
}

/** Usuário síndico de teste (morador da casa, com o papel de síndico, #53). */
export function sindico(sqlite: DatabaseSync, unidade = 2, email = "sindico@teste.invalid", nome = "Síndico"): number {
  return Number(
    sqlite
      .prepare("INSERT INTO usuario (email, nome, perfil, unidade_id, sindico) VALUES (?1, ?2, 'MORADOR', ?3, 1)")
      .run(email, nome, unidade).lastInsertRowid,
  );
}

/** Morador comum de teste. */
export function morador(sqlite: DatabaseSync, unidade: number, email: string, nome = "Morador"): number {
  return Number(
    sqlite.prepare("INSERT INTO usuario (email, nome, perfil, unidade_id) VALUES (?1, ?2, 'MORADOR', ?3)").run(email, nome, unidade).lastInsertRowid,
  );
}
