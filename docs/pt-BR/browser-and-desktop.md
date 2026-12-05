# Deixar a IA usar um navegador e apps do computador

Sozinha, a IA do alpacawork não opera um navegador nem apps do computador. Com as duas skills abaixo, a IA pode ler páginas e telas de apps, clicar e digitar. Use-as quando quiser que a IA confira sozinha as telas que fez, ou que faça trabalho em um site ou em um app por você.

| Skill | O que faz | De onde vem |
|---|---|---|
| agent-browser | Abre páginas em um navegador, lê, clica, digita e tira capturas de tela | [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser) (npm: [agent-browser](https://www.npmjs.com/package/agent-browser)) |
| agent-desktop | Lê as telas dos apps do seu PC, clica e digita | [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop) (npm: [agent-desktop](https://www.npmjs.com/package/agent-desktop)) |

As duas são publicadas pela Vercel Labs sob a licença Apache-2.0. Elas não fazem parte do alpacawork.

## Instalar

Marque-as na terceira etapa da tela de configuração e pressione “Instalar (número) skills”, ou pressione “Instalar” depois em Configurações → Habilidades recomendadas. Na configuração, nenhuma vem marcada.

A instalação faz o seguinte, nesta ordem.

1. Instala o comando: `npm install --global agent-browser` (ou `agent-desktop`)
2. Só para o agent-browser, baixa o navegador que ele usa (Chrome for Testing) em `~/.agent-browser/browsers`: `agent-browser install`
3. Coloca a skill em `~/.agents/skills`, com um link em `~/.claude/skills` quando o Claude Code está presente

A tela mostra “Instalada” quando a skill e o comando estão presentes. “Atualizar” em Configurações → Habilidades recomendadas também atualiza o comando.

Para instalar em um terminal:

```sh
npm install --global agent-browser
agent-browser install
npx skills add vercel-labs/agent-browser -g

npm install --global agent-desktop
npx skills add https://github.com/vercel-labs/agent-desktop --skill agent-desktop -g
```

## Antes de usar

- **agent-desktop no Mac:** precisa da permissão de “Acessibilidade” em “Ajustes do Sistema → Privacidade e Segurança”, e também de “Gravação de Tela” para tirar capturas. A permissão vai para o app que iniciou o agent-desktop; por isso, em vez de usar um terminal, peça no campo de entrada do alpacawork “Mostre o guia de permissões do agent-desktop” e conceda como o guia que abrir indicar.
- **agent-desktop no Linux:** só funciona enquanto você está com a sessão da área de trabalho aberta. Se `supported_surfaces` em `agent-desktop status` estiver vazio, ele não consegue ler as telas dos apps.
- **Se o navegador do agent-browser não abrir no Linux:** `agent-browser install --with-deps` instala também as bibliotecas do sistema de que o navegador precisa (usa sudo). `agent-browser doctor` mostra a causa.
- Não foram testadas no Windows (WSL2).

## Cuidados

- A IA do alpacawork age sem pedir permissão enquanto trabalha. Escreva na [política do projeto](projects.md#política-do-projeto) o que ela não deve fazer em um navegador ou app (comprar, enviar, apagar etc.).
- O agent-browser abre um navegador separado do seu Chrome de sempre, sem os seus logins. Mas, se você pedir à IA que use um perfil do Chrome (`--profile`), ela consegue entrar em todos os sites em que esse perfil está logado.
- O agent-desktop lê o que os apps mostram na sua tela. Conteúdo privado na tela pode ser enviado ao provedor da sua IA e ficar nos arquivos da tarefa.
- As capturas e o que foi lido ficam nos arquivos da tarefa e nos registros da conversa.

## Remover

Desinstalar o alpacawork não remove estas duas. Execute o seguinte em um terminal.

```sh
npm uninstall --global agent-browser agent-desktop
rm -rf ~/.agents/skills/agent-browser ~/.agents/skills/agent-desktop
rm -f ~/.claude/skills/agent-browser ~/.claude/skills/agent-desktop
rm -rf ~/.agent-browser ~/.agent-desktop   # o navegador baixado e as configurações e o estado que as ferramentas deixaram
```

Se você concedeu Acessibilidade ou Gravação de Tela no Mac, remova-as de cada lista em Ajustes do Sistema.
