-- WX Store 1.2.0
-- Migration: atualização de jogo aprovado vira versão PENDENTE.
-- A versão publicada continua na vitrine até a dona aprovar a nova;
-- se recusar, a pendente é descartada e a publicada continua.
--
-- Idempotente: pode rodar mais de uma vez sem apagar nada.
-- O servidor também aplica esta migração sozinho no boot
-- (migracaoVersoesPendentes em server.js); este arquivo é o registro
-- para rodar manualmente no Neon, se preferir, com backup antes.

-- Galeria/trailer/arquivos por plataforma (antes só na migration
-- manual de 20270101; agora também garantidos aqui e no boot).
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS galeria_urls TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS trailer_url TEXT;

CREATE TABLE IF NOT EXISTS arquivos_jogo (
    id SERIAL PRIMARY KEY,
    jogo_id INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE,
    plataforma TEXT NOT NULL CHECK (plataforma IN ('Windows', 'Linux', 'Android')),
    nome_arquivo TEXT NOT NULL,
    tamanho_bytes BIGINT NOT NULL DEFAULT 0,
    tipo_mime TEXT NOT NULL DEFAULT 'application/octet-stream',
    conteudo BYTEA NOT NULL,
    numero_versao INTEGER NOT NULL DEFAULT 1,
    ativo BOOLEAN NOT NULL DEFAULT TRUE,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Estado de cada versão do jogo.
-- Existentes nascem 'publicada'; jogo ainda não aprovado tem a
-- versão mais recente marcada 'pendente' logo abaixo.
ALTER TABLE versoes_jogo ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'publicada';

DO $$ BEGIN
  ALTER TABLE versoes_jogo
    ADD CONSTRAINT versoes_jogo_status_check
    CHECK (status IN ('publicada', 'pendente', 'recusada'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Metadados da atualização aguardando revisão (não sobrescrevem os
-- publicados) e o motivo da última atualização recusada.
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS pendente_dados JSONB;
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS tem_pendente BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS pendente_motivo TEXT;

CREATE INDEX IF NOT EXISTS idx_versoes_jogo_status
  ON versoes_jogo (jogo_id, status, numero DESC);

-- Idempotência das curtidas: repetir a mesma chave não alterna
-- a curtida de novo; devolve o resultado guardado.
CREATE TABLE IF NOT EXISTS curtidas_idempotencia (
  jogo_id INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE,
  aparelho TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  curtido BOOLEAN NOT NULL,
  total_curtidas INTEGER NOT NULL DEFAULT 0,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (jogo_id, aparelho, idempotency_key)
);

-- Jogos antigos ainda não aprovados: a versão mais recente é a que
-- está esperando revisão, não uma publicada.
UPDATE versoes_jogo v
SET status = 'pendente'
FROM jogos j
WHERE v.jogo_id = j.id
  AND j.revisao_status <> 'aprovado'
  AND v.status = 'publicada'
  AND v.numero = (SELECT MAX(v2.numero) FROM versoes_jogo v2 WHERE v2.jogo_id = j.id)
  AND NOT EXISTS (
    SELECT 1 FROM versoes_jogo v3
    WHERE v3.jogo_id = j.id AND v3.status = 'pendente'
  );

UPDATE jogos j
SET tem_pendente = TRUE
WHERE j.tem_pendente = FALSE
  AND EXISTS (
    SELECT 1 FROM versoes_jogo v
    WHERE v.jogo_id = j.id AND v.status = 'pendente'
  );
