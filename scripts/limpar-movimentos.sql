-- Limpa os movimentos do STAGING para refazer a carga (pedido do síndico em 01/12/2026).
-- Roda só pelo workflow "Limpar movimentos (staging)". Nunca em produção.
-- Mantém: unidade, usuario, categoria, conta, valor_contribuicao e auditoria.

-- Lançamento é imutável por trigger: a trava sai só durante a limpeza e volta no fim.
DROP TRIGGER IF EXISTS lancamento_sem_delete;

DELETE FROM reembolso_pagamento;
DELETE FROM quitacao;
DELETE FROM baixa;
DELETE FROM comprovante;
DELETE FROM reembolso;
DELETE FROM lancamento WHERE estorno_de_id IS NOT NULL;
DELETE FROM lancamento;
DELETE FROM linha_extrato;
DELETE FROM importacao;
DELETE FROM contribuicao;
DELETE FROM saldo_fechamento;
DELETE FROM competencia;
DELETE FROM regra_classificacao;
DELETE FROM pagador;

CREATE TRIGGER lancamento_sem_delete BEFORE DELETE ON lancamento
BEGIN SELECT RAISE(ABORT, 'Lançamento não pode ser apagado: use estorno'); END;

INSERT INTO auditoria (usuario_id, acao, entidade, depois)
VALUES (NULL, 'LIMPAR_MOVIMENTOS', 'sistema',
        '{"motivo":"Refazer a carga de jan/2025 em diante para validar o sistema","ambiente":"staging"}');
