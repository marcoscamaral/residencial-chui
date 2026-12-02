-- Card #54: despesa de até R$ 100,00 pode ser liquidada sem comprovante, com justificativa do síndico.
-- Fica fora do lançamento (imutável), como o comprovante. Acompanha o lançamento novo na reclassificação.
CREATE TABLE justificativa_sem_comprovante (
  lancamento_id INTEGER PRIMARY KEY REFERENCES lancamento(id),
  texto         TEXT NOT NULL CHECK (length(trim(texto)) BETWEEN 5 AND 200),
  criada_em     TEXT NOT NULL DEFAULT (datetime('now')),
  criada_por    INTEGER REFERENCES usuario(id)
);
