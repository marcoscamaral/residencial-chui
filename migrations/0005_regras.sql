-- Sprint 2: regras de classificação aprendidas.
-- padrao_memo guarda o nome do favorecido normalizado; doc_mascarado, o documento (quando houver).
ALTER TABLE regra_classificacao ADD COLUMN descricao_publica TEXT;
CREATE INDEX regra_nome ON regra_classificacao(padrao_memo);
CREATE INDEX regra_doc ON regra_classificacao(doc_mascarado);
