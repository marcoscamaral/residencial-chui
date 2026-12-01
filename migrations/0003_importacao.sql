-- Sprint 2: importação do extrato OFX.
-- Conta do banco (ACCTID) e hash do arquivo, para recusar extrato de outra conta
-- e reconhecer o mesmo arquivo enviado de novo.
ALTER TABLE importacao ADD COLUMN acctid TEXT;
ALTER TABLE importacao ADD COLUMN arquivo_sha256 TEXT;
CREATE INDEX importacao_periodo ON importacao(periodo_fim);
