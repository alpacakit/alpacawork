# App para desktop (protótipo)

O app para desktop abre a tela do alpacawork numa janela própria. Suas tarefas e dados continuam no servidor do alpacawork, como antes; o app se conecta a esse servidor.

O normal é abrir a tela no navegador ([Abrir a tela](../../README.pt-BR.md#abrir-a-tela)). A tela do navegador também pode ser instalada como app, com “Instalar” no Chrome ou no Edge ou com “Adicionar ao Dock” no Safari ([Abrir a tela de novo](manage.md#abrir-a-tela-de-novo)). O app para desktop desta página é outro app.

Esta página é para quem compila e usa o app para desktop. Como o app é feito e como desenvolvê-lo está no [README para desenvolvedores do app para desktop](../../apps/desktop/README.md) (em inglês).

## Dois protótipos

| | App só de conexão | App com servidor incluído |
|---|---|---|
| O que faz | Conecta-se a um servidor do alpacawork em execução | O mesmo e, além disso, prepara um servidor neste PC com “Preparar um servidor neste computador” |
| O que o PC onde você o usa precisa ter | Um servidor configurado com `alpacawork setup` (no Windows, dentro do Ubuntu no WSL2), ou a URL de um servidor em outro PC | Nada (nem Node.js nem npm) |
| Onde dá para compilar | Linux (x64), macOS, Windows 11 (x64) | Linux (x64, glibc), macOS (Apple silicon) |
| O que a compilação gera | Um executável no Linux, um .app no macOS ou um instalador NSIS (.exe) no Windows | Um pacote Debian (.deb) no Linux e um .app no macOS |

## Situação atual

- Ainda não há instaladores distribuídos. Você mesmo compila o app a partir do código-fonte do repositório.
- A inicialização e a conexão do app só de conexão só foram verificadas no Linux (x64). O uso no macOS e no Windows (compilação do instalador NSIS, inicialização pelo menu Iniciar, conexão a um servidor no WSL2 e uso diário) e a conexão a um servidor em outro PC não foram verificados em máquinas reais.
- O pacote Debian para Linux x64 foi compilado e o app foi testado com um gerenciador de serviços de teste. A compilação e a execução do .app no macOS ainda precisam ser verificadas. O app com servidor incluído não cobre o Windows.
- Nenhum dos dois protótipos inclui downloads assinados ou atualização automática do app.

## Preparar

Instale o seguinte no PC onde você compila. Mesmo para usar o app com servidor incluído em outro PC, a compilação é feita neste.

1. Instale as ferramentas de compilação: Git, Node.js 24.16 ou posterior, pnpm, [rustup](https://rustup.rs/) e as ferramentas do sistema que o Tauri usa ([pré-requisitos do Tauri](https://v2.tauri.app/start/prerequisites/)).
   - No Ubuntu ou no Debian, instale os pacotes indicados no [README para desenvolvedores do app para desktop](../../apps/desktop/README.md#prerequisites) (em inglês).
   - No Windows 11 (x64), instale Git, Node.js, pnpm, rustup e Microsoft C++ Build Tools (Visual Studio Build Tools com a carga de trabalho «Desenvolvimento para desktop com C++») no Windows. O Microsoft Edge WebView2 já vem instalado no Windows 11; se faltar, instale o WebView2 Runtime.
2. Obtenha o repositório no branch do protótipo (`desktop-tauri-window-and-connection`, já que o app para desktop ainda não está em `main`) e instale as dependências na raiz (no Windows, execute no PowerShell).

   ```sh
   git clone --branch desktop-tauri-window-and-connection https://github.com/alpacakit/alpacawork.git alpacawork-source
   cd alpacawork-source
   ```

   No Windows, instale as dependências de compilação do aplicativo no PowerShell com este comando.

   ```powershell
   pnpm --filter @alpacawork/desktop install --frozen-lockfile --os=win32 --cpu=x64
   ```

   No Linux e no macOS, execute `pnpm install` na raiz do repositório.

3. Para o app só de conexão, prepare o servidor no PC onde você o usa. Se você já puder usar um servidor em outro PC, pule este passo. O app com servidor incluído não precisa disso (apenas Linux e macOS).
   - No Linux ou no macOS, instale o alpacawork como em [Instalar](../../README.pt-BR.md#instalar), até o `alpacawork setup`.
   - No Windows, o servidor roda dentro do Ubuntu no WSL2, não no próprio Windows. Se o alpacawork já estiver instalado e em execução no Ubuntu, pule este passo e não o reinstale.
     - **Se você ainda não tiver o Ubuntu no WSL2 (PowerShell como administrador):** execute `wsl --install -d Ubuntu`, reinicie o Windows se necessário e crie seu usuário do Ubuntu ao abri-lo pela primeira vez (veja o [guia oficial de instalação do WSL da Microsoft](https://learn.microsoft.com/windows/wsl/install)). Se o Ubuntu já estiver instalado, pule essa etapa.
     - **Instale o Node.js dentro do Ubuntu (Ubuntu no WSL2):** um Ubuntu recém-instalado não vem com Node.js nem npm. Instale o Node.js 24.16 ou posterior dentro do Ubuntu de uma forma que permita executar `npm install -g` sem `sudo` (por exemplo, com um gerenciador de versões como `nvm`, `fnm` ou `mise`; veja o [guia oficial de download do Node.js para Linux](https://nodejs.org/en/download)). Depois execute `node -v` e `command -v node npm` no Ubuntu para confirmar que a versão é 24.16 ou posterior e que os caminhos estão dentro do Ubuntu (não começando por `/mnt/`, que aponta para o Windows).
     - **Instale e configure o servidor (Ubuntu no WSL2):** siga [No Windows](manage.md#no-windows) e [Instalar](../../README.pt-BR.md#instalar) dentro do Ubuntu até concluir `npm install -g alpacawork` e `alpacawork setup`. Um agente de IA não é obrigatório para o `alpacawork setup`, mas antes de pedir trabalho você precisa instalar e entrar em um comando de IA compatível dentro do Ubuntu ([Antes de começar](getting-started.md#antes-de-começar)). Quando o `alpacawork setup` terminar, guarde a URL exibida e use-a para conectar o app para desktop em “Conectar” abaixo (em vez de abri-la no navegador do Windows).

## Iniciar o app só de conexão

No Linux, compile o app na raiz do repositório e execute-o. A primeira compilação leva alguns minutos.

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

Depois disso, basta `./target/release/alpacawork-desktop` para iniciá-lo.

No macOS, siga as [instruções do pacote do app](../../apps/desktop/README.md#macos-app-bundle) (em inglês).

No Windows 11 (x64), compile e inicie o app no Windows, e execute o servidor dentro do Ubuntu no WSL2:

1. **No Windows (PowerShell):** na raiz do repositório, compile o instalador NSIS. A primeira compilação leva alguns minutos.

   ```powershell
   pnpm --filter @alpacawork/desktop tauri build --bundles nsis
   ```

   Isso cria um instalador NSIS (`*-setup.exe`) em `target/release/bundle/nsis/`. Execute-o para instalar o app e depois abra o **alpacawork** pelo menu Iniciar.
2. **No Ubuntu (WSL2):** abra o Ubuntu pelo menu Iniciar e mantenha uma janela do Ubuntu aberta enquanto usar o alpacawork. Se o alpacawork já estiver instalado, não o reinstale; verifique se o servidor está em execução com `alpacawork status` e execute `alpacawork start` se estiver parado. Use a URL exibida pelo `alpacawork setup`, ou execute `alpacawork workspace url` no Ubuntu e anote a URL em `localUrl` (por exemplo, `http://127.0.0.1:43127/`).

Depois que o app iniciar, siga para “Conectar” abaixo.

## Compilar e instalar o app com servidor incluído

Este protótipo é apenas para Linux (x64, glibc) e macOS (Apple silicon); o Windows não é suportado.

Selecione o commit que contém este protótipo e execute isto na raiz do repositório. A compilação baixa dependências e o Node.js, então precisa de conexão com a rede.

```sh
pnpm --filter @alpacawork/desktop build:preview
```

O resultado fica aqui:

- Linux: um .deb em `target/release/bundle/deb/`. No PC onde você o usa, instale-o com `sudo apt install ./<nome do arquivo>.deb` e inicie o app pela sua lista de aplicativos.
- macOS: `target/release/bundle/macos/alpacawork.app`. Mova-o para a pasta Aplicativos e abra-o.

O app contém o servidor do alpacawork do mesmo commit que o código-fonte e o Node.js 24 oficial.

## Usar este computador (app com servidor incluído)

Ao abrir o app pela primeira vez, as «Configurações de conexão» abrem se este computador ainda não tiver um servidor instalado. Você também pode abri-las na tela de espera. Selecione «Preparar um servidor neste computador» e clique em «Preparar e conectar»:

- Se houver um servidor em execução, ele o usa como está.
- Se um servidor instalado antes estiver parado, ele o inicia.
- Se ainda não houver nenhum, ele instala para o seu usuário o Node.js incluído, o servidor e as skills gerenciadas, e inicia o servidor como serviço do usuário. Na primeira vez, isso pode levar alguns minutos.

O servidor instalado é o mesmo que se instala com `alpacawork setup` em [Instalar](../../README.pt-BR.md#instalar). Onde ficam os dados ([Onde ficam os dados e o que é enviado para fora](manage.md#onde-ficam-os-dados-e-o-que-é-enviado-para-fora)) e como o servidor inicia também não mudam. O servidor continua em execução depois que você fecha o app.

Se a preparação falhar, leia a mensagem na tela e clique em “Preparar e conectar” de novo; ela continua de onde parou. Para se conectar a um servidor em outro PC, digite a URL dele na mesma janela (veja “Conectar” abaixo).

O app não faz o seguinte:

- Instalar agentes de IA nem entrar neles. Instale o Claude Code, o Codex ou outro agente e entre nele por conta própria ([Antes de começar](getting-started.md#antes-de-começar)).
- Atualizar o servidor automaticamente nem substituir um servidor que já existe.

## Usar em outro PC

Para instalar o servidor em outro PC, os passos com npm de [Instalar](../../README.pt-BR.md#instalar) continuam valendo. Conecte-se ao servidor desse PC digitando a URL dele como em “Conectar” abaixo.

## Conectar

No Linux ou no macOS, quando não há uma URL salva, o app procura o servidor em execução neste computador. No Windows, o servidor roda dentro do Ubuntu no WSL2, então «Conectar automaticamente a este computador» não é exibida; ao abrir o app pela primeira vez, «Configurações de conexão» é aberta para você digitar a URL obtida no Ubuntu em «Usar uma URL de servidor». Se não conseguir se conectar ao iniciar, continua tentando. Selecione “Tentar agora” para verificar de imediato ou “Configurações de conexão” para alterar o endereço.

1. Descubra a URL do servidor ao qual se conectar. Para o servidor deste PC, execute isto num terminal (no Windows, dentro do Ubuntu no WSL2) e use a URL em `localUrl`.

   ```sh
   alpacawork workspace url
   ```

   Para se conectar a um servidor em outro PC, configure-o antes como em [Usar pelo celular](remote.md#usar-pelo-celular); depois execute o mesmo comando nesse PC e use a URL em `publicUrl` (fica vazia até essa configuração).
2. Em “Configurações de conexão”, selecione “Usar uma URL de servidor”, digite o endereço e clique em “Salvar e conectar”. A URL deve começar com `http://` ou `https://` e não conter nome de usuário nem senha. A janela de configurações aparece no idioma do sistema operacional (em inglês, “Use a server URL” e “Save and connect”).
3. O app usa a URL salva também nas próximas inicializações.

A conexão automática (Linux e macOS) encontra o mesmo espaço de trabalho se a porta mudar. Se houver risco de perder alterações não salvas, o app pede confirmação antes de mudar de conexão. Uma URL digitada manualmente (inclusive no Windows) continua valendo até você alterá-la.

## Depois de começar a usar

A tela é usada como no navegador. As diferenças são estas:

- Notificações: notificações push não chegam. Enquanto o app está aberto, as tarefas que esperam por você aparecem em “Aguardando revisão” na tela. Para saber delas quando estiver longe, configure [Receber notificações](remote.md#receber-notificações) no navegador ou no celular.
- Configurar o celular: abra “Configurações (engrenagem) → App e celular” na tela do navegador.
- Atualizações: atualize o alpacawork instalado com npm como em [Atualizar](manage.md#atualizar). Isso não atualiza o app em si; para atualizá-lo, atualize o repositório e compile de novo. Como atualizar um servidor instalado pelo app com servidor incluído não foi verificado.
- Para recarregar, escolha “alpacawork → Reload” ou pressione ⌘R no macOS ou Ctrl+R no Linux e no Windows. Se houver risco de perder alterações não salvas, o app pede confirmação.

## Se não conectar

- Você pode abrir “Configurações de conexão” a qualquer momento pelo menu do app, “alpacawork → Connection Settings…” (`Ctrl+,`).
- No Windows (WSL2), se o servidor parou (por exemplo, depois de reiniciar o Windows ou fechar todas as janelas do Ubuntu): abra o Ubuntu pelo menu Iniciar e mantenha uma janela do Ubuntu aberta. Se continuar sem conectar, execute `alpacawork start` no Ubuntu. A tela de espera tenta novamente de forma automática, ou clique em “Tentar agora” (`Ctrl+R`).
- No Windows (WSL2), se a porta do servidor mudou: execute `alpacawork workspace url` no Ubuntu e compare `localUrl` com a URL mostrada atualmente em “Configurações de conexão” (pela tela de espera ou por “alpacawork → Connection Settings…”, `Ctrl+,`). Se forem diferentes, digite a nova URL e clique em “Salvar e conectar”.
- No Linux ou no macOS, se aparecer “Nenhum servidor local do alpacawork está ativo”, inicie o servidor com `alpacawork start` e selecione “Conectar automaticamente a este computador” ou insira a URL.
- Se “Aguardando o servidor” continuar na tela, verifique se o servidor está em execução. Para corrigir uma URL salva, abra “Configurações de conexão”. No Linux ou no macOS, para voltar ao servidor deste computador, selecione “Conectar automaticamente a este computador” e clique em “Salvar e conectar” (no Windows, insira a URL obtida no Ubuntu).
- Se o Node.js incluído não puder ser preparado, recompile o app ou insira a URL de um servidor.
- Se a preparação falhar, consulte o erro mais recente em `~/.local/share/alpacawork/desktop-setup/last-error.log`. Se já existir uma skill do alpacawork, revise a configuração no terminal ou insira a URL de um servidor.
- “Outra preparação ainda está em andamento” (app com servidor incluído): aguarde a outra preparação terminar e tente novamente.
- “A conexão foi salva. Reinicie o aplicativo para conectar.”: feche o app e inicie-o de novo.
- Se ainda não abrir, abra a tela no navegador. Para problemas do servidor, veja [Solução de problemas](troubleshooting.md).
