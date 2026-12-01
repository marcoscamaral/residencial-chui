-- Sprint 2: classificação do extrato.

-- Casa do crédito de contribuição (só o síndico vê). A baixa por mês (quitacao) vem na Sprint 3.
ALTER TABLE lancamento ADD COLUMN unidade_id INTEGER REFERENCES unidade(id);
CREATE INDEX lancamento_unidade ON lancamento(unidade_id) WHERE unidade_id IS NOT NULL;
CREATE INDEX lancamento_linha ON lancamento(linha_extrato_id) WHERE linha_extrato_id IS NOT NULL;

-- Comprovante fica fora do lançamento (que é imutável) para poder ser anexado depois.
CREATE TABLE comprovante (
  lancamento_id INTEGER PRIMARY KEY REFERENCES lancamento(id),
  arquivo_path  TEXT NOT NULL,
  content_type  TEXT NOT NULL,
  nome_original TEXT,
  enviado_em    TEXT NOT NULL DEFAULT (datetime('now')),
  enviado_por   INTEGER REFERENCES usuario(id)
);
