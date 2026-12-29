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

## O que atualizar para esta versão funcionar

No **GitHub** (repositório `wx-store`), colar o conteúdo novo destes arquivos:
- `server.js` — servidor inteiro (login por nome + senha, termos obrigatórios, perguntas novas do jogo, sem Google, sem registro de doação).
- `public/index.html` — a página da loja inteira (computador, cookies, páginas pastel, sem botão do Google).
- `public/icone-512.png`, `public/icone-192.png`, `public/favicon.png`, `public/icone.svg`, `public/manifest.webmanifest` — o ícone do controle de videogame, o favicon e o manifest do atalho da tela inicial (arquivos novos: subir todos).
- `schema.sql` — o banco inteiro (ou só as linhas novas no Neon, abaixo).
- `README.md` — este arquivo.
- `package.json`, `render.yaml`, `.env.example`, `.gitignore` — sem mudança nesta versão, não precisa colar de novo.

No **Neon** (SQL Editor), rodar só as linhas novas do `schema.sql`:
