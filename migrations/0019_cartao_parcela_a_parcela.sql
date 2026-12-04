-- #74: o parcelamento é feito na adquirente; o síndico lança parcela a parcela, como aparece na fatura.
-- A 0018 continua valendo (nunca editar). Daqui em diante cada compra_cartao é um lançamento só:
-- parcelas = 1, primeiro_vencimento = data da compra, e uma parcela_cartao (nº 1) ligando ao lançamento.
-- Compras parceladas antigas (só existem em staging, de teste) continuam como estão.

CREATE TRIGGER compra_cartao_um_lancamento BEFORE INSERT ON compra_cartao
WHEN NEW.parcelas <> 1 OR NEW.primeiro_vencimento <> NEW.data_compra
BEGIN SELECT RAISE(ABORT, 'Compra no cartão é lançada parcela a parcela: um lançamento por compra'); END;

CREATE TRIGGER parcela_cartao_numero_um BEFORE INSERT ON parcela_cartao
WHEN NEW.numero <> 1
BEGIN SELECT RAISE(ABORT, 'Compra no cartão é lançada parcela a parcela: um lançamento por compra'); END;
