-- Sprint 3: baixa de contribuições (RN03).
-- Uma baixa agrupa as quitações feitas juntas, para poder ser desfeita inteira.
CREATE TABLE baixa (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  unidade_id  INTEGER NOT NULL REFERENCES unidade(id),
  origem      TEXT NOT NULL CHECK (origem IN ('MANUAL','AUTOMATICA')),
  criada_em   TEXT NOT NULL DEFAULT (datetime('now')),
  criada_por  INTEGER REFERENCES usuario(id)
);

ALTER TABLE quitacao ADD COLUMN baixa_id INTEGER REFERENCES baixa(id);
CREATE INDEX quitacao_baixa ON quitacao(baixa_id);
CREATE INDEX quitacao_lancamento ON quitacao(lancamento_id) WHERE lancamento_id IS NOT NULL;
CREATE INDEX quitacao_mes ON quitacao(unidade_id, competencia);
