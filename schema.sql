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
  nome          TEXT NOT NULL,                       -- nome do estúdio, ex: WX Games
  email         TEXT NOT NULL UNIQUE,                -- e-mail de entrada (só um por estúdio)
  senha_hash    TEXT NOT NULL,                       -- senha com hash (bcrypt). NUNCA a senha escrita.
  telefone      TEXT,                                -- telefone/WhatsApp do estúdio
  criado_em     TIMESTAMPTZ NOT NULL DEFAULT now(),  -- data de cadastro
  ultimo_acesso TIMESTAMPTZ                          -- última vez que entrou
);
-- O e-mail é único: ninguém cria dois estúdios com o mesmo e-mail.
CREATE INDEX IF NOT EXISTS idx_estudios_email ON estudios (email);

-- ------------------------------------------------------------
-- 2) JOGOS — os jogos publicados na loja
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS jogos (
  id          SERIAL PRIMARY KEY,
  estudio_id  INTEGER NOT NULL REFERENCES estudios(id),
  nome        TEXT NOT NULL,                         -- nome do jogo, ex: Garrafa Flip 3D
  descricao   TEXT NOT NULL DEFAULT '',              -- descrição que aparece na loja
  categoria   TEXT NOT NULL DEFAULT 'Outros',        -- ex: Ação, Aventura, Cartas
  icone_url   TEXT,                                  -- endereço da imagem do ícone
  banner_url  TEXT,                                  -- endereço da imagem do banner de destaque
  status      TEXT NOT NULL DEFAULT 'no_ar'
              CHECK (status IN ('no_ar', 'fora_do_ar', 'oculto')),
              -- no_ar: aparece na loja. fora_do_ar: ninguém joga. oculto: só o estúdio vê.
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_jogos_estudio ON jogos (estudio_id);
CREATE INDEX IF NOT EXISTS idx_jogos_status  ON jogos (status);

-- ------------------------------------------------------------
-- 3) VERSÕES DO JOGO — cada vez que o estúdio atualiza o jogo,
--    a versão antiga fica guardada aqui (dá para voltar atrás).
--    O arquivo do jogo fica guardado no banco por enquanto
--    (plano grátis, jogos pequenos). No futuro vai para um
--    armazenamento de arquivos, sem mudar o resto.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS versoes_jogo (
  id          SERIAL PRIMARY KEY,
  jogo_id     INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE,
  numero      INTEGER NOT NULL,                      -- 1, 2, 3... (a maior é a atual)
  tipo_arquivo TEXT NOT NULL CHECK (tipo_arquivo IN ('html', 'zip')),
  nome_arquivo TEXT NOT NULL,                        -- nome original do arquivo enviado
  tamanho_bytes BIGINT NOT NULL DEFAULT 0,           -- até 45 MB (45.000.000 bytes)
  conteudo_html TEXT,                                -- o jogo, quando é um arquivo .html
  arquivo_zip BYTEA,                                 -- o jogo, quando é um arquivo .zip
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (jogo_id, numero)                           -- não pode ter dois "versão 2" do mesmo jogo
);
CREATE INDEX IF NOT EXISTS idx_versoes_jogo ON versoes_jogo (jogo_id, numero DESC);

-- ------------------------------------------------------------
-- 4) CURTIDAS — um aparelho pode curtir um jogo uma vez só.
--    Curtir de novo tira a curtida (liga/desliga).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS curtidas (
  id         SERIAL PRIMARY KEY,
  jogo_id    INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE,
  aparelho   TEXT NOT NULL,                          -- código do aparelho/navegador de quem curtiu
  criado_em  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (jogo_id, aparelho)                         -- a mesma pessoa não curte duas vezes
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
  aparelho       TEXT NOT NULL,                       -- código do aparelho/navegador de quem jogou
  dia            DATE NOT NULL DEFAULT CURRENT_DATE,  -- dia do play (para o limite de 1 por dia)
  segundos       INTEGER NOT NULL DEFAULT 0,          -- quantos segundos a pessoa jogou
  valido         BOOLEAN NOT NULL DEFAULT FALSE,      -- TRUE só quando segundos >= 30
  ip_hash        TEXT,                                -- endereço da internet com hash (sem guardar o IP puro)
  criado_em      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (jogo_id, aparelho, dia)                     -- anti-fraude: 1 play por aparelho, por jogo, por dia
);
CREATE INDEX IF NOT EXISTS idx_plays_jogo_dia ON plays (jogo_id, dia);
CREATE INDEX IF NOT EXISTS idx_plays_validos  ON plays (jogo_id, valido);

-- ------------------------------------------------------------
-- 6) COMISSÃO — o dinheiro que cada play válido gera.
--    1 play válido = R$ 0,005 (meio centavo). A cada 1.000 plays,
--    R$ 5,00. O lançamento nasce "amadurecendo" e só vira
--    "disponivel" 7 dias depois do play (tempo de revisão).
--    Quando o estúdio saca, o lançamento vira "pago".
--    Se a revisão achar fraude, a dona marca "em_revisao" e pode
--    cancelar (apagar o lançamento) antes de pagar.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS comissao (
  id             SERIAL PRIMARY KEY,
  estudio_id     INTEGER NOT NULL REFERENCES estudios(id),
  jogo_id        INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE,
  play_id        INTEGER UNIQUE REFERENCES plays(id) ON DELETE CASCADE,
  valor_centavos NUMERIC(12,2) NOT NULL DEFAULT 0.50, -- meio centavo por play (0,5 centavo)
  status         TEXT NOT NULL DEFAULT 'amadurecendo'
                 CHECK (status IN ('amadurecendo', 'disponivel', 'em_revisao', 'pago')),
  data_liberacao DATE NOT NULL,                       -- dia do play + 7 dias
  criado_em      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comissao_estudio_status ON comissao (estudio_id, status);

-- ------------------------------------------------------------
-- 7) SAQUES — pedido de saque via Pix feito pelo estúdio.
--    O servidor só deixa pedir se o saldo disponível for maior
--    que o valor mínimo. A dona aprova e paga pelo Pix, depois
--    marca como "pago". Nenhum pagamento é automático.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS saques (
  id             SERIAL PRIMARY KEY,
  estudio_id     INTEGER NOT NULL REFERENCES estudios(id),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  chave_pix      TEXT NOT NULL,                       -- chave Pix que o estúdio digitou
  tipo_chave_pix TEXT NOT NULL DEFAULT 'outra'
                 CHECK (tipo_chave_pix IN ('cpf', 'cnpj', 'email', 'telefone', 'aleatoria', 'outra')),
  status         TEXT NOT NULL DEFAULT 'pendente'
                 CHECK (status IN ('pendente', 'aprovado', 'pago', 'recusado')),
  motivo_recusa  TEXT,                                -- a dona escreve por que recusou, se recusar
  criado_em      TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolvido_em   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_saques_estudio ON saques (estudio_id, status);

-- ------------------------------------------------------------
-- 8) DOAÇÕES — doação via Pix para a loja (WX Games).
--    A doação é registrada quando a dona confirma que o Pix
--    chegou. Não há pagamento automático aqui.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doacoes (
  id             SERIAL PRIMARY KEY,
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  nome_doador    TEXT,                                -- quem doou (pode ficar em branco)
  mensagem       TEXT,                                -- recado de quem doou
  confirmado     BOOLEAN NOT NULL DEFAULT FALSE,      -- TRUE quando a dona confirma que o Pix chegou
  criado_em      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------
-- FIM. Conferência rápida (rode depois de criar):
--   SELECT table_name FROM information_schema.tables
--   WHERE table_schema = 'public' ORDER BY table_name;
-- Tem que aparecer: comissao, curtidas, doacoes, estudios,
-- jogos, plays, saques, versoes_jogo  (8 tabelas).
-- ------------------------------------------------------------
