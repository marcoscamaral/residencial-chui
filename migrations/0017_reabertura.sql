-- #67: reabrir mês e semestre para correção.
-- Mês fechado só reabre pelo fluxo: registro em `reabertura` (motivo obrigatório) da versão fechada,
-- e só se o semestre dele não estiver gerado. Nada é apagado: o PDF anterior fica guardado (R2)
-- e o histórico de reaberturas é somente inserção.

-- Versão do fechamento do mês: 1 no primeiro fechamento, +1 a cada refechamento.
ALTER TABLE competencia ADD COLUMN versao INTEGER NOT NULL DEFAULT 1;

CREATE TABLE reabertura (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  competencia           TEXT NOT NULL REFERENCES competencia(ano_mes),
  versao                INTEGER NOT NULL,               -- versão do fechamento que foi reaberta
  motivo                TEXT NOT NULL CHECK (length(trim(motivo)) BETWEEN 5 AND 300),
  pedida_em             TEXT NOT NULL,                  -- mês que o síndico pediu para reabrir (cascata: os seguintes reabrem juntos)
  reaberta_em           TEXT NOT NULL DEFAULT (datetime('now')),
  reaberta_por          INTEGER REFERENCES usuario(id),
  pdf_anterior          TEXT,                           -- PDF da versão reaberta (continua no R2)
  fechada_em_anterior   TEXT,
  estava_publicada      INTEGER NOT NULL CHECK (estava_publicada IN (0,1)),
  publicada_em_anterior TEXT,
  UNIQUE (competencia, versao)                          -- clique duplo: a segunda reabertura da mesma versão falha
);

CREATE TRIGGER reabertura_sem_update BEFORE UPDATE ON reabertura
BEGIN SELECT RAISE(ABORT, 'Histórico de reabertura é somente inserção'); END;
CREATE TRIGGER reabertura_sem_delete BEFORE DELETE ON reabertura
BEGIN SELECT RAISE(ABORT, 'Histórico de reabertura é somente inserção'); END;

-- Substitui a trava da 0001: mês fechado só volta a ABERTA com reabertura registrada da versão atual
-- e com o semestre não gerado. Fechado → fechado (clique duplo em Fechar) continua recusado.
DROP TRIGGER IF EXISTS competencia_nao_reabre;
CREATE TRIGGER competencia_nao_reabre BEFORE UPDATE OF status ON competencia
WHEN OLD.status = 'FECHADA' AND NOT (
  NEW.status = 'ABERTA'
  AND EXISTS (SELECT 1 FROM reabertura r WHERE r.competencia = OLD.ano_mes AND r.versao = OLD.versao)
  AND NOT EXISTS (
    SELECT 1 FROM fechamento_semestral s
    WHERE s.periodo = substr(OLD.ano_mes, 1, 4) || '-' || CASE WHEN substr(OLD.ano_mes, 6, 2) <= '06' THEN '1' ELSE '2' END
  )
)
BEGIN SELECT RAISE(ABORT, 'Competência fechada só reabre pelo fluxo de reabertura (com motivo e semestre não gerado)'); END;

-- A versão só anda para frente, e só no refechamento.
CREATE TRIGGER competencia_versao BEFORE UPDATE OF versao ON competencia
WHEN NEW.versao <> OLD.versao AND NOT (OLD.status = 'ABERTA' AND NEW.status = 'FECHADA' AND NEW.versao = OLD.versao + 1)
BEGIN SELECT RAISE(ABORT, 'Versão do fechamento só avança ao refechar o mês'); END;

CREATE TABLE reabertura_semestre (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  periodo           TEXT NOT NULL,
  motivo            TEXT NOT NULL CHECK (length(trim(motivo)) BETWEEN 5 AND 300),
  reaberta_em       TEXT NOT NULL DEFAULT (datetime('now')),
  reaberta_por      INTEGER REFERENCES usuario(id),
  pdf_anterior      TEXT NOT NULL UNIQUE,               -- clique duplo: o mesmo PDF não é reaberto duas vezes
  gerado_em_anterior TEXT NOT NULL,
  estava_publicado  INTEGER NOT NULL CHECK (estava_publicado IN (0,1))
);

CREATE TRIGGER reabertura_semestre_sem_update BEFORE UPDATE ON reabertura_semestre
BEGIN SELECT RAISE(ABORT, 'Histórico de reabertura é somente inserção'); END;
CREATE TRIGGER reabertura_semestre_sem_delete BEFORE DELETE ON reabertura_semestre
BEGIN SELECT RAISE(ABORT, 'Histórico de reabertura é somente inserção'); END;

-- O semestre gerado não muda; só sai (para ser gerado de novo) com a reabertura registrada.
CREATE TRIGGER fechamento_semestral_sem_update BEFORE UPDATE ON fechamento_semestral
BEGIN SELECT RAISE(ABORT, 'Semestre gerado não muda: reabra o semestre'); END;
CREATE TRIGGER fechamento_semestral_sem_delete BEFORE DELETE ON fechamento_semestral
WHEN NOT EXISTS (SELECT 1 FROM reabertura_semestre r WHERE r.periodo = OLD.periodo AND r.pdf_anterior = OLD.pdf_path)
BEGIN SELECT RAISE(ABORT, 'Semestre gerado só sai pelo fluxo de reabertura'); END;
