-- Ajuste #33: todo movimento do extrato vira lançamento na importação.
-- O que ainda não foi classificado entra como "A classificar" (provisório, na conta corrente).
INSERT INTO categoria (nome, tipo, exige_comprovante) VALUES ('A classificar', 'MOVIMENTACAO', 0);

-- Versão da linha: protege a classificação contra clique duplo e edição simultânea.
ALTER TABLE linha_extrato ADD COLUMN versao TEXT;
UPDATE linha_extrato SET versao = lower(hex(randomblob(8)));

-- "Ignorar" deixa de existir: linhas ignoradas voltam para a fila.
UPDATE linha_extrato SET status = 'A_CLASSIFICAR', motivo_ignorada = NULL WHERE status = 'IGNORADA';

-- Linhas pendentes sem lançamento ativo ganham o lançamento provisório.
INSERT INTO lancamento (conta_id, data, tipo, categoria_id, valor_centavos, descricao_publica, origem, linha_extrato_id)
SELECT 1, e.data, 'MOVIMENTACAO', (SELECT id FROM categoria WHERE nome = 'A classificar'), e.valor, 'A classificar', 'OFX', e.id
FROM linha_extrato e
WHERE e.status = 'A_CLASSIFICAR'
  AND NOT EXISTS (
    SELECT 1 FROM lancamento l
    WHERE l.linha_extrato_id = e.id AND l.estorno_de_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM lancamento x WHERE x.estorno_de_id = l.id)
  );
