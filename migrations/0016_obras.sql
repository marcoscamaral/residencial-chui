-- Card #55: backlog de obras e melhorias, visível a todos os moradores.
CREATE TABLE obra (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  titulo          TEXT NOT NULL CHECK (length(trim(titulo)) BETWEEN 3 AND 80),
  descricao       TEXT NOT NULL DEFAULT '' CHECK (length(descricao) <= 1000),
  local           TEXT NOT NULL DEFAULT 'Área comum' CHECK (length(local) <= 80),
  prioridade      TEXT NOT NULL CHECK (prioridade IN ('ALTA','MEDIA','BAIXA')),
  situacao        TEXT NOT NULL DEFAULT 'PROPOSTA' CHECK (situacao IN ('PROPOSTA','APROVADA','EM_ANDAMENTO','CONCLUIDA','CANCELADA')),
  custo_estimado  INTEGER CHECK (custo_estimado IS NULL OR custo_estimado >= 0),
  data_prevista   TEXT,
  data_conclusao  TEXT,
  criada_em       TEXT NOT NULL DEFAULT (datetime('now')),
  criada_por      INTEGER REFERENCES usuario(id)
);

-- Histórico de mudanças de situação (somente inserção).
CREATE TABLE obra_historico (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  obra_id     INTEGER NOT NULL REFERENCES obra(id),
  de          TEXT,
  para        TEXT NOT NULL,
  observacao  TEXT,
  quando      TEXT NOT NULL DEFAULT (datetime('now')),
  usuario_id  INTEGER REFERENCES usuario(id)
);
CREATE INDEX obra_historico_obra ON obra_historico(obra_id, id);
CREATE TRIGGER obra_historico_sem_update BEFORE UPDATE ON obra_historico
BEGIN SELECT RAISE(ABORT, 'Histórico da obra é somente inserção'); END;
CREATE TRIGGER obra_historico_sem_delete BEFORE DELETE ON obra_historico
BEGIN SELECT RAISE(ABORT, 'Histórico da obra é somente inserção'); END;

-- Fotos e orçamentos (arquivos no R2).
CREATE TABLE obra_anexo (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  obra_id       INTEGER NOT NULL REFERENCES obra(id),
  arquivo_path  TEXT NOT NULL,
  content_type  TEXT NOT NULL,
  nome_original TEXT,
  enviado_em    TEXT NOT NULL DEFAULT (datetime('now')),
  enviado_por   INTEGER REFERENCES usuario(id)
);
CREATE INDEX obra_anexo_obra ON obra_anexo(obra_id);

-- Despesas já lançadas ligadas à obra (o lançamento não muda). Uma despesa só pode estar em uma obra.
CREATE TABLE obra_despesa (
  lancamento_id  INTEGER PRIMARY KEY REFERENCES lancamento(id),
  obra_id        INTEGER NOT NULL REFERENCES obra(id),
  vinculada_em   TEXT NOT NULL DEFAULT (datetime('now')),
  vinculada_por  INTEGER REFERENCES usuario(id)
);
CREATE INDEX obra_despesa_obra ON obra_despesa(obra_id);
