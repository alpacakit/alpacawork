# Abrir de novo, parar e atualizar

## Abrir a tela de novo

A URL da tela (no formato `http://127.0.0.1:43127/`) não muda, mesmo que você feche o navegador ou reinicie o PC. Salve-a nos favoritos.

Se esqueceu a URL, execute `alpacawork open` no terminal, e a tela abre no navegador. Onde não é possível abrir um navegador, como em um PC acessado por SSH, aparecem a URL e o jeito de abri-la.

## No Windows

No Windows, é preciso o alpacawork 0.2.0 ou posterior. Instale o alpacawork, o Node.js e os agentes de IA diretamente no Windows. O WSL não é usado.

- Use um terminal que não tenha sido aberto como administrador.
- Deixe a pasta de dados em uma unidade NTFS local, fora de pastas sincronizadas como o OneDrive. O local inicial, `alpacawork` na sua pasta de usuário, serve, a menos que essa pasta inteira seja sincronizada.
- Se o PowerShell disser que a execução de scripts foi desabilitada, digite `npm.cmd` no lugar de `npm` e `alpacawork.cmd` no lugar de `alpacawork`.
- O alpacawork só roda enquanto você está conectado ao Windows. Ele continua rodando com a tela bloqueada e para quando você sai da conta.

Nesta documentação, `~` é a sua pasta de usuário (`%USERPROFILE%`).

## Se você instalou em um PC acessado por SSH

A URL desse PC não abre no navegador da sua máquina. Peça à IA desse PC “Deixe o alpacawork pronto para usar em outros dispositivos” e abra a URL `https://` que ela informar.

## Parar e iniciar

O alpacawork inicia sozinho quando você faz login no PC. Para controlar por conta própria, execute no terminal:

| O que fazer | Comando |
| --- | --- |
| Parar | `alpacawork stop` |
| Iniciar depois de parar | `alpacawork start` |
| Reiniciar | `alpacawork restart` |
| Ver se está rodando | `alpacawork status` |

Se você instalou o alpacawork com **Rodar a IA neste PC** no app de desktop, execute antes isto no mesmo terminal. Sem isso, o `alpacawork` não é encontrado.

```sh
export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
```

No Windows, execute isto no PowerShell e digite `alpacawork.cmd` no lugar de `alpacawork`.

```powershell
$env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
```

Parar o servidor não para o trabalho das IAs em atividade. Para parar o trabalho, [pare](guide.md#adiar-e-parar) a tarefa.

## Atualizar

Quando sai uma nova versão, aparece uma marca no ícone de menu ao lado do nome do projeto, no canto superior esquerdo, e em “Configurações” dentro do menu. Abra “Configurações”, pressione “Atualizar” e, na tela de confirmação, pressione “Atualizar” de novo. Quando terminar e aparecer “Recarregar”, pressione.

- As IAs em atividade continuam sem parar. Não é possível voltar à versão anterior.
- Nas versões em que aparece “Copiar a instrução de parada” no lugar de “Atualizar”, a atualização é feita depois que as IAs em atividade param. Envie no campo de mensagem a instrução copiada, atualize quando as IAs pararem e, depois, peça: “Retome o trabalho que estava pausado”.
- Se não avançar, pressione o botão do aviso que aparece no alto das configurações (“Tentar novamente”, “Continuar” e outros). Se mesmo assim não avançar, peça ajuda à IA.

Sem usar a tela, execute `alpacawork deploy npm:alpacawork`. Só `npm install -g alpacawork` não atualiza o alpacawork que está rodando.

## Desinstalar

Em um PC em que você usa o app do alpacawork, desinstale pelo app. Em um PC em que você não usa o app, [desinstale pelo terminal](#se-você-não-usa-o-app).

### Desinstalar pelo app

1. No app, clique em “Desinstalar…” em “Configurações → Geral” → “Outros”. No Windows, você também pode começar por **Configurações → Aplicativos → Aplicativos instalados**.
2. Se também não precisa das tarefas e conversas, marque “Excluir também as tarefas, as conversas e os arquivos que a IA criou”. A exclusão não pode ser desfeita.
3. Clique em “Desinstalar”. Se uma IA estiver trabalhando, escolha entre parar o trabalho e continuar, ou cancelar.

| Item | Depois de desinstalar |
|---|---|
| O app, as configurações dele e o programa que executa a IA (o servidor) | São removidos |
| As tarefas, as conversas e os arquivos que a IA criou (a pasta de dados) | São excluídos só se você marcou a caixa. Se você não escolheu outro lugar, é a pasta `alpacawork` na sua pasta de usuário. Se a mantiver, poderá continuar de onde parou ao instalar de novo. Se depois não precisar mais dela, mova a pasta para o Lixo |
| Arquivos fora da pasta de dados, como as suas próprias pastas em que a IA trabalhou | São mantidos |
| O Claude Code e outros agentes de IA, e as ferramentas que operam o navegador ou os apps do PC | São mantidos. Se você instalou as ferramentas, pode [removê-las separadamente](browser-and-desktop.md#remover) |

- Se a confirmação disser que o programa que executa a IA será mantido, esse programa (o servidor) foi instalado separadamente do app. Depois de remover o app, [desinstale o servidor pelo terminal](#se-você-não-usa-o-app).
- Se o app era usado só para se conectar a outro PC, aquele PC não é afetado.

### Se você removeu só o app primeiro

Se você moveu o app para o Lixo no Mac, ou o removeu com `apt` no Linux, o servidor fica. Em cerca de um minuto, o navegador abre e pergunta se quer desinstalar também o restante. Clique em “Desinstalar”. Depois que “Quase concluído” aparecer, os arquivos restantes costumam ser removidos em alguns segundos. Terminou quando a sua pasta de usuário não tem nenhuma pasta `.alpacawork`. Essa pasta fica oculta: para vê-la, pressione Command + Shift + ponto no Mac ou, em geral, Ctrl + H no Linux. Se ela ainda estiver lá depois de um minuto, [instale o app de novo](../../README.pt-BR.md#app-de-desktop) e desinstale por ele.

Se o navegador não abriu, ou se você fechou a página sem responder, reinicie o PC e a pergunta aparecerá de novo. Se você escolheu “Não desinstalar” e depois quer remover, ou se a pergunta não aparece nem depois de reiniciar, também instale o app de novo e desinstale por ele.

### Se a desinstalação pelo app continuar falhando

Se “Não foi possível concluir a desinstalação” continuar aparecendo, siga estes passos na ordem. Se você escolheu “Remover só o aplicativo” e agora quer remover também o servidor, faça só o passo 2.

1. Reinicie o PC e desinstale de novo pelo app.
2. Se não funcionar, feche o app e execute estas duas linhas no terminal. No Mac, o app Terminal fica na pasta Utilitários, dentro de Aplicativos.

   ```sh
   export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
   alpacawork uninstall --delete-app-leftovers
   ```

   No Windows, abra o PowerShell pelo menu Iniciar e execute estas duas linhas no lugar.

   ```powershell
   $env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
   alpacawork.cmd uninstall --delete-app-leftovers
   ```

   Quando aparecer a lista do que será removido, pressione Enter para remover ou `Ctrl-C` para cancelar. Para excluir também os dados, acrescente `--delete-data` ao final da segunda linha.
3. Quando aparecer “O alpacawork foi removido deste PC” (se também excluiu os dados, “O alpacawork e seus dados foram removidos deste PC”), remova o app. No Mac, mova para o Lixo o `alpacawork.app`, que fica na pasta Aplicativos. No Linux, execute `sudo apt remove alpacawork-desktop`. No Windows, use **Aplicativos instalados**.

Se, no passo 2, o `alpacawork` não for encontrado ou reconhecido, o servidor não está instalado. Siga para o passo 3 e, no fim, exclua a pasta `.alpacawork` da sua pasta de usuário. A pasta `alpacawork`, sem o ponto inicial, é a pasta de dados.

Se parar ao excluir a pasta de dados, desinstale sem marcar a caixa ou sem `--delete-data` e depois mova essa pasta para o Lixo. Se ainda assim não conseguir desinstalar, avise em [Issues](https://github.com/alpacakit/alpacawork/issues) e inclua o texto que apareceu.

### Se você não usa o app

Se o servidor foi instalado pelo Claude Code, pelo Codex ou pelo terminal, desinstale-o pelo terminal.

1. Execute isto no terminal. Quando aparecer a lista do que será removido, pressione Enter. Para excluir também a pasta de dados (as tarefas, as conversas e os arquivos que a IA criou), acrescente `--delete-data` ao final.

   ```sh
   alpacawork uninstall
   ```

2. Quando aparecer “O alpacawork foi removido deste PC” (se também excluiu os dados, “O alpacawork e seus dados foram removidos deste PC”), execute isto. Se executar antes de ver esse texto, talvez não consiga repetir o passo 1.

   ```sh
   npm uninstall -g alpacawork
   ```

Enquanto uma IA está trabalhando, o passo 1 para sem remover nada. Espere terminar ou [pare a tarefa](guide.md#adiar-e-parar).

Você também pode pedir “Desinstale o alpacawork” ao Claude Code ou ao Codex aberto no terminal.

## Fazer uma cópia de segurança dos dados

1. Confira se não há nada em “Em andamento” na lista de tarefas.
2. Execute `alpacawork stop` no terminal ([Parar e iniciar](#parar-e-iniciar)).
3. Copie a pasta de dados inteira para uma pasta nova. Se você escolheu outra pasta na configuração, coloque o local dela no lugar do que está no comando.

   - Mac e Linux: `cp -a ~/alpacawork "<destino>"`
   - Windows (PowerShell): `robocopy "$env:USERPROFILE\alpacawork" "<destino>" /E`

4. Confira se a cópia tem os mesmos arquivos e execute `alpacawork start`.

## Onde ficam os dados e o que é enviado para fora

As tarefas, as conversas e os arquivos criados pela IA ficam na pasta de dados do PC (no início, `~/alpacawork`). Podem ficar ali segredos que a IA leu, então não entregue essa pasta a ninguém. Quando os valores de uma tarefa (objetivo, conclusão, notas etc.) são reescritos ou apagados, os valores anteriores também ficam ali, para que se possa ler a tarefa como estava num momento passado. Não escreva senhas nem chaves neles: apagar um valor não remove as versões anteriores.

O conteúdo das tarefas e das conversas não é enviado ao desenvolvedor. O que sai do PC é o seguinte:

- As instruções para a IA e o conteúdo que ela lê: para o provedor da IA que você usa (como quando você usa o Claude Code e outros normalmente)
- A verificação e o download de novas versões: para o npm
- As notificações (número e título da tarefa): passam criptografadas pelo serviço de notificações do navegador
- Os dados de uso: só se você escolher enviar ([Dados de uso](telemetry.md))
