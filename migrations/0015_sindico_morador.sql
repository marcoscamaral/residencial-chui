-- Card #53: síndico é morador. Ser síndico vira um papel a mais (coluna sindico), e não um perfil no lugar de morador.
-- O perfil continua existindo só por compatibilidade: 'SINDICO' passa a indicar o síndico antigo ainda sem casa.
ALTER TABLE usuario ADD COLUMN sindico INTEGER NOT NULL DEFAULT 0 CHECK (sindico IN (0, 1));
UPDATE usuario SET sindico = 1 WHERE perfil = 'SINDICO';

-- Síndico atual na Casa 2: só se houver exatamente um síndico ativo sem casa (o e-mail nunca entra no repositório).
-- Sem como identificar com segurança, nada muda; a tela da casa permite o vínculo à mão.
INSERT INTO auditoria (usuario_id, acao, entidade, antes, depois)
SELECT id, 'VINCULAR_CASA', 'usuario',
       json_object('id', id, 'unidade_id', NULL, 'perfil', 'SINDICO'),
       json_object('id', id, 'unidade_id', 2, 'perfil', 'MORADOR', 'sindico', 1, 'origem', 'migration 0015')
FROM usuario
WHERE sindico = 1 AND unidade_id IS NULL AND ativo = 1
  AND (SELECT COUNT(*) FROM usuario WHERE sindico = 1 AND unidade_id IS NULL AND ativo = 1) = 1;

UPDATE usuario SET unidade_id = 2, perfil = 'MORADOR'
WHERE sindico = 1 AND unidade_id IS NULL AND ativo = 1
  AND (SELECT COUNT(*) FROM usuario WHERE sindico = 1 AND unidade_id IS NULL AND ativo = 1) = 1;

-- Todo síndico novo tem casa.
CREATE TRIGGER sindico_tem_casa_inclusao BEFORE INSERT ON usuario
WHEN NEW.sindico = 1 AND NEW.unidade_id IS NULL
BEGIN SELECT RAISE(ABORT, 'Síndico precisa ter casa'); END;

CREATE TRIGGER sindico_tem_casa_alteracao BEFORE UPDATE OF sindico, unidade_id ON usuario
WHEN NEW.sindico = 1 AND NEW.unidade_id IS NULL
BEGIN SELECT RAISE(ABORT, 'Síndico precisa ter casa'); END;

-- Nunca ficar sem síndico: não remove o papel nem desativa o último síndico ativo.
CREATE TRIGGER ultimo_sindico BEFORE UPDATE OF sindico, ativo ON usuario
WHEN OLD.sindico = 1 AND OLD.ativo = 1 AND (NEW.sindico = 0 OR NEW.ativo = 0)
  AND NOT EXISTS (SELECT 1 FROM usuario u WHERE u.sindico = 1 AND u.ativo = 1 AND u.id <> OLD.id)
BEGIN SELECT RAISE(ABORT, 'É o último síndico ativo'); END;

CREATE TRIGGER sindico_sem_exclusao BEFORE DELETE ON usuario
WHEN OLD.sindico = 1
BEGIN SELECT RAISE(ABORT, 'Síndico não pode ser apagado'); END;
