# WX Store — Histórico de atualizações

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

