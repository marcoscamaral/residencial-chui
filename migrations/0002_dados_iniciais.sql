-- Dados de referência (sem dados pessoais).
-- Moradores e pagadores são cadastrados pelo sistema, nunca por migration.

INSERT INTO unidade (id, identificacao) VALUES
  (1,'Casa 1'),(2,'Casa 2'),(3,'Casa 3'),(4,'Casa 4'),(5,'Casa 5'),
  (6,'Casa 6'),(7,'Casa 7'),(8,'Casa 8'),(9,'Casa 9');

INSERT INTO conta (id, nome, tipo) VALUES
  (1,'Corrente','ATIVO'),
  (2,'Aplicação','ATIVO'),
  (3,'Cartão de crédito','PASSIVO'),
  (4,'Reembolsos a pagar','PASSIVO');

-- Contribuição vigente desde a abertura da conta
INSERT INTO valor_contribuicao (vigente_desde, valor_centavos) VALUES ('2025-01', 12000);

INSERT INTO categoria (nome, tipo, exige_comprovante) VALUES
  ('Contribuição mensal','RECEITA',0),
  ('Rendimento da conta','RECEITA',0),
  ('Rendimento da aplicação','RECEITA',0),
  ('Chamada extra (rateio)','RECEITA',0),
  ('Outras receitas','RECEITA',0),
  ('Água (áreas comuns)','DESPESA',1),
  ('Energia (áreas comuns)','DESPESA',1),
  ('Limpeza','DESPESA',1),
  ('Jardinagem','DESPESA',1),
  ('Manutenção e reparos','DESPESA',1),
  ('Portão, interfone e segurança','DESPESA',1),
  ('Material de consumo','DESPESA',1),
  ('Tarifas bancárias e anuidade do cartão','DESPESA',0),
  ('Seguro','DESPESA',1),
  ('Obras e melhorias','DESPESA',1),
  ('Administrativas','DESPESA',1),
  ('Outras despesas','DESPESA',1),
  ('Saldo transferido da conta anterior','MOVIMENTACAO',0),
  ('Aplicação / resgate do fundo de reserva','MOVIMENTACAO',0),
  ('Pagamento da fatura do cartão','MOVIMENTACAO',0),
  ('Reembolso a morador','MOVIMENTACAO',0),
  ('Compensação de reembolso na contribuição','MOVIMENTACAO',0),
  ('Estorno do banco','MOVIMENTACAO',0);
