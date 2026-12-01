-- Sprint 3: reembolsos a moradores (RN06).
-- Pagamento por Pix do condomínio: liga o lançamento da corrente ao reembolso abatido.
CREATE TABLE reembolso_pagamento (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  reembolso_id   INTEGER NOT NULL REFERENCES reembolso(id),
  lancamento_id  INTEGER NOT NULL REFERENCES lancamento(id),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0)
);
CREATE INDEX reembolso_pagamento_reembolso ON reembolso_pagamento(reembolso_id);
CREATE INDEX reembolso_pagamento_lancamento ON reembolso_pagamento(lancamento_id);

-- Abatimento na contribuição: a parte compensada vira receita na conta "Reembolsos a pagar" (sem caixa).
ALTER TABLE baixa ADD COLUMN lancamento_compensacao_id INTEGER REFERENCES lancamento(id);

ALTER TABLE reembolso ADD COLUMN criado_em TEXT;
CREATE INDEX reembolso_unidade ON reembolso(unidade_id, status);
CREATE UNIQUE INDEX reembolso_despesa ON reembolso(lancamento_despesa_id);
