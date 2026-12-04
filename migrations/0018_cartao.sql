-- #69: compras no cartão de crédito do condomínio (lançamento paralelo da fatura).
-- O extrato da conta corrente só traz o pagamento da fatura (movimentação para a conta Cartão).
-- As compras entram como despesas na conta Cartão (3), uma por parcela, no mês da fatura em que vencem:
-- no mês, pagamento da fatura − despesas do cartão = 0 quando tudo foi lançado.

CREATE TABLE compra_cartao (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  chave               TEXT NOT NULL UNIQUE,                 -- gerada no formulário: clique duplo não cria a compra duas vezes
  data_compra         TEXT NOT NULL,
  descricao           TEXT NOT NULL CHECK (length(trim(descricao)) BETWEEN 2 AND 60),
  categoria_id        INTEGER NOT NULL REFERENCES categoria(id),
  valor_total         INTEGER NOT NULL CHECK (valor_total > 0),
  parcelas            INTEGER NOT NULL CHECK (parcelas BETWEEN 1 AND 24),
  primeiro_vencimento TEXT NOT NULL,
  obra_id             INTEGER REFERENCES obra(id),
  criada_em           TEXT NOT NULL DEFAULT (datetime('now')),
  criada_por          INTEGER REFERENCES usuario(id),
  cancelada_em        TEXT,
  cancelada_por       INTEGER REFERENCES usuario(id),
  motivo_cancelamento TEXT
);

-- Cada parcela é um lançamento (despesa na conta Cartão). Somente inserção.
CREATE TABLE parcela_cartao (
  compra_id     INTEGER NOT NULL REFERENCES compra_cartao(id),
  numero        INTEGER NOT NULL CHECK (numero >= 1),
  lancamento_id INTEGER NOT NULL UNIQUE REFERENCES lancamento(id),
  PRIMARY KEY (compra_id, numero)
);

CREATE TRIGGER parcela_cartao_sem_update BEFORE UPDATE ON parcela_cartao
BEGIN SELECT RAISE(ABORT, 'Parcela do cartão não muda: use estorno'); END;
CREATE TRIGGER parcela_cartao_sem_delete BEFORE DELETE ON parcela_cartao
BEGIN SELECT RAISE(ABORT, 'Parcela do cartão não pode ser apagada: use estorno'); END;

-- A compra não muda; a única alteração permitida é o cancelamento (uma vez, com motivo).
CREATE TRIGGER compra_cartao_sem_update BEFORE UPDATE ON compra_cartao
WHEN OLD.cancelada_em IS NOT NULL
  OR NEW.cancelada_em IS NULL
  OR length(trim(COALESCE(NEW.motivo_cancelamento, ''))) < 3
  OR NEW.chave <> OLD.chave OR NEW.data_compra <> OLD.data_compra OR NEW.descricao <> OLD.descricao
  OR NEW.categoria_id <> OLD.categoria_id OR NEW.valor_total <> OLD.valor_total OR NEW.parcelas <> OLD.parcelas
  OR NEW.primeiro_vencimento <> OLD.primeiro_vencimento OR NEW.obra_id IS NOT OLD.obra_id
BEGIN SELECT RAISE(ABORT, 'Compra do cartão não muda: só pode ser cancelada (uma vez, com motivo)'); END;
CREATE TRIGGER compra_cartao_sem_delete BEFORE DELETE ON compra_cartao
BEGIN SELECT RAISE(ABORT, 'Compra do cartão não pode ser apagada: cancele'); END;

CREATE INDEX compra_cartao_obra ON compra_cartao(obra_id);
