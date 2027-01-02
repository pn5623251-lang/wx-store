
# WX STORE — servidor fora do Muse

Loja de jogos de navegador e jogos para outras plataformas, marca WX Games.

Servidor Node.js + Express + PostgreSQL (Neon), com hospedagem no Render.

O servidor é independente do Muse. Atualizar este projeto não publica nada sozinho e não apaga o site atual no Muse.

## O que o servidor faz

- Mostra a loja (`/`), com vitrine e páginas de detalhes dos jogos.
- Permite curtir e jogar jogos de navegador.
- Permite listar e filtrar jogos por plataforma.
- Permite consultar arquivos disponíveis para Windows, Linux e Android.
- `GET /saude` — verifica se o servidor está funcionando.
- Permite criar e acessar estúdios com nome e senha.
- Permite publicar jogos de navegador e arquivos para outras plataformas.
- Cada publicação pode criar uma nova versão, preservando os arquivos anteriores.
- Permite consultar comissão e solicitar saques via Pix.
- Painel da dona para administrar estúdios, jogos, revisões e saques.

## Plataformas e arquivos

A versão 1.1.0 permite trabalhar com:

- Navegador: arquivos HTML ou ZIP.
- Windows: arquivos próprios para Windows.
- Linux: arquivos próprios para Linux.
- Android: arquivos próprios para Android.

Limites de envio:
- Até 45 MB por arquivo.
- Até 90 MB somando os arquivos enviados em uma publicação.

O servidor guarda os arquivos enviados no PostgreSQL, na tabela `arquivos_jogo`.

Também foram adicionados campos para galeria de imagens e trailer dos jogos.

## Arquivos principais

- `server.js` — servidor e rotas da API.
- `package.json` — dependências e comando de inicialização.
- `schema.sql` — estrutura inicial do banco de dados.
- `migrations/20270101_arquivos_por_plataforma.sql` — migração para suporte a arquivos por plataforma, galeria e trailer.
- `render.yaml` — configuração de implantação no Render.
- `.env.example` — exemplo de configuração, sem segredos reais.
- `.gitignore` — impede o envio de arquivos locais e segredos.
- `public/index.html` — interface da loja.
- `public/ads.txt` — arquivo de configuração do AdSense.
- `CHANGELOG.md` — histórico de alterações.

## Banco de dados

### Banco novo

Se estiver criando um banco do zero:

1. Crie o banco no Neon.
2. Abra o SQL Editor.
3. Execute o conteúdo completo de `schema.sql`.
4. Depois, execute a migração `migrations/20270101_arquivos_por_plataforma.sql`.

### Banco que já existe

Se o banco já está funcionando com a versão anterior:

1. Faça um backup.
2. Execute somente `migrations/20270101_arquivos_por_plataforma.sql`.
3. Não execute novamente o `schema.sql` inteiro.

## Regras de dinheiro

- Comissão: R$ 5,00 a cada 1.000 plays válidos.
- Cada play válido corresponde a R$ 0,005.
- Play só vale após 30 segundos de jogo.
- Há limites para evitar registros abusivos.
- A comissão amadurece durante 7 dias antes de ficar disponível.
- Saque mínimo: R$ 20,00.
- O saque não é automático: a dona revisa e realiza o pagamento pelo Pix.

## Testar no computador

1. Copie `.env.example` para `.env`.
2. Preencha as configurações necessárias.
3. Execute `npm install`.
4. Execute `npm start`.
5. Abra `http://localhost:3000`.
6. Teste `http://localhost:3000/saude`.

Sem a conexão com o banco, algumas funções da loja não funcionarão.

## Novidades da versão 1.1.0

- Suporte a arquivos de jogos para Windows, Linux e Android.
- Filtro de jogos por plataforma.
- Consulta dos arquivos disponíveis para cada jogo.
- Download dos arquivos publicados.
- Controle de versões dos arquivos.
- Galeria de imagens dos jogos.
- Campo para trailer.
- Migração específica para atualizar o banco existente.

## O que atualizar no GitHub

No repositório `wx-store`, confira os seguintes arquivos:

- `server.js` — substituir pelo servidor novo.
- `package.json` — atualizar conforme a versão nova.
- `README.md` — substituir por este arquivo.
- `public/index.html` — atualizar a interface da loja.
- `migrations/20270101_arquivos_por_plataforma.sql` — adicionar a migração.

Não substitua o `schema.sql` de um banco existente nem execute seu conteúdo novamente sem necessidade.

Preserve os arquivos de configuração e imagens que não receberam alterações.

## Implantação automática no Render

O `render.yaml` configura `autoDeployTrigger: checksPass`: a intenção é publicar automaticamente os commits da branch `main` depois que as verificações configuradas passarem.

1. O GitHub Actions executa `npm test` a cada envio para `main`.
2. Com a integração do serviço `wx-store-servidor` vinculada ao repositório e o auto deploy habilitado no Render, o Render publica o commit após os checks passarem.
3. Depois da publicação, confira `/saude`, as páginas institucionais e a vitrine.

Se o serviço existente não estiver sincronizado com o Blueprint ou estiver com Auto-Deploy desligado nas configurações do Render, será necessário habilitar essa opção no painel do Render. O arquivo `render.yaml` sozinho não altera retroativamente uma configuração manual do serviço. Não é necessário criar outro serviço.

## Limites e cuidados

- O Render Free pode suspender o serviço após um período sem acessos.
- O Neon Free possui limites de armazenamento.
- Os arquivos de jogos são armazenados no PostgreSQL nesta versão.
- Arquivos grandes podem consumir rapidamente o espaço disponível.
- No futuro, pode ser necessário utilizar um armazenamento separado para os arquivos.

## Segredos

- `DATABASE_URL` e `SESSION_SECRET` devem ficar nas variáveis de ambiente do Render.
- Nunca publique senhas ou segredos no GitHub.
- Não coloque credenciais reais no `.env.example`.
- Se algum segredo vazar, gere outro e atualize a configuração.

## O que ainda não faz

- Não realiza pagamentos Pix automaticamente.
- Não utiliza armazenamento externo para os arquivos dos jogos.
- Não possui confirmação de e-mail.
- Não significa que os jogos publicados serão aprovados automaticamente.
- A integração com anúncios depende da configuração e aprovação do AdSense.


## Verificação rápida antes de reabrir a loja

Depois do deploy no Render, confira:

- `https://wxstore.online/saude` — o processo Node.js está ativo.
- `https://wxstore.online/saude/banco` — confirma se o PostgreSQL responde.
- `https://wxstore.online/api/jogos` — deve retornar a lista pública de jogos.

Se `/saude` responder, mas `/saude/banco` retornar HTTP 503, o servidor está ligado e o problema está na conexão ou disponibilidade do banco. A rota de diagnóstico não revela credenciais nem mensagens internas do provedor.

## Testes automatizados

Execute localmente com Node.js 20 ou superior:

```bash
npm install
npm test
```

O teste inicia o servidor sem credenciais reais, verifica a página inicial, o health check e as respostas esperadas quando o banco não está configurado. O GitHub Actions executa o mesmo teste em cada envio para `main`.

## Transição futura para WX Database

A WX Store continua usando o PostgreSQL atual como fonte oficial dos dados. A versão local em JSON do repositório WXDatabase ainda não substitui esse banco e não deve receber dados reais do site.

A integração será feita por etapas, com exportação e backup do banco atual, mapeamento de tabelas, importação verificada e testes de leitura/escrita antes de qualquer troca. Não remova nem altere o `DATABASE_URL` atual até a migração ser validada.

## Integração opcional com o WX Database (1.2.0)

Camada opcional e **desligada por padrão**: sem `WX_DATABASE_URL`, nada
muda e a loja roda só no Postgres/Neon, que segue sendo a fonte oficial.

Variáveis (só no servidor/Render, nunca no navegador nem no GitHub):

- `WX_DATABASE_URL` — endereço base do WX Database (HTTPS).
- `WX_DATABASE_API_KEY` — chave de API do Database, se exigida.
- `WX_DATABASE_TIMEOUT_MS` — timeout por tentativa (padrão 5000).

O que está ligado:

- `GET /saude/wx-database` — público e sem segredo: responde se a
  integração está configurada, se o Database está ok, a versão, a
  latência e quantos jogos há na vitrine pública dele. Usa só as rotas
  documentadas `GET /api/health` e `GET /api/v1/store/vitrine`, com
  timeout e uma repetição. Desligado responde `configurado: false`;
  indisponível responde 503 — e a loja segue normal nos dois casos.

O que **não** está ligado (contrato pendente, de propósito):

- Espelho de eventos `game.approved`, `game.rejected` e
  `game.likes_changed` da loja para o Database. Na API documentada do
  WX Database não existe rota de ingestão/espelho de eventos: esses
  eventos são emitidos pelo próprio Database (webhook/SSE) quando o
  jogo muda lá dentro, e as rotas `/api/v1/store/games/:id/approve`,
  `.../reject` e `.../likes` agem sobre jogos que já existem no
  Database, com IDs próprios — não são um espelho da loja. Sem um
  contrato de mapeamento de IDs e de ingestão, espelhar seria inventar
  endpoint e arriscar duplicar aprovação/curtida. Hoje esses eventos
  só são registrados em log quando a integração está configurada.
  Para ligar depois: definir a rota de ingestão (ou o cadastro do jogo
  da loja no Database com o mesmo identificador), a chave com a
  permissão certa e a idempotência, e só então ativar o espelho.

## Checklist de produção

Antes de abrir para os clientes:

1. No Render, conferir `DATABASE_URL` (Neon) e `SESSION_SECRET` forte
   (32+ caracteres, gerado, nunca o valor de exemplo). Sem segredo
   forte o servidor sobe com segredo efêmero e loga erro grave: a
   vitrine fica no ar, mas todo mundo precisa entrar de novo a cada
   restart. Confira o log do deploy.
2. Backup do Neon antes do deploy. A migração de versões pendentes
   roda sozinha no boot (idempotente); o registro manual está em
   `migrations/20270102_versoes_pendentes.sql`.
3. Depois do deploy: `/saude`, `/saude/banco`, `/saude/wx-database`
   (desligado é o esperado, se não configurou) e `/api/jogos`.
4. Testar o fluxo completo com um jogo de teste: publicar (nasce em
   revisão), aprovar no painel (entra na vitrine), enviar atualização
   (a versão antiga continua na vitrine), recusar a atualização (a
   antiga continua), enviar de novo e aprovar (a nova entra).
5. Testar entrar/criar estúdio, curtir/descurtir, jogar 30s (play
   conta uma vez por aparelho/dia) e pedir saque só com saldo real.
6. Conferir os cabeçalhos de `/api/jogos/<id>/jogar` (CSP `sandbox`)
   abrindo o endereço direto numa aba nova: o jogo roda isolado, sem
   acesso à sessão da loja.
7. Só preencher `WX_DATABASE_*` quando o Database estiver no ar em
   HTTPS; a chave nunca vai para o front nem para o GitHub.
