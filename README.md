# WX STORE — servidor fora do Muse

Loja de jogos de navegador (antes GameForge), marca WX Games.
Servidor Node.js + Express + Postgres (Neon), plano grátis.
Nada aqui publica nada sozinho e nada apaga o site atual no Muse.

## O que o servidor faz

- Mostra a loja (`/`), com vitrine, detalhe do jogo (`/jogo?jogo=3`),
  curtir e jogar.
- `GET /saude` — responde que está vivo (o Render usa para conferir).
- API: listar jogos, ver um jogo, curtir, registrar play
  (só vale depois de 30 segundos de jogo de verdade), criar/entrar
  no estúdio com o nome do estúdio + senha, publicar jogo (.html ou .zip até
  45 MB, cada publicação vira uma nova versão e guarda a antiga),
  ver comissão, pedir saque via Pix.
- Painel da dona (só `wxgames.oficial@gmail.com`): ver todos os
  estúdios, esconder/tirar do ar/apagar qualquer jogo, resolver saques.
- Não existe login com o Google: estúdio só se cria preenchendo o
  formulário (página própria, fundo azul pastel), e a entrada é com
  o nome do estúdio + senha. O nome e a senha ficam guardados no
  servidor (a senha só como código secreto). No telefone, o login só
  fica guardado se a pessoa aceitar os cookies; sem aceitar, precisa
  entrar de novo toda vez. Sem aceitar os Termos de Uso, não dá para
  criar estúdio, entrar nem publicar jogo.

## Arquivos

- `server.js` — o servidor inteiro.
- `schema.sql` — as 8 tabelas do banco (estúdios, jogos, versões,
  curtidas, plays, comissão, saques, doações). Rode no Neon.
- `package.json` — dependências: express, pg, bcryptjs, multer.
- `render.yaml` — o Render cria o serviço sozinho a partir daqui.
- `.env.example` — exemplo de configuração, sem segredo de verdade.
- `.gitignore` — impede que `.env` e chave `.pem` subam para o GitHub.
- `public/index.html` — a página da loja (celular em pé, escura,
  botão verde de jogar).

## Regras de dinheiro (estão no código)

- Comissão: R$ 5,00 a cada 1.000 plays = R$ 0,005 por play válido.
- Play só vale com 30 segundos ou mais de jogo, e só 1 por aparelho,
  por jogo, por dia. Mais de 20 plays do mesmo endereço de internet
  em 1 hora é barrado.
- A comissão fica "amadurecendo" 7 dias e só depois fica "disponível".
- Saque mínimo: R$ 20,00 (mude em `SAQUE_MINIMO_CENTAVOS`).
- Saque NÃO é automático: o estúdio pede, a dona revisa e paga pelo Pix.

## Testar no computador

1. Copie `.env.example` para `.env` e preencha (sem o banco, só o
   `/saude` funciona — isso é normal).
2. Rode `npm install` e depois `npm start`.
3. Abra `http://localhost:3000` no navegador.
4. `http://localhost:3000/saude` tem que responder
   `{"ok":true,"servico":"wx-store",...}`.

## Novidades desta versão (29/12/2026)

- **Menu arrumado:** agora só um botão da navegação fica marcado por
  vez. Abrir o Menu marca só "Menu"; fechar volta para "Início".
  Abrir a Busca marca só "Buscar"; fechar volta para "Início". O
  menu ganhou um cabeçalho com o ícone da loja e ficou mais bonito,
  sem mudar os itens.
- **Ícone do videogame de verdade:** o rodapé e o topo do menu agora
  mostram a imagem `/icone-192.png` (a foto do controle), em vez de
  um desenho que podia sumir. Os ícones da navegação nunca ficam
  invisíveis (branco sobre branco).
- **Launcher mais vivo:** o título WX STORE tem um brilho verde que
  passa devagar, a linha verde da vitrine se move, e os cartões dos
  jogos levantam um pouquinho quando a pessoa passa por cima. O
  visual continua escuro e minimalista, e o celular em pé não mudou.
- **`/console`:** abrir `wxstore.online/console` (ou
  `https://wx-store.onrender.com/console`) abre direto o painel do
  desenvolvedor (entrar no estúdio com nome + senha).
- **Descrição do jogo obrigatória:** para publicar um jogo novo, a
  descrição é obrigatória — o Google AdSense exige descrição em cada
  jogo. Ao atualizar um jogo já publicado, se a descrição vier vazia,
  a descrição antiga é mantida.
- **Anúncios preparados e DESLIGADOS:** os Termos de Uso agora dizem
  que, ao publicar um jogo, o estúdio autoriza a loja a mostrar
  anúncios para quem joga — no máximo 2 anúncios a cada 4 jogos
  diferentes jogados, sempre antes de o jogo começar. O sistema já
  está no código (`ADS_ATIVOS = false` em `public/index.html`), mas
  está desligado: sem anúncio de verdade, sem código do AdSense e sem
  nenhuma tela a mais. O jogo começa normal. Só liga depois que o
  Google AdSense aprovar a loja.
- **`ads.txt` (EXEMPLO, não é o ID real):** o arquivo
  `public/ads.txt` já existe e o servidor responde ele em
  `/ads.txt`, mas com um ID de exemplo (`pub-0000000000000000`).
  Depois que criar a conta no AdSense, troque esse ID pelo seu ID
  de editor de verdade (painel do AdSense > Conta > ID do editor)
  e cole o arquivo de novo no GitHub. Sem o ID real, o ads.txt
  não vale para aprovar anúncios. O espaço do código do AdSense
  no `<head>` da página está marcado em comentário, sem nada ativo.
  E atenção: só peça a revisão do AdSense depois que a loja tiver
  jogos publicados — o Google recusa site vazio.
- **Revisão em no mínimo 6 horas + aviso no painel:** a aprovação
  de um jogo leva no mínimo 6 horas (escrito na tela de publicar e
  nos Termos de Uso). Quando a dona aprovar ou recusar, o estúdio
  fica sabendo dentro da loja, no painel dele ("Seus jogos"), com
  um aviso no topo e o jogo marcado — sem e-mail nem mensagem fora
  da loja. Abrir `wxstore.online/revisao` cai direto na lista de
  revisão da dona.
- **Correção de sintaxe conferida:** o `index.html` foi conferido
  linha por linha (`node --check` no JavaScript). As linhas
  `ocultarJogo` e `mostrarJogo` estão certas, com os dois parênteses.

## O que atualizar para esta versão funcionar

No **GitHub** (repositório `wx-store`), colar o conteúdo novo destes arquivos:
- `server.js` — servidor inteiro (rotas `/console`, `/revisao` e `/ads.txt`).
- `public/index.html` — a página da loja inteira (carregamento com timeout e "Tentar de novo", link de convite com `?jogar=1`, aviso de decisão da revisão no painel, revisão em 6 horas, espaço do AdSense marcado em comentário no `<head>`).
- `public/ads.txt` — novo arquivo (ID de exemplo; trocar pelo ID real depois de criar a conta no AdSense).
- `README.md` — este arquivo.
- `schema.sql` — **sem mudança nesta versão**, não precisa colar de novo nem rodar nada no Neon.
- `public/icone-512.png`, `public/icone-192.png`, `public/favicon.png`, `public/icone.svg`, `public/manifest.webmanifest` — sem mudança nesta versão, não precisa subir de novo.
- `package.json`, `render.yaml`, `.env.example`, `.gitignore` — sem mudança nesta versão, não precisa colar de novo.

No **Neon**, não precisa rodar nada nesta versão.

No **Render**, depois de colar no GitHub: abrir o serviço `wx-store` e tocar em **Manual Deploy**. Não precisa criar variável nova nenhuma.

## Colocar no ar (plano grátis) — ordem certa

1. **Banco primeiro (Neon, grátis):** crie uma conta no Neon, crie um
   projeto e um banco, copie o `DATABASE_URL` (começa com
   `postgres://`). No SQL Editor do Neon, cole o `schema.sql` inteiro
   e rode. Tem que aparecer 8 tabelas.
2. **Suba o código para o GitHub** (repositório novo, só esta pasta).
   Confira que o `.env` NÃO subiu.
3. **Render (grátis):** New → Web Service → escolha o repositório.
   Nome: `wx-store-servidor`. O `render.yaml` já diz o resto
   (Free, `npm install`, `npm start`, saúde em `/saude`).
   Em Environment Variables, coloque:
   - `DATABASE_URL` — o endereço do Neon (passo 1).
   - `BASE_URL` — o endereço que o Render der, por exemplo
     `https://wx-store-servidor.onrender.com`.
   - `SESSION_SECRET` — o Render já gera uma sozinho (render.yaml).
   - `DONA_EMAIL` e `SAQUE_MINIMO_CENTAVOS` — já vêm no render.yaml.
4. Clique em Deploy. Em alguns minutos, abra
   `https://wx-store-servidor.onrender.com/saude`: tem que responder
   `{"ok":true,...,"banco":"ok"}`.
5. **Domínio:** no painel do Render, em Settings → Custom Domain,
   coloque `wxstore.online` e siga o que o Render pedir para mudar
   no DNS da Hostinger. Só faça isso depois de conferir que a loja
   abre no endereço do Render.

## Limites do plano grátis (para saber antes)

- Render Free: 750 horas por mês. O servidor dorme após 15 minutos
  sem visita e acorda em cerca de 1 minuto na próxima visita.
  Um serviço só, rodando o mês inteiro, cabe nas 750 horas.
- Neon Free: o banco dorme se ficar sem uso e tem limite de espaço
  (poucos GB). Os 3 jogos atuais cabem com folga, mas jogo em .zip
  grande, guardado dentro do banco, enche rápido — no futuro os
  arquivos vão para um armazenamento de arquivos.
- Não use o Postgres grátis do Render: ele expira em 30 dias e
  apaga os dados. Por isso o banco é o Neon.

## Segredos — regra de ouro

- `DATABASE_URL` e `SESSION_SECRET` ficam SÓ no Render, em
  Environment Variables. Nunca no código, nunca no GitHub,
  nunca por WhatsApp, foto ou chat.
- Senha de estúdio: só o hash fica no banco. Nem a dona vê a senha
  de ninguém.
- Se um segredo vazar, troque ele no Neon/Render e gere outro.

## O que ainda NÃO faz

- Pagamento automático de saque via Pix: a dona paga
  e confirma na mão, pelo painel.
- Arquivos de jogo fora do banco (estão guardados dentro do Postgres
  por enquanto; .zip muito grande pode pesar).
- E-mail de confirmação: a entrada é só nome do estúdio + senha, sem código.
- Nome e foto (ícone/banner) do jogo por link: a publicação aceita
  o arquivo do jogo; ícone e banner ainda precisam ser enviados
  por link (campo a completar no painel do estúdio).
- Anúncios de verdade: o sistema está pronto e desligado
  (`ADS_ATIVOS = false`). Só liga depois da aprovação do AdSense.
