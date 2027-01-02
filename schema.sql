-- WX STORE — banco de dados (Postgres, no Neon, plano grátis)
-- ============================================================
-- Como usar: no painel do Neon, abra o SQL Editor, cole este arquivo
-- inteiro e rode. Ele cria todas as tabelas de uma vez.
-- Rode SÓ UMA VEZ. Se rodar de novo, ele não apaga nada que já existe
-- (as linhas "IF NOT EXISTS" protegem).
--
-- Regras que este banco guarda:
--  * Senha NUNCA em texto puro: só o hash (feito com bcrypt no servidor).
--  * Play só vale depois de 30 segundos de jogo de verdade.
--  * Um mesmo aparelho só conta 1 play por jogo por dia (anti-fraude).
--  * REVISÃO: nenhum jogo vai para a vitrine sozinho. Todo jogo novo
--    nasce "em_revisao" e só aparece na loja depois que a dona aprovar.
--    Jogo recusado não aparece para ninguém, só para o próprio estúdio,
--    que vê o motivo da recusa. Só a dona aprova ou recusa.
--  * Comissão: R$ 5,00 a cada 1.000 plays = R$ 0,005 por play válido.
--    O dinheiro fica "amadurecendo" 7 dias e só depois fica "disponível".
--  * Saque só via Pix, só acima do valor mínimo, e só depois da revisão.
--
-- Dinheiro: valores em centavos (inteiro), para não ter erro de vírgula.
--   R$ 5,00 = 500 centavos. R$ 0,005 por play = 1 play vale 0,5 centavo,
--   então a comissão é somada em centavos e só arredonda no saque.
--   Na prática: a cada 1.000 plays válidos, 500 centavos (R$ 5,00).

-- ------------------------------------------------------------
-- 1) ESTÚDIOS — quem publica jogos na loja
--    (a dona da loja também é um estúdio: wxgames.oficial@gmail.com)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS estudios (
  id            SERIAL PRIMARY KEY,
  nome          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  senha_hash    TEXT NOT NULL,
  aceito_termos BOOLEAN NOT NULL DEFAULT FALSE,
  telefone      TEXT,
  sobre         TEXT,
  tipo_jogo     TEXT,
  site_rede_social TEXT,
  equipe_tamanho TEXT,
  idade         INTEGER,
  experiencia   TEXT,
  marca_registrada TEXT
              CHECK (marca_registrada IS NULL OR marca_registrada IN ('Sim', 'Não', 'Em processo')),
  criado_em     TIMESTAMPTZ NOT NULL DEFAULT now(),
  ultimo_acesso TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_estudios_email ON estudios (email);

-- ------------------------------------------------------------
-- 2) JOGOS — os jogos publicados na loja
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS jogos (
  id          SERIAL PRIMARY KEY,
  estudio_id  INTEGER NOT NULL REFERENCES estudios(id),
  nome        TEXT NOT NULL,
  descricao   TEXT NOT NULL DEFAULT '',
  categoria   TEXT NOT NULL DEFAULT 'Outros',
  como_jogar  TEXT NOT NULL DEFAULT '',
  idade_recomendada TEXT NOT NULL DEFAULT 'Livre'
              CHECK (idade_recomendada IN ('Livre', '10+', '12+', '14+', '16+', '18+')),
  controle    TEXT NOT NULL DEFAULT 'Só toque'
              CHECK (controle IN ('Só toque', 'Teclado e toque', 'Teclado')),
  jogadores   TEXT NOT NULL DEFAULT 'Só 1 jogador'
              CHECK (jogadores IN ('Só 1 jogador', '2 jogadores', 'Vários jogadores')),
  tem_som     TEXT NOT NULL DEFAULT 'Sim'
              CHECK (tem_som IN ('Sim', 'Não')),
  funciona_offline TEXT NOT NULL DEFAULT 'Não sei'
              CHECK (funciona_offline IN ('Sim', 'Não', 'Não sei')),
  versao_jogo TEXT NOT NULL DEFAULT '1.0',
  icone_url   TEXT,
  banner_url  TEXT,
  status      TEXT NOT NULL DEFAULT 'no_ar'
              CHECK (status IN ('no_ar', 'fora_do_ar', 'oculto')),
  revisao_status TEXT NOT NULL DEFAULT 'em_revisao'
              CHECK (revisao_status IN ('em_revisao', 'aprovado', 'recusado')),
  revisao_motivo TEXT,
  revisado_em TIMESTAMPTZ,
  revisado_por TEXT,
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_jogos_estudio ON jogos (estudio_id);
CREATE INDEX IF NOT EXISTS idx_jogos_status  ON jogos (status);

-- ------------------------------------------------------------
-- 3) VERSÕES DO JOGO — cada vez que o estúdio atualiza o jogo,
--    a versão antiga fica guardada aqui (dá para voltar atrás).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS versoes_jogo (
  id          SERIAL PRIMARY KEY,
  jogo_id     INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE,
  numero      INTEGER NOT NULL,
  tipo_arquivo TEXT NOT NULL CHECK (tipo_arquivo IN ('html', 'zip', 'windows', 'android', 'linux')),
  nome_arquivo TEXT NOT NULL,
  tamanho_bytes BIGINT NOT NULL DEFAULT 0,
  conteudo_html TEXT,
  arquivo_zip BYTEA,
  arquivo_url TEXT,
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (jogo_id, numero)
);
CREATE INDEX IF NOT EXISTS idx_versoes_jogo ON versoes_jogo (jogo_id, numero DESC);
-- ------------------------------------------------------------
-- 3B) UPLOADS GRANDES — registra o envio direto para armazenamento.
-- O registro é gravado quando o armazenamento confirma o upload,
-- independentemente de a página do estúdio continuar aberta.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS uploads_jogos (
  upload_id TEXT PRIMARY KEY,
  estudio_id INTEGER NOT NULL REFERENCES estudios(id) ON DELETE CASCADE,
  plataforma TEXT NOT NULL CHECK (plataforma IN ('windows', 'android', 'linux')),
  nome_arquivo TEXT NOT NULL,
  arquivo_url TEXT NOT NULL,
  arquivo_path TEXT NOT NULL,
  tamanho_bytes BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pronto' CHECK (status IN ('pronto', 'consumido')),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  consumido_em TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_uploads_jogos_estudio ON uploads_jogos (estudio_id, criado_em DESC);

-- ------------------------------------------------------------
-- 4) CURTIDAS — um aparelho pode curtir um jogo uma vez só.
--    Curtir de novo tira a curtida (liga/desliga).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS curtidas (
  id         SERIAL PRIMARY KEY,
  jogo_id    INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE,
  aparelho   TEXT NOT NULL,
  criado_em  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (jogo_id, aparelho)
);
CREATE INDEX IF NOT EXISTS idx_curtidas_jogo ON curtidas (jogo_id);

-- ------------------------------------------------------------
-- 5) PLAYS — cada vez que alguém joga de verdade.
--    Só vira play válido (e só conta para a comissão) quando:
--      * a pessoa ficou pelo menos 30 segundos jogando, e
--      * é o primeiro play daquele aparelho naquele jogo naquele dia.
--    Plays com menos de 30 segundos ficam guardados como
--    "não contou", para a dona ver se tem gente saindo rápido.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS plays (
  id             SERIAL PRIMARY KEY,
  jogo_id        INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE,
  aparelho       TEXT NOT NULL,
  dia            DATE NOT NULL DEFAULT CURRENT_DATE,
  segundos       INTEGER NOT NULL DEFAULT 0,
  valido         BOOLEAN NOT NULL DEFAULT FALSE,
  ip_hash        TEXT,
  criado_em      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (jogo_id, aparelho, dia)
);
CREATE INDEX IF NOT EXISTS idx_plays_jogo_dia ON plays (jogo_id, dia);
CREATE INDEX IF NOT EXISTS idx_plays_validos  ON plays (jogo_id, valido);

-- ------------------------------------------------------------
-- 6) COMISSÃO — o dinheiro que cada play válido gera.
--    1 play válido = R$ 0,005 (meio centavo). A cada 1.000 plays,
--    R$ 5,00. O lançamento nasce "amadurecendo" e só vira
--    "disponivel" 7 dias depois do play (tempo de revisão).
--    Quando o estúdio saca, o lançamento vira "pago".
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS comissao (
  id             SERIAL PRIMARY KEY,
  estudio_id     INTEGER NOT NULL REFERENCES estudios(id),
  jogo_id        INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE,
  play_id        INTEGER UNIQUE REFERENCES plays(id) ON DELETE CASCADE,
  valor_centavos NUMERIC(12,2) NOT NULL DEFAULT 0.50,
  status         TEXT NOT NULL DEFAULT 'amadurecendo'
                 CHECK (status IN ('amadurecendo', 'disponivel', 'em_revisao', 'pago')),
  data_liberacao DATE NOT NULL,
  criado_em      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comissao_estudio_status ON comissao (estudio_id, status);

-- ------------------------------------------------------------
-- 7) SAQUES — pedido de saque via Pix feito pelo estúdio.
--    A dona aprova e paga pelo Pix, depois marca como "pago".
--    Nenhum pagamento é automático.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS saques (
  id             SERIAL PRIMARY KEY,
  estudio_id     INTEGER NOT NULL REFERENCES estudios(id),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  chave_pix      TEXT NOT NULL,
  tipo_chave_pix TEXT NOT NULL DEFAULT 'outra'
                 CHECK (tipo_chave_pix IN ('cpf', 'cnpj', 'email', 'telefone', 'aleatoria', 'outra')),
  status         TEXT NOT NULL DEFAULT 'pendente'
                 CHECK (status IN ('pendente', 'aprovado', 'pago', 'recusado')),
  motivo_recusa  TEXT,
  criado_em      TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolvido_em   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_saques_estudio ON saques (estudio_id, status);

-- ------------------------------------------------------------
-- 8) DOAÇÕES — doação via Pix para a loja (WX Games).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doacoes (
  id             SERIAL PRIMARY KEY,
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  nome_doador    TEXT,
  mensagem       TEXT,
  confirmado     BOOLEAN NOT NULL DEFAULT FALSE,
  criado_em      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------
-- NOVAS PERGUNTAS (29/12/2026) — para bancos que já existem
-- ------------------------------------------------------------
ALTER TABLE estudios ADD COLUMN IF NOT EXISTS sobre TEXT;
ALTER TABLE estudios ADD COLUMN IF NOT EXISTS tipo_jogo TEXT;
ALTER TABLE estudios ADD COLUMN IF NOT EXISTS site_rede_social TEXT;
ALTER TABLE estudios ADD COLUMN IF NOT EXISTS equipe_tamanho TEXT;
ALTER TABLE estudios ADD COLUMN IF NOT EXISTS idade INTEGER;
ALTER TABLE estudios ADD COLUMN IF NOT EXISTS experiencia TEXT;
ALTER TABLE estudios ADD COLUMN IF NOT EXISTS aceito_termos BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS jogadores TEXT NOT NULL DEFAULT 'Só 1 jogador';
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS tem_som TEXT NOT NULL DEFAULT 'Sim';
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS funciona_offline TEXT NOT NULL DEFAULT 'Não sei';
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS versao_jogo TEXT NOT NULL DEFAULT '1.0';
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS como_jogar TEXT NOT NULL DEFAULT '';
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS idade_recomendada TEXT NOT NULL DEFAULT 'Livre';
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS controle TEXT NOT NULL DEFAULT 'Só toque';

-- ------------------------------------------------------------
-- REVISÃO DE JOGOS (29/12/2026) — para bancos que já existem
-- ------------------------------------------------------------
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS revisao_status TEXT NOT NULL DEFAULT 'aprovado'
  CHECK (revisao_status IS NULL OR revisao_status IN ('em_revisao', 'aprovado', 'recusado'));
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS revisao_motivo TEXT;
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS revisado_em TIMESTAMPTZ;
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS revisado_por TEXT;
CREATE INDEX IF NOT EXISTS idx_jogos_revisao ON jogos (revisao_status);
ALTER TABLE estudios ADD COLUMN IF NOT EXISTS marca_registrada TEXT;

-- ------------------------------------------------------------
-- VERSÕES PENDENTES (1.2.0, 02/01/2027) — para bancos que já existem
-- Atualização de jogo aprovado não derruba a publicada: arquivo e
-- metadados novos ficam pendentes até a dona aprovar. Recusar
-- descarta a pendente e a publicada continua. Ver também
-- migrations/20270102_versoes_pendentes.sql (o servidor aplica
-- sozinho no boot, de forma idempotente).
-- ------------------------------------------------------------
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS galeria_urls TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS trailer_url TEXT;
ALTER TABLE versoes_jogo ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'publicada';
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS pendente_dados JSONB;
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS tem_pendente BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE jogos ADD COLUMN IF NOT EXISTS pendente_motivo TEXT;
CREATE INDEX IF NOT EXISTS idx_versoes_jogo_status ON versoes_jogo (jogo_id, status, numero DESC);
CREATE TABLE IF NOT EXISTS curtidas_idempotencia (
  jogo_id INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE,
  aparelho TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  curtido BOOLEAN NOT NULL,
  total_curtidas INTEGER NOT NULL DEFAULT 0,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (jogo_id, aparelho, idempotency_key)
);
