-- Sprint 4: publicação da prestação de contas aos moradores (RN14).
-- Mês fechado só aparece ao morador depois de publicado pelo síndico.
ALTER TABLE competencia ADD COLUMN publicada_em TEXT;
ALTER TABLE competencia ADD COLUMN publicada_por INTEGER REFERENCES usuario(id);
