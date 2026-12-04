# App para desktop (protótipo)

O app para desktop abre a tela do alpacawork numa janela própria. Suas tarefas e dados continuam no servidor do alpacawork, como antes; o app se conecta a esse servidor.

O normal é abrir a tela no navegador ([Abrir a tela](../../README.pt-BR.md#abrir-a-tela)). A tela do navegador também pode ser instalada como app, com “Instalar” no Chrome ou no Edge ou com “Adicionar ao Dock” no Safari ([Abrir a tela de novo](manage.md#abrir-a-tela-de-novo)). O app para desktop desta página é outro app.

Esta página é para quem compila e usa o app para desktop. Como o app é feito e como desenvolvê-lo está no [README para desenvolvedores do app para desktop](../../apps/desktop/README.md) (em inglês).

## Dois protótipos

| | App só de conexão | App com servidor incluído |
|---|---|---|
| O que faz | Conecta-se a um servidor do alpacawork em execução | O mesmo e, além disso, prepara um servidor neste PC com “Preparar um servidor neste computador” |
| O que o PC onde você o usa precisa ter | Um servidor configurado com `alpacawork setup` (ou a URL de um servidor em outro PC) | Nada (nem Node.js nem npm) |
| Onde dá para compilar | Linux (x64), macOS | Linux (x64, glibc), macOS (Apple silicon) |
| O que a compilação gera | Um executável ou um .app do macOS | Um pacote Debian (.deb) no Linux e um .app no macOS |

## Situação atual

- Ainda não há instaladores. Você mesmo compila o app a partir do código-fonte do repositório.
- A inicialização e a conexão do app só de conexão só foram verificadas no Linux (x64). O uso no macOS e no Windows e a conexão a um servidor em outro PC não foram verificados.
- O pacote Debian para Linux x64 foi compilado e o app foi testado com um gerenciador de serviços de teste. A compilação e a execução do .app no macOS ainda precisam ser verificadas.
- Nenhum dos dois protótipos inclui Windows, downloads assinados ou atualização automática do app.
- Com o `alpacawork` publicado (0.1.11 e anteriores), o app não consegue se conectar sozinho ao servidor local. Digite a URL do servidor (veja “Conectar” abaixo).

## Preparar

Instale o seguinte no PC onde você compila. Mesmo para usar o app com servidor incluído em outro PC, a compilação é feita neste.

1. Instale as ferramentas de compilação: Node.js 24.16 ou posterior, pnpm, [rustup](https://rustup.rs/) e as bibliotecas do sistema que o Tauri usa. Os pacotes a instalar no Ubuntu ou no Debian estão no [README para desenvolvedores do app para desktop](../../apps/desktop/README.md#prerequisites) (em inglês).
2. Obtenha o repositório e instale as dependências na raiz.

   ```sh
   git clone https://github.com/alpacakit/alpacawork.git
   cd alpacawork
   pnpm install
   ```

3. Para o app só de conexão, instale o servidor no PC onde você o usa: instale o alpacawork como em [Instalar](../../README.pt-BR.md#instalar), até o `alpacawork setup`. O app com servidor incluído não precisa disso.

## Iniciar o app só de conexão

No Linux, compile o app na raiz do repositório e execute-o. A primeira compilação leva alguns minutos.

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

Depois disso, basta `./target/release/alpacawork-desktop` para iniciá-lo.

No macOS, siga as [instruções do pacote do app](../../apps/desktop/README.md#macos-app-bundle) (em inglês).

Depois que ele iniciar, siga para “Conectar” abaixo.

## Compilar e instalar o app com servidor incluído

Selecione o commit que contém este protótipo e execute isto na raiz do repositório. A compilação baixa dependências e o Node.js, então precisa de conexão com a rede.

```sh
pnpm --filter @alpacawork/desktop build:preview
```

O resultado fica aqui:

- Linux: um .deb em `target/release/bundle/deb/`. No PC onde você o usa, instale-o com `sudo apt install ./<nome do arquivo>.deb` e inicie o app pela sua lista de aplicativos.
- macOS: `target/release/bundle/macos/alpacawork.app`. Mova-o para a pasta Aplicativos e abra-o.

O app contém o servidor do alpacawork do mesmo commit que o código-fonte e o Node.js 24 oficial.

## Usar este computador (app com servidor incluído)

Quando não há conexão salva e nenhum servidor está em execução neste PC, o app abre “Configurações de conexão” ao iniciar. Selecione “Preparar um servidor neste computador”, e o app prepara o servidor deste PC e se conecta a ele:

- Se houver um servidor em execução, ele o usa como está.
- Se um servidor instalado antes estiver parado, ele o inicia.
- Se ainda não houver nenhum, ele instala para o seu usuário o Node.js incluído, o servidor e as skills gerenciadas, e inicia o servidor como serviço do usuário. Na primeira vez, isso pode levar alguns minutos.

O servidor instalado é o mesmo que se instala com `alpacawork setup` em [Instalar](../../README.pt-BR.md#instalar). Onde ficam os dados ([Onde ficam os dados e o que é enviado para fora](manage.md#onde-ficam-os-dados-e-o-que-é-enviado-para-fora)) e como o servidor inicia também não mudam. O servidor continua em execução depois que você fecha o app.

Se a preparação falhar, leia a mensagem na tela e selecione “Preparar um servidor neste computador” de novo; ela continua de onde parou. Para se conectar a um servidor em outro PC, digite a URL dele na mesma janela (veja “Conectar” abaixo).

O app não faz o seguinte:

- Instalar agentes de IA nem entrar neles. Instale o Claude Code, o Codex ou outro agente e entre nele por conta própria ([Antes de começar](getting-started.md#antes-de-começar)).
- Atualizar o servidor automaticamente nem substituir um servidor que já existe.

## Usar em outro PC

Para instalar o servidor em outro PC, os passos com npm de [Instalar](../../README.pt-BR.md#instalar) continuam valendo. Conecte-se ao servidor desse PC digitando a URL dele como em “Conectar” abaixo.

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
- Atualizações: atualize o alpacawork instalado com npm como em [Atualizar](manage.md#atualizar). Isso não atualiza o app em si; para atualizá-lo, atualize o repositório e compile de novo. Como atualizar um servidor instalado pelo app com servidor incluído não foi verificado.

## Se não conectar

- Você pode abrir “Configurações de conexão” a qualquer momento pelo menu do app, “alpacawork → Connection Settings…” (`Ctrl+,`).
- “Nenhum servidor local do alpacawork está ativo”: com o `alpacawork` publicado (0.1.11 e anteriores), aparece mesmo com o servidor rodando; digite a URL como em “Conectar”. Com uma versão que se conecta sozinha, inicie o servidor com `alpacawork start` e selecione “Usar servidor local”.
- A janela fica cinza e vazia: o app não alcança o servidor da URL salva. Abra “Configurações de conexão” pelo menu e digite a URL correta (para o servidor deste PC, a de `localUrl`). Com uma versão que se conecta sozinha, “Usar servidor local” também leva de volta ao servidor deste PC. No app com servidor incluído, esse botão se chama “Preparar um servidor neste computador”.
- Se o Node.js incluído não puder ser preparado, recompile o app ou insira a URL de um servidor.
- Se a preparação continuar falhando, consulte `~/.local/state/alpacawork/setup.log` (ou `$XDG_STATE_HOME/alpacawork/setup.log` quando definido). Se já existir uma skill do alpacawork, revise a configuração no terminal ou insira a URL de um servidor.
- “Outra preparação ainda está em andamento” (app com servidor incluído): aguarde a outra preparação terminar e tente novamente.
- “A conexão foi salva. Reinicie o aplicativo para conectar.”: feche o app e inicie-o de novo.
- Se ainda não abrir, abra a tela no navegador. Para problemas do servidor, veja [Solução de problemas](troubleshooting.md).
