# Como tirar os dados atuais da WX STORE do Muse antes de migrar

> **Regra nº 1: não apague nada do site atual.** A loja no Muse
> continua no ar até a nova loja fora do Muse estar pronta e testada.
> A migração é uma cópia, não uma mudança. Se algo der errado,
> a loja antiga continua lá.

## 1) O que copiar (lista de conferência)

### Jogos — 3 no total
| # | Jogo | Estúdio / autor | O que levar |
|---|------|-----------------|-------------|
| 1 | Garrafa Flip 3D | WX Games (Patricia) | nome, descrição aprovada, categoria, ícone, banner, arquivo do jogo (a versão otimizada, 11 fases) |
| 2 | Desvia dos Meteoros | Patricia | nome, descrição, categoria, ícone, banner, arquivo do jogo (o HTML atualizado) |
| 3 | Monters Carts | Lua | nome, descrição, categoria, ícone, banner, arquivo do jogo |

Para cada jogo, copie também: status (No ar / Fora do ar / Oculto),
data em que foi publicado e quantas curtidas e plays ele tem hoje.

### Estúdios — todos os cadastrados
Para cada estúdio, copie: nome do estúdio, e-mail, telefone,
data de cadastro. **A senha NÃO dá para copiar**: no Muse ela fica
guardada de um jeito que não dá para ler. Cada estúdio vai precisar
criar uma senha nova na loja nova (é só entrar em "Criar meu estúdio"
com o mesmo e-mail, ou a dona cria a conta para ele e passa a senha
por fora). Avise os estúdios antes.

### Curtidas e plays
Copie o número de curtidas e de plays de cada jogo (o número total,
porque o detalhe de quem curtiu/jogou — aparelho por aparelho —
não dá para levar: no banco novo, curtidas e plays começam do zero
por aparelho, e só o total é registrado como ponto de partida).
Anote também a data em que esses números foram copiados.

### Comissão e saques
Copie, por estúdio: quanto já está disponível para saque, quanto
ainda está amadurecendo (dentro dos 7 dias) e se há algum saque
pedido e ainda não pago. **Nenhum saque é pago na migração.**
O que estiver pendente continua pendente na loja nova, e a dona
paga na mão depois, como sempre.

### Doações
Copie o total de doações confirmadas até hoje. Doações ainda não
confirmadas ficam anotadas à parte, para a dona conferir o Pix.

## 2) Como copiar (passo a passo, no celular)

1. Abra a loja no Muse e tire foto (print) de cada tela:
   vitrine com os 3 jogos, detalhe de cada jogo, painel do estúdio
   (jogos, comissão), painel da dona (lista de estúdios, saques).
2. Baixe o arquivo de cada jogo (o .html ou .zip que foi publicado)
   e guarde numa pasta, um por jogo, com o nome do jogo.
   Se o arquivo não baixar no celular, peça o arquivo original
   para quem publicou (no caso da Garrafa Flip 3D e do Desvia dos
   Meteoros, a Patricia já tem os arquivos).
3. Anote os números (curtidas, plays, comissão) numa folha ou numa
   mensagem para você mesma, com a data de hoje.
4. Guarde tudo junto (prints + arquivos + números) — isso é o
   "backup" da migração. Sem ele, não comece a mudar nada.

## 3) Como colocar os dados na loja nova

1. Crie o banco no Neon e rode o `schema.sql` (veja o README).
2. Crie primeiro o estúdio da dona (`wxgames.oficial@gmail.com`,
   estúdio WX Games) na loja nova.
3. Publique os 3 jogos na loja nova, com os arquivos guardados
   no passo 2. Comece pela Garrafa Flip 3D, confira que abre e
   joga, depois os outros dois.
4. Crie os outros estúdios (Lua e os demais) com o mesmo e-mail
   de antes, e passe a senha nova para cada um por fora.
5. Ajuste o status de cada jogo igual ao da loja antiga
   (No ar / Fora do ar / Oculto).
6. Anote os totais antigos (curtidas, plays, comissão) num papel
   de conferência — eles não entram no banco novo por aparelho,
   mas ficam registrados para a dona comparar.

## 4) Como conferir depois que nada sumiu

Marque cada item quando conferir na loja nova:

- [ ] Os 3 jogos aparecem na vitrine: Garrafa Flip 3D,
      Desvia dos Meteoros, Monters Carts.
- [ ] Cada jogo abre e dá para jogar do começo ao fim.
- [ ] Nome, descrição, categoria, ícone e banner iguais aos da
      loja antiga (compare com os prints).
- [ ] Todos os estúdios entram com e-mail + senha nova.
- [ ] O painel da dona mostra todos os estúdios, com e-mail,
      telefone e data de cadastro.
- [ ] A comissão de cada estúdio bate com o que foi anotado
      (disponível + amadurecendo).
- [ ] Nenhum saque pendente sumiu da lista.
- [ ] O total de doações confirmadas bate com o anotado.
- [ ] `/saude` responde `{"ok":true,...,"banco":"ok"}`.
- [ ] A loja abre no celular em pé (a Patricia não vira o telefone).

Só depois de tudo marcado, e depois de a Patricia testar no
celular dela, é que o domínio `wxstore.online` aponta para a
loja nova. A loja antiga no Muse fica guardada como reserva.

## 5) O que NÃO dá para levar (limites honestos)

- **Senhas dos estúdios:** não dá para copiar. Todo mundo cria
  uma senha nova na loja nova.
- **Quem curtiu / quem jogou, um por um:** no banco novo, curtidas
  e plays recomeçam por aparelho. Só os totais são levados como
  registro, para comparar.
- **Histórico de versões antigas dos jogos:** só a versão atual
  de cada jogo é levada. As versões antigas ficam na loja antiga.
- **O endereço do Muse:** o link do Muse continua existindo, mas
  a loja nova terá o endereço do Render até o domínio
  `wxstore.online` apontar para ela.
