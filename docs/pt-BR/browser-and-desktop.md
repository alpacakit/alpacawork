# Deixar a IA usar um navegador e apps do computador

Sozinha, a IA do alpacawork não opera um navegador nem apps do computador. Com as duas skills abaixo, a IA pode ler páginas e telas de apps, clicar e digitar. Use-as quando quiser que a IA confira sozinha as telas que fez, ou que faça trabalho em um site ou em um app por você.

| Skill | O que faz | De onde vem |
|---|---|---|
| agent-browser | Abre páginas em um navegador, lê, clica, digita e tira capturas de tela | [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser) (npm: [agent-browser](https://www.npmjs.com/package/agent-browser)) |
| agent-desktop | Lê as telas dos apps do seu PC, clica e digita | [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop) (npm: [agent-desktop](https://www.npmjs.com/package/agent-desktop)) |

As duas são publicadas pela Vercel Labs sob a licença Apache-2.0. Elas não fazem parte do alpacawork.

## Instalar

Marque-as na terceira etapa da tela de configuração e pressione “Instalar (número) skills”, ou pressione “Instalar” depois em Configurações → Skills recomendadas. Na configuração, nenhuma vem marcada.

A instalação faz o mesmo que executar o seguinte em um terminal, nesta ordem. A skill é colocada em `~/.agents/skills`, com um link em `~/.claude/skills` quando o Claude Code está presente.

```sh
npm install --global agent-browser
npx skills add vercel-labs/agent-browser -g

npm install --global agent-desktop
npx skills add https://github.com/vercel-labs/agent-desktop --skill agent-desktop -g
```

Uma skill conta como instalada quando a skill e o comando dela estão presentes. “Atualizar” em Configurações → Skills recomendadas também atualiza o comando. A data da versão mais recente em Configurações é a da skill: se só o comando tiver uma versão nova, execute `npm install --global agent-browser` (ou `agent-desktop`) em um terminal.

## Antes de usar

- **O navegador que o agent-browser usa:** o Chrome que já está no PC. Se não houver, instale o Chrome. Exceto no Ubuntu 23.10 e posteriores, você também pode executar `agent-browser install` em um terminal para baixar um navegador próprio (Chrome for Testing) em `~/.agent-browser/browsers`. O navegador baixado é usado antes do Chrome do PC e, no Ubuntu 23.10 e posteriores, pode não abrir por uma restrição do sistema. Se o navegador não abrir, `agent-browser doctor` mostra o motivo.
- **agent-desktop no Mac:** precisa da permissão de “Acessibilidade” em “Ajustes do Sistema → Privacidade e Segurança”, e também de “Gravação de Tela” para tirar capturas. A permissão vai para o app que iniciou o agent-desktop; por isso, em vez de usar um terminal, peça no campo de entrada do alpacawork “Mostre o guia de permissões do agent-desktop” e conceda como o guia que abrir indicar.
- **agent-desktop no Linux:** só funciona enquanto você está com a sessão da área de trabalho aberta. Se `supported_surfaces` em `agent-desktop status` estiver vazio, ele não consegue ler as telas dos apps.
- Não foram testadas no Windows.

## Pedir à IA

Depois de instalar, peça como de costume. A IA usa uma skill quando o trabalho precisa de um navegador ou de um app. Para garantir que ela use, escreva isso no pedido, por exemplo “Abra no navegador e confira”.

## Cuidados

- A IA do alpacawork age sem pedir permissão enquanto trabalha. Escreva na [política do projeto](projects.md#política-do-projeto) o que ela não deve fazer em um navegador ou app (comprar, enviar, apagar etc.).
- O agent-browser abre o Chrome do PC com um perfil separado e vazio, então não usa os seus logins. Mas, se você pedir à IA que use um perfil do Chrome (`--profile`), ela consegue entrar em todos os sites em que esse perfil está logado.
- O agent-desktop lê o que os apps abertos mostram.
- As capturas e o que foi lido são enviados ao provedor da sua IA e ficam nos arquivos da tarefa e nos registros da conversa, inclusive conteúdo privado.

## Remover

Desinstalar o alpacawork não remove estas duas. Para remover só a skill, abra os detalhes dela em Configurações → Skills recomendadas e clique em “Remover”. Para remover também o comando, execute as linhas dela em um terminal.

```sh
# agent-browser
npm uninstall --global agent-browser
rm -rf ~/.agents/skills/agent-browser
rm -f ~/.claude/skills/agent-browser

# agent-desktop
npm uninstall --global agent-desktop
rm -rf ~/.agents/skills/agent-desktop
rm -f ~/.claude/skills/agent-desktop
```

No Windows, execute as linhas dela no PowerShell. Se você instalou o alpacawork com o app de desktop, execute antes a linha do PowerShell em [Parar e iniciar](manage.md#parar-e-iniciar). Pule as linhas que falharem porque algo não foi encontrado ou reconhecido.

```powershell
# agent-browser
npm.cmd uninstall --global agent-browser
(Get-Item "$env:USERPROFILE\.claude\skills\agent-browser").Delete()
Remove-Item -Recurse -Force "$env:USERPROFILE\.agents\skills\agent-browser"

# agent-desktop
npm.cmd uninstall --global agent-desktop
(Get-Item "$env:USERPROFILE\.claude\skills\agent-desktop").Delete()
Remove-Item -Recurse -Force "$env:USERPROFILE\.agents\skills\agent-desktop"
```

Para remover também o navegador baixado e as configurações e o estado que o comando deixou, execute `rm -rf ~/.agent-browser` ou `rm -rf ~/.agent-desktop`. No Windows, execute `Remove-Item -Recurse -Force "$env:USERPROFILE\.agent-browser"` ou `Remove-Item -Recurse -Force "$env:USERPROFILE\.agent-desktop"`.

Se você concedeu Acessibilidade ou Gravação de Tela no Mac, remova-as de cada lista em Ajustes do Sistema.
