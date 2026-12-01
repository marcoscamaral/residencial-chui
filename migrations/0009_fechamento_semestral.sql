-- Sprint 4: fechamento semestral (RN10). Jan–jun = AAAA-1; jul–dez = AAAA-2.
CREATE TABLE fechamento_semestral (
  periodo     TEXT PRIMARY KEY CHECK (periodo GLOB '[0-9][0-9][0-9][0-9]-[12]'),
  gerado_em   TEXT NOT NULL DEFAULT (datetime('now')),
  gerado_por  INTEGER REFERENCES usuario(id),
  pdf_path    TEXT NOT NULL
);
