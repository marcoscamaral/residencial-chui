-- Residencial Chuí — estrutura inicial
-- Regras: dinheiro em centavos (INTEGER); lançamentos e auditoria são imutáveis.

PRAGMA foreign_keys = ON;

CREATE TABLE unidade (
  id            INTEGER PRIMARY KEY,          -- 1..9
  identificacao TEXT NOT NULL UNIQUE          -- "Casa 1"
);

CREATE TABLE usuario (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  nome       TEXT NOT NULL,
  perfil     TEXT NOT NULL CHECK (perfil IN ('SINDICO','MORADOR')),
  unidade_id INTEGER REFERENCES unidade(id),
  ativo      INTEGER NOT NULL DEFAULT 1 CHECK (ativo IN (0,1)),
  criado_em  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Quem aparece no Pix recebido e de qual casa é (usado na sugestão automática)
CREATE TABLE pagador (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  unidade_id       INTEGER NOT NULL REFERENCES unidade(id),
  nome_no_extrato  TEXT NOT NULL,            -- normalizado (maiúsculo, sem acento)
  doc_mascarado    TEXT,                     -- ex.: •••.123.456-••
  UNIQUE (nome_no_extrato, doc_mascarado)
);
CREATE INDEX pagador_doc ON pagador(doc_mascarado);

CREATE TABLE conta (
  id    INTEGER PRIMARY KEY,
  nome  TEXT NOT NULL UNIQUE,                -- Corrente, Aplicação, Cartão, Reembolsos a pagar
  tipo  TEXT NOT NULL CHECK (tipo IN ('ATIVO','PASSIVO'))
);

CREATE TABLE categoria (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  nome               TEXT NOT NULL UNIQUE,
  tipo               TEXT NOT NULL CHECK (tipo IN ('RECEITA','DESPESA','MOVIMENTACAO')),
  exige_comprovante  INTEGER NOT NULL DEFAULT 0 CHECK (exige_comprovante IN (0,1)),
  ativa              INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE competencia (
  ano_mes     TEXT PRIMARY KEY CHECK (ano_mes GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  status      TEXT NOT NULL DEFAULT 'ABERTA' CHECK (status IN ('ABERTA','FECHADA')),
  fechada_em  TEXT,
  fechada_por INTEGER REFERENCES usuario(id),
  pdf_path    TEXT
);

-- Saldo de cada conta no fim de cada competência fechada (foto do fechamento)
CREATE TABLE saldo_fechamento (
  competencia TEXT NOT NULL REFERENCES competencia(ano_mes),
  conta_id    INTEGER NOT NULL REFERENCES conta(id),
  saldo       INTEGER NOT NULL,
  PRIMARY KEY (competencia, conta_id)
);

CREATE TABLE valor_contribuicao (
  vigente_desde  TEXT PRIMARY KEY,           -- AAAA-MM
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0)
);

CREATE TABLE importacao (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  conta_id            INTEGER NOT NULL REFERENCES conta(id),
  arquivo_path        TEXT NOT NULL,
  periodo_inicio      TEXT NOT NULL,
  periodo_fim         TEXT NOT NULL,
  saldo_final_arquivo INTEGER NOT NULL,
  rendimento_arquivo  INTEGER NOT NULL DEFAULT 0,
  importado_em        TEXT NOT NULL DEFAULT (datetime('now')),
  importado_por       INTEGER REFERENCES usuario(id)
);

CREATE TABLE linha_extrato (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  importacao_id INTEGER NOT NULL REFERENCES importacao(id),
  fitid         TEXT NOT NULL UNIQUE,         -- evita duplicidade (RN: reimportar não duplica)
  data          TEXT NOT NULL,
  valor         INTEGER NOT NULL,
  memo          TEXT NOT NULL,                -- dado pessoal: nunca exposto ao morador
  status        TEXT NOT NULL DEFAULT 'A_CLASSIFICAR'
                CHECK (status IN ('A_CLASSIFICAR','CLASSIFICADA','IGNORADA')),
  motivo_ignorada TEXT
);
CREATE INDEX linha_extrato_status ON linha_extrato(status, data);

CREATE TABLE lancamento (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  conta_id          INTEGER NOT NULL REFERENCES conta(id),
  data              TEXT NOT NULL,            -- AAAA-MM-DD
  tipo              TEXT NOT NULL CHECK (tipo IN ('RECEITA','DESPESA','MOVIMENTACAO')),
  categoria_id      INTEGER NOT NULL REFERENCES categoria(id),
  valor_centavos    INTEGER NOT NULL,         -- sinal: + entra na conta, - sai da conta
  descricao_publica TEXT NOT NULL,
  comprovante_path  TEXT,
  origem            TEXT NOT NULL CHECK (origem IN ('OFX','MANUAL','CARGA','SISTEMA')),
  linha_extrato_id  INTEGER REFERENCES linha_extrato(id),
  estorno_de_id     INTEGER REFERENCES lancamento(id),
  criado_por        INTEGER REFERENCES usuario(id),
  criado_em         TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX lancamento_data ON lancamento(data);

CREATE TABLE contribuicao (
  unidade_id     INTEGER NOT NULL REFERENCES unidade(id),
  competencia    TEXT NOT NULL,              -- AAAA-MM (mês de referência)
  valor_centavos INTEGER NOT NULL,
  status         TEXT NOT NULL DEFAULT 'EM_ABERTO' CHECK (status IN ('EM_ABERTO','QUITADA')),
  quitada_em     TEXT,
  PRIMARY KEY (unidade_id, competencia)
);

-- Como cada contribuição foi quitada: por Pix (lançamento) e/ou compensação de reembolso
CREATE TABLE quitacao (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  unidade_id     INTEGER NOT NULL,
  competencia    TEXT NOT NULL,
  lancamento_id  INTEGER REFERENCES lancamento(id),
  reembolso_id   INTEGER REFERENCES reembolso(id),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  FOREIGN KEY (unidade_id, competencia) REFERENCES contribuicao(unidade_id, competencia),
  CHECK ((lancamento_id IS NULL) <> (reembolso_id IS NULL))
);

CREATE TABLE reembolso (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  unidade_id             INTEGER NOT NULL REFERENCES unidade(id),
  lancamento_despesa_id  INTEGER NOT NULL REFERENCES lancamento(id),
  valor_centavos         INTEGER NOT NULL CHECK (valor_centavos > 0),
  status                 TEXT NOT NULL DEFAULT 'A_REEMBOLSAR' CHECK (status IN ('A_REEMBOLSAR','QUITADO'))
);

CREATE TABLE regra_classificacao (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  padrao_memo  TEXT,                          -- trecho normalizado do MEMO
  doc_mascarado TEXT,
  tipo         TEXT NOT NULL CHECK (tipo IN ('RECEITA','DESPESA','MOVIMENTACAO','CONTRIBUICAO')),
  categoria_id INTEGER REFERENCES categoria(id),
  unidade_id   INTEGER REFERENCES unidade(id),
  criada_em    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE auditoria (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER REFERENCES usuario(id),
  quando    TEXT NOT NULL DEFAULT (datetime('now')),
  acao      TEXT NOT NULL,
  entidade  TEXT NOT NULL,
  antes     TEXT,
  depois    TEXT
);

-- ===== Imutabilidade (RN08) =====
CREATE TRIGGER lancamento_sem_update BEFORE UPDATE ON lancamento
BEGIN SELECT RAISE(ABORT, 'Lançamento é imutável: use estorno'); END;

CREATE TRIGGER lancamento_sem_delete BEFORE DELETE ON lancamento
BEGIN SELECT RAISE(ABORT, 'Lançamento não pode ser apagado: use estorno'); END;

CREATE TRIGGER auditoria_sem_update BEFORE UPDATE ON auditoria
BEGIN SELECT RAISE(ABORT, 'Auditoria é somente inserção'); END;

CREATE TRIGGER auditoria_sem_delete BEFORE DELETE ON auditoria
BEGIN SELECT RAISE(ABORT, 'Auditoria é somente inserção'); END;

-- Mês fechado não recebe lançamento novo (RN09)
CREATE TRIGGER lancamento_mes_fechado BEFORE INSERT ON lancamento
WHEN EXISTS (SELECT 1 FROM competencia WHERE ano_mes = substr(NEW.data, 1, 7) AND status = 'FECHADA')
BEGIN SELECT RAISE(ABORT, 'Competência fechada: lance o estorno no mês aberto'); END;

-- Mês fechado não reabre
CREATE TRIGGER competencia_nao_reabre BEFORE UPDATE OF status ON competencia
WHEN OLD.status = 'FECHADA'
BEGIN SELECT RAISE(ABORT, 'Competência fechada não pode ser reaberta'); END;
