-- Card #57: posição (saldo) da aplicação do fundo de reserva numa data, para o card "Fundo de reserva".
-- Informativa: não gera lançamento (o rendimento continua sendo lançado só no fechamento).
-- EXTRATO = lida de arquivo do banco; AVULSA = informada pelo síndico. O saldo do fechamento vem de saldo_fechamento.
CREATE TABLE posicao_aplicacao (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  data           TEXT NOT NULL CHECK (data GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos >= 0),
  origem         TEXT NOT NULL CHECK (origem IN ('EXTRATO','AVULSA')),
  importacao_id  INTEGER REFERENCES importacao(id),
  criada_em      TEXT NOT NULL DEFAULT (datetime('now')),
  criada_por     INTEGER REFERENCES usuario(id),
  UNIQUE (data, origem)
);
CREATE INDEX posicao_aplicacao_data ON posicao_aplicacao(data);
