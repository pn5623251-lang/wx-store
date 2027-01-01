
-- WX Store 1.1.0
-- Migration: suporte a arquivos por plataforma

ALTER TABLE jogos
ADD COLUMN IF NOT EXISTS galeria_urls TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE jogos
ADD COLUMN IF NOT EXISTS trailer_url TEXT;

CREATE TABLE IF NOT EXISTS arquivos_jogo (
    id SERIAL PRIMARY KEY,
    jogo_id INTEGER NOT NULL
        REFERENCES jogos(id) ON DELETE CASCADE,

    plataforma TEXT NOT NULL
        CHECK (plataforma IN ('Windows', 'Linux', 'Android')),

    nome_arquivo TEXT NOT NULL,
    tamanho_bytes BIGINT NOT NULL DEFAULT 0,
    tipo_mime TEXT NOT NULL DEFAULT 'application/octet-stream',
    conteudo BYTEA NOT NULL,

    numero_versao INTEGER NOT NULL DEFAULT 1,
    ativo BOOLEAN NOT NULL DEFAULT TRUE,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_arquivos_jogo_plataforma
ON arquivos_jogo (
    jogo_id,
    plataforma,
    ativo,
    numero_versao DESC
);
