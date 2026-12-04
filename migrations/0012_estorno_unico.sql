-- Ajuste #52: um lançamento tem no máximo um estorno.
-- Protege a reclassificação (e todo estorno) contra clique duplo: o segundo pedido falha
-- e o batch inteiro é desfeito, sem duplicar lançamento, comprovante ou auditoria.
CREATE TRIGGER lancamento_estorno_unico BEFORE INSERT ON lancamento
WHEN NEW.estorno_de_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = NEW.estorno_de_id)
BEGIN SELECT RAISE(ABORT, 'Lançamento já estornado'); END;
