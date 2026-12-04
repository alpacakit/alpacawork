# App para desktop (protótipo)

O app para desktop abre a tela do alpacawork numa janela própria. Suas tarefas e dados continuam no servidor do alpacawork, como antes; o app só se conecta a esse servidor.

O normal é abrir a tela no navegador ([Abrir a tela](../../README.pt-BR.md#abrir-a-tela)). A tela do navegador também pode ser instalada como app, com “Instalar” no Chrome ou no Edge ou com “Adicionar ao Dock” no Safari ([Abrir a tela de novo](manage.md#abrir-a-tela-de-novo)). O app para desktop desta página é outro app.

## Situação atual

- Ainda não há instaladores. Você compila o app a partir do código-fonte do repositório e o inicia.
- A inicialização e a conexão só foram verificadas no Linux (x64). O uso no macOS e no Windows e a conexão a um servidor em outro PC não foram verificados.
- Com o `alpacawork` publicado (0.1.11 e anteriores), o app não consegue se conectar sozinho ao servidor local. Digite a URL do servidor (veja “Conectar” abaixo).

## Preparar

1. Instale o servidor. Instale o alpacawork como em [Instalar](../../README.pt-BR.md#instalar), até o `alpacawork setup`.
2. Instale as ferramentas de compilação: Node.js 24.16 ou posterior, pnpm, [rustup](https://rustup.rs/) e as bibliotecas do sistema que o Tauri usa. Os pacotes a instalar no Ubuntu ou no Debian estão no [README para desenvolvedores do app para desktop](../../apps/desktop/README.md#prerequisites) (em inglês).
3. Obtenha o repositório e instale as dependências na raiz.

   ```sh
   git clone https://github.com/alpacakit/alpacawork.git
   cd alpacawork
   pnpm install
   ```

## Iniciar

No Linux, compile o app na raiz do repositório e execute-o. A primeira compilação leva alguns minutos.

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

Depois disso, basta `./target/release/alpacawork-desktop` para iniciá-lo.

No macOS, siga as [instruções do pacote do app](../../apps/desktop/README.md#macos-app-bundle) (em inglês).

## Conectar

Quando não há URL salva, o app procura, ao iniciar, o servidor em execução neste PC. Se não encontrar nenhum, abre “Configurações de conexão”.

1. Descubra a URL do servidor ao qual se conectar. Para o servidor deste PC, execute isto num terminal e use a URL em `localUrl`.

   ```sh
   alpacawork workspace url
   ```

   Para se conectar a um servidor em outro PC, configure-o antes como em [Usar pelo celular](remote.md#usar-pelo-celular); depois execute o mesmo comando nesse PC e use a URL em `publicUrl` (fica vazia até essa configuração).
2. Digite-a em “URL do servidor” em “Configurações de conexão” e selecione “Salvar e conectar”. A URL deve começar com `http://` ou `https://` e não conter nome de usuário nem senha. A janela de configurações aparece no idioma do sistema operacional (em inglês, “Server URL” e “Save and connect”).
3. O app usa a URL salva também nas próximas inicializações.

Com um `alpacawork` que consegue se conectar sozinho, os passos 1 e 2 não são necessários. Se ao executar `alpacawork backend workspace url` num terminal aparecer uma URL, sua versão consegue (`unknown command 'url'` significa que não). O app usa o `alpacawork` do seu `PATH` ou de `~/.local/bin`.

## Depois de começar a usar

A tela é usada como no navegador. As diferenças são estas:

- Notificações: notificações push não chegam. Enquanto o app está aberto, as tarefas que esperam por você aparecem em “Aguardando revisão” na tela. Para saber delas quando estiver longe, configure [Receber notificações](remote.md#receber-notificações) no navegador ou no celular.
- Configurar o celular: abra “Configurações (engrenagem) → App e celular” na tela do navegador.
- Atualizações: atualize o alpacawork como em [Atualizar](manage.md#atualizar). Isso não atualiza o app em si; para atualizá-lo, atualize o repositório e compile de novo como em “Iniciar”.

## Se não conectar

- Você pode abrir “Configurações de conexão” a qualquer momento pelo menu do app, “alpacawork → Connection Settings…” (`Ctrl+,`).
- “Nenhum servidor local do alpacawork está ativo”: com o `alpacawork` publicado (0.1.11 e anteriores), aparece mesmo com o servidor rodando; digite a URL como em “Conectar”. Com uma versão que se conecta sozinha, inicie o servidor com `alpacawork start` e selecione “Usar servidor local”.
- A janela fica cinza e vazia: o app não alcança o servidor da URL salva. Abra “Configurações de conexão” pelo menu e digite a URL correta (para o servidor deste PC, a de `localUrl`). Com uma versão que se conecta sozinha, “Usar servidor local” também leva de volta ao servidor deste PC.
- “A URL foi salva. Reinicie o aplicativo para conectar.”: feche o app e inicie-o de novo.
- Se ainda não abrir, abra a tela no navegador. Para problemas do servidor, veja [Solução de problemas](troubleshooting.md).
