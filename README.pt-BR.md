<p align="center">
  <a href="README.md">English</a> · <a href="README.ja.md">日本語</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <b>Português (Brasil)</b>
</p>

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/wordmark-dark.png">
    <img src="docs/images/wordmark.png" alt="alpacawork" width="380">
  </picture>
</h1>

<h3 align="center">Use Claude Code, Codex e outros agentes compatíveis em um só chat.</h3>

<p align="center">
  Faça um pedido. Os agentes de IA do seu PC, como o Claude Code e o Codex, o dividem em tarefas e as rodam em paralelo.<br/>
  Você responde às perguntas da IA e revisa os resultados. Também pelo celular.
</p>

<p align="center">
  <a href="#instalar"><b>Instalar</b></a> ·
  <a href="#app-de-desktop"><b>App de desktop</b></a> ·
  <a href="docs/pt-BR/getting-started.md">Primeiros passos</a> ·
  <a href="docs/pt-BR/concept.md">Como funciona</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/alpacawork"><img alt="npm" src="https://img.shields.io/npm/v/alpacawork?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark-pt-BR.gif">
    <img src="docs/images/hero-pt-BR.gif" alt="Um pedido escrito em um só campo chega ao coordenador, que cria tarefas em três projetos (site, app, marketing) e atribui a cada uma uma IA como opus · high ou gpt-5 · high; uma tarefa faz uma pergunta, você responde e todas terminam" width="640">
  </picture>
</p>

## O que é o alpacawork?

O alpacawork reúne várias IAs para fazer o trabalho avançar. É uma ferramenta de orquestração de IA baseada em tarefas. Você coordena o Claude Code e o Codex que já usa em um único campo de chat.

É só fazer o pedido à IA que atende nesse chat, a coordenadora. Ela acompanha o andamento e repassa instruções às IAs responsáveis pelas tarefas. Assim, você pode delegar tanto a divisão das tarefas quanto as instruções detalhadas.

<p align="center">
  <img src="docs/images/demo-dark-pt-BR.gif" alt="Um diagrama ao lado do aplicativo mostra um pedido virar três propostas que Claude e Codex preparam em paralelo. As mudanças são pedidas no mesmo chat e chegam à IA responsável pela tarefa. Se uma IA atinge o limite de uso, outra retoma a partir do registro da tarefa. Uma conversa longa é compactada automaticamente e, se continuar crescendo, o trabalho segue em uma nova. Você escolhe uma opção para responder, confere o resultado no celular e desliza para a direita para concluir." width="800">
</p>

### Peça

- Use o mesmo campo de chat para fazer pedidos e mudanças em [vários projetos](docs/pt-BR/projects.md#criar-mais-projetos).
- [Diga como trabalhar](docs/pt-BR/concept.md#diga-como-prosseguir-com-palavras). Exemplo: “Faça três propostas com modelos diferentes”.
- Use o login de sempre, `CLAUDE.md`, as skills e o MCP. [Também funciona com Copilot e pi](docs/pt-BR/projects.md#as-ias-que-você-usa).
- Com mais duas skills, a IA pode [usar um navegador e apps do computador](docs/pt-BR/browser-and-desktop.md), por exemplo para conferir as telas que fez.

### O trabalho avança

- A [tarefa](docs/pt-BR/concept.md#o-trabalho-avança-por-tarefas-não-por-conversas) guarda o histórico e os resultados, mesmo se você trocar de IA ou chat.
- Se um erro ou limite de uso interromper o trabalho, [troque de IA e continue dali](docs/pt-BR/guide.md#tarefas-paradas).
- Conforme a conversa avança, [a precisão cai](https://arxiv.org/abs/2505.06120). A IA decide se compacta a conversa ou abre outra.

### Confira

- Quando precisa de uma decisão sua, a IA [pergunta com opções e uma recomendação](docs/pt-BR/guide.md#responder-a-perguntas).
- Perguntas e [relatórios](docs/pt-BR/guide.md#revisar-relatórios) podem incluir imagens ou vídeos para ajudar você a decidir.
- Peça, responda e confira pelo [celular](docs/pt-BR/remote.md#usar-pelo-celular). [Deslize](docs/pt-BR/guide.md#no-celular) para responder ou concluir.

## Instalar

Para instalar o app de desktop, vá para [App de desktop](#app-de-desktop).

Cole o texto abaixo no Claude Code ou no Codex do seu PC. A IA instala o alpacawork e informa a URL da tela de configuração inicial, que normalmente também abre no navegador.

```text
Baixe o guia abaixo, leia-o inteiro e siga as instruções para instalar o alpacawork neste PC.
https://raw.githubusercontent.com/alpacakit/alpacawork/main/skills/alpacawork/references/setup.md
```

Para instalar pela linha de comando, instale o [Node.js](https://nodejs.org/pt-br/download) 24.24 ou posterior e execute estas duas linhas no terminal, nesta ordem. A configuração inicial mostra o que vai preparar e começa quando você pressiona Enter. No Windows, leia antes [No Windows](docs/pt-BR/manage.md#no-windows).

```sh
npm install -g alpacawork
alpacawork setup
```

Os requisitos são macOS (Apple silicon), Linux (x64) ou Windows (x64, com o alpacawork 0.2.0 ou posterior). Depois de instalar, siga os [Primeiros passos](docs/pt-BR/getting-started.md) para fazer a sua primeira solicitação.

### App de desktop

O app de desktop abre o alpacawork em uma janela própria. Se o alpacawork ainda não estiver neste PC, o app o instala para você. Ele também pode se conectar ao alpacawork de outro PC.

1. Para rodar a IA neste PC, instale antes nele um agente de IA, como o Claude Code ou o Codex, e entre na sua conta pela CLI dele ([o que cada IA precisa](docs/pt-BR/projects.md#as-ias-que-você-usa)). O app instala o Node.js de que o alpacawork precisa.
   - Windows: instale o agente diretamente no Windows, não no WSL. Se toda a sua pasta de usuário for sincronizada (pelo OneDrive, por exemplo), o app não consegue instalar o alpacawork. Nesse caso, siga antes [Instalar](#instalar) e guarde os dados em uma pasta que não seja sincronizada.
2. Baixe o arquivo para o seu PC. Os links sempre baixam a versão mais recente.
   - Ubuntu ou Debian: apague antes da pasta de downloads qualquer arquivo anterior com o mesmo nome.

   | Seu PC | Download |
   |---|---|
   | Mac (Apple silicon) | [alpacawork-mac-arm64.dmg](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-mac-arm64.dmg) |
   | Windows (x64) | [alpacawork-win-x64.exe](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-win-x64.exe) |
   | Ubuntu ou Debian (x64) | [alpacawork-linux-amd64.deb](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-linux-amd64.deb) |

3. Instale o app e abra-o.
   - Mac: abra o arquivo baixado e, na janela que aparece, arraste o alpacawork para a pasta Applications (Aplicativos). Depois, abra o alpacawork nessa pasta.
   - Windows: execute o arquivo baixado. O app para Windows não é assinado, então pode aparecer **O Windows protegeu o computador**. Nesse caso, escolha **Mais informações** e depois **Executar assim mesmo**. Depois, abra o alpacawork pelo menu Iniciar.
   - Ubuntu ou Debian: com o arquivo na pasta de downloads, execute isto no terminal. Depois, abra o alpacawork pela lista de aplicativos.

     ```sh
     sudo apt install "$(xdg-user-dir DOWNLOAD)"/alpacawork-linux-amd64.deb
     ```

4. Se o alpacawork ainda não estiver neste PC, ao abrir o app aparece uma tela para escolher em qual PC a IA vai rodar.
   - Neste PC: escolha **Rodar a IA neste PC**. Quando a tela de configuração inicial abrir, continue em [Concluir a configuração](docs/pt-BR/getting-started.md#3-concluir-a-configuração), no guia de primeiros passos.
   - Em outro PC: siga [Rodar a IA em outro PC](docs/pt-BR/server.md) para preparar esse PC e se conectar a ele.

Para remover o alpacawork, o app ou as configurações dele, veja [Desinstalar](docs/pt-BR/manage.md#desinstalar).

### Abrir a tela

Para abrir a tela no navegador, peça assim no Claude Code ou no Codex (`$alpacawork` no Codex).

```text
/alpacawork abra a tela
```

No terminal, `alpacawork open` também abre a tela.

## Vale saber

- **É gratuito (licença MIT).** O uso de IA é cobrado de acordo com o plano que você já tem do Claude Code, do Codex ou de outro agente.
- **Roda no seu PC.** Mantenha o PC ligado e configure-o para não entrar em suspensão enquanto você usa o alpacawork.
- **Os agentes são executados sem parar para pedir aprovação para usar ferramentas.** O Claude Code usa `bypassPermissions` e o Codex usa `danger-full-access`. O OpenCode segue suas próprias permissões de ferramentas. Por padrão, permite muitas operações sem perguntar e recusa, durante a execução, as que exigem aprovação. Você pode escrever na [política do projeto](docs/pt-BR/projects.md#política-do-projeto) o que a IA deve evitar ou perguntar antes de fazer.
- **Tarefas, conversas e arquivos de resultado ficam no seu PC.** O alpacawork não os envia a nenhum servidor externo mantido pelos desenvolvedores. Suas instruções para a IA e o conteúdo que ela lê são enviados ao provedor da IA, como acontece quando você usa cada agente de IA diretamente ([mais sobre o tratamento dos dados](docs/pt-BR/manage.md#onde-ficam-os-dados-e-o-que-é-enviado-para-fora)).

## Documentação

- [Primeiros passos](docs/pt-BR/getting-started.md) — instalar, fazer uma solicitação e revisar o resultado
- [Início da documentação](docs/pt-BR/README.md) — como usar, configurações, solução de problemas e a lista de todas as páginas
- Reporte bugs nas [Issues](https://github.com/alpacakit/alpacawork/issues)
- Os anúncios de novas versões são publicados no X: [@codemafia0000](https://x.com/codemafia0000)

## Licença

[Licença MIT](LICENSE). A skill alpacawork-betterreport inclui [@resvg/resvg-wasm](https://www.npmjs.com/package/@resvg/resvg-wasm), sob a [Mozilla Public License 2.0](skills/alpacawork-betterreport/scripts/vendor/resvg-wasm/LICENSE).
