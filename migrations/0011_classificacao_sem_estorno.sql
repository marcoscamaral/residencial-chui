-- Ajuste: a primeira classificação transforma o lançamento provisório ("A classificar") no definitivo,
-- sem estorno. Só o provisório pode mudar, uma vez, e nunca conta, valor, data, origem ou linha do extrato.
-- Lançamento já classificado continua imutável (correção por estorno), e nada muda em mês fechado.
DROP TRIGGER IF EXISTS lancamento_sem_update;

CREATE TRIGGER lancamento_sem_update BEFORE UPDATE ON lancamento
WHEN NOT (
  OLD.categoria_id = (SELECT id FROM categoria WHERE nome = 'A classificar')
  AND OLD.estorno_de_id IS NULL AND NEW.estorno_de_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = OLD.id)
  AND NEW.conta_id = OLD.conta_id
  AND NEW.valor_centavos = OLD.valor_centavos
  AND NEW.data = OLD.data
  AND NEW.origem = OLD.origem
  AND NEW.linha_extrato_id IS OLD.linha_extrato_id
  AND NOT EXISTS (SELECT 1 FROM competencia WHERE ano_mes = substr(OLD.data, 1, 7) AND status = 'FECHADA')
)
BEGIN SELECT RAISE(ABORT, 'Lançamento é imutável: use estorno'); END;
