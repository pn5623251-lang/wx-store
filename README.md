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
  no estúdio por e-mail + senha, publicar jogo (.html ou .zip até
  45 MB, cada publicação vira uma nova versão e guarda a antiga),
  ver comissão, pedir saque via Pix, ver doações.
- Painel da dona (só `wxgames.oficial@gmail.com`): ver todos os
  estúdios, esconder/tirar do ar/apagar qualquer jogo, resolver saques.
- O botão "Continuar com o Google" **não funciona de verdade ainda**:
  a página `/auth/google` só explica isso. Não inventamos Client ID
  nem segredo do Google. A entrada é por e-mail + senha.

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

- Login com o Google (só a explicação; precisa criar o projeto no
  Google Cloud — fica para depois).
- Pagamento automático de saque ou de doação via Pix: a dona paga
  e confirma na mão, pelo painel.
- Arquivos de jogo fora do banco (estão guardados dentro do Postgres
  por enquanto; .zip muito grande pode pesar).
- E-mail de confirmação: a entrada é só e-mail + senha, sem código.
- Nome e foto (ícone/banner) do jogo por link: a publicação aceita
  o arquivo do jogo; ícone e banner ainda precisam ser enviados
  por link (campo a completar no painel do estúdio).
