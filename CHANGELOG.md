# WX Store — Histórico de atualizações

## Versão 1.2.0
Data: 02/01/2027

Correções de produção (segurança, revisão e resiliência). O Postgres
no Neon continua sendo a fonte oficial; nada foi migrado.

### Segurança
- `SESSION_SECRET` sem valor conhecido de reserva: se faltar ou for
  fraco (menos de 32 caracteres ou valor de exemplo), o servidor usa
  um segredo aleatório só do processo e registra erro grave no log.
  A vitrine pública continua no ar; as sessões caem a cada restart
  até a variável ser configurada. Assinatura do cookie conferida com
  `crypto.timingSafeEqual`.
- Jogo de terceiro em `/api/jogos/:id/jogar` responde com
  `Content-Security-Policy: sandbox allow-scripts allow-forms
  allow-pointer-lock`, `nosniff` e `Referrer-Policy: no-referrer`,
  inclusive em navegação direta fora do iframe. Download com
  `attachment` + `nosniff`. Páginas da loja com `nosniff`,
  `Referrer-Policy`, `X-Frame-Options: SAMEORIGIN` e CSP só de
  `frame-ancestors 'self'` (sem quebrar AdSense/YouTube).
- Limite de taxa em memória: entrar (10/15 min por IP e por conta),
  criar estúdio (5/hora por IP) e curtir (60/min por IP).
  `trust proxy` ligado para o limite valer por IP real atrás do Render.
- IDs numéricos validados nas rotas `:id`; zip de navegador validado
  na publicação (precisa ter `index.html`, teto de 50 MB
  descompactado e 2.000 arquivos — proteção contra zip bomb).

### Revisão sem derrubar jogo aprovado
- Atualização de jogo aprovado vira versão **pendente**
  (`versoes_jogo.status`, `jogos.pendente_dados`, `jogos.tem_pendente`):
  a publicada continua na vitrine, no detalhe, no jogar e no baixar.
  Aprovar publica a pendente (versões anteriores preservadas);
  recusar descarta a pendente e a publicada continua, com o motivo
  em `pendente_motivo` para o estúdio ver.
- Estúdio/dona testam a pendente com `?pendente=1` autenticado.
  Painel da dona lista pendências (inclusive de jogo aprovado),
  mostra os metadados pendentes e testa a versão pendente.
- Migração idempotente no boot e em
  `migrations/20270102_versoes_pendentes.sql`.

### Transações e curtidas
- Publicar jogo e pedir saque usam client dedicado do pool
  (`pool.connect()` + `release`), com `FOR UPDATE` no saque.
  Play + comissão numa CTE única.
- Curtir exige jogo aprovado/no ar, é atômico (trava por
  jogo+aparelho), aceita `idempotency_key` sem alternar duas vezes
  e devolve o total de curtidas.

### Resiliência
- Aprovação/recusa e demais mutações invalidam os caches da vitrine
  e do HTML dos jogos. Com o banco fora, `/api/jogos` serve a última
  vitrine guardada (cabeçalho `X-WX-Vitrine: stale`) ou responde 503
  com mensagem amigável, em vez de 500.
- Timeouts configuráveis do pool (`DB_CONNECTION_TIMEOUT_MS`,
  `DB_QUERY_TIMEOUT_MS`, `DB_STATEMENT_TIMEOUT_MS`); a publicação
  relaxa o `statement_timeout` só na transação dela.

### WX Database (opcional, desligado por padrão)
- `WX_DATABASE_URL`, `WX_DATABASE_API_KEY` (só no servidor) e
  `WX_DATABASE_TIMEOUT_MS`. `GET /saude/wx-database` mostra só
  configurado/ok/versão/latência e a contagem da vitrine pública do
  Database (`/api/health` + `/api/v1/store/vitrine`, rotas
  documentadas), com timeout e 1 repetição. Se cair, a loja segue.
- Espelho de eventos (`game.approved`, `game.rejected`,
  `game.likes_changed`) **não** foi ligado: a API documentada do WX
  Database não tem rota de ingestão de eventos (os eventos são
  emitidos pelo Database via webhook). O contrato fica pendente e
  registrado em log, sem endpoint inventado.

## Versão 1.1.0
Data: 01/01/2027

### Novidades

- Adicionado suporte à publicação de jogos para Windows.
- Adicionado suporte à publicação de jogos para Linux.
- Adicionado suporte à publicação de jogos para Android.
- Mantido o suporte aos jogos de navegador.
- Adicionado suporte a múltiplos arquivos por jogo.
- Adicionada galeria de imagens nas páginas dos jogos.
- Adicionado suporte a trailers do YouTube.
- Adicionados filtros de plataforma no catálogo.

### Melhorias

- Reformulada a página individual dos jogos.
- Melhorada a área de downloads.
- Criada uma tela própria para executar jogos de navegador.
- Adicionada barra de ferramentas à tela de jogos.
- Adicionado suporte à tela cheia.

### Banco de dados

- Criada a tabela `arquivos_jogo`.
- Adicionada a coluna `galeria_urls` à tabela `jogos`.
- Adicionada a coluna `trailer_url` à tabela `jogos`.
- Criado índice para melhorar as consultas de arquivos por plataforma.

### Limites de publicação

- Até 45 MB por arquivo de jogo.
- Até 90 MB no total por publicação.
- Até 5 imagens na galeria.
- Até 2 MB por imagem.

### Compatibilidade

Plataformas suportadas:
- Navegador
- Windows
- Linux
- Android

### Observações

- A atualização requer a execução da migration SQL no banco Neon existente.
- Recomenda-se realizar backup do banco antes da atualização.
- As variáveis de ambiente existentes devem ser preservadas.

