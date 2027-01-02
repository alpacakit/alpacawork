# Solução de problemas

Se a tela abre, o caminho mais rápido é perguntar à IA no campo de mensagem (“Por que a tarefa do formulário de reservas não avança?”). A IA consegue ler os passos para resolver.

Não apague por conta própria a pasta de dados (`~/alpacawork`) nem os arquivos de registro para recomeçar.

## Uma tarefa parou

Em uma tarefa em “Requer atenção”, a execução da IA parou. Ao abrir, o motivo aparece abaixo do título.

- “Falhou”: pressione “Continuar com a mesma IA”, “Continuar com outra IA” ou “Parar”. Se quiser que a IA faça de outro jeito, escreva no campo de mensagem e envie, em vez de usar os botões. Se o modelo estava congestionado, pressione “Continuar com a mesma IA” mais tarde; se o limite de uso foi atingido, pressione depois que o limite for renovado. Para continuar sem esperar, pressione “Continuar com outra IA”, acrescente qual IA usar à frase que aparece no campo de mensagem e envie. Se a tarefa mostrar o horário em que continuará automaticamente, não é preciso pressionar nada. Se não mostrar, o trabalho não é retomado sozinho, mesmo depois que o limite é renovado.
- “Limite atingido”: a troca automática entre as IAs chegou ao número fixo de vezes (no início, 20). Se quiser que continue, pressione “Continuar”.
- Motivos sem botões (“Recebimento não confirmado”, “Sem perfil de inicialização” e outros): leia o texto mostrado e dê uma instrução no campo de mensagem, como “Continue”. O significado de cada um está em [Motivos de parada](reference.md#motivos-de-parada).

## Enviei, mas nada avança

A situação do envio aparece acima do campo de mensagem. Pressione-a para abrir a conversa com a IA que é seu ponto de contato.

- “Enviando…”, “Na fila”, “Trabalhando nisso…” e parecidos: aguarde.
- “Não enviada (motivo)”: leia o motivo, corrija e envie de novo.
- “Não foi possível confirmar se chegou”: abra a conversa e pressione “Enviar novamente” ou “Cancelar”.
- “Não foi possível receber uma resposta”: pressione “Enviar novamente”. Os anexos não são reenviados; se a solicitação tinha anexos, escreva de novo e envie. Se for o limite de uso, espere o limite ser renovado ou escolha outro modelo antes de enviar.
- “Não foi possível iniciar o coordenador.”: veja “Os agentes de IA não funcionam”, abaixo.

## Não sei se a tarefa está em andamento

- Se o tempo na linha em “Em andamento” está aumentando, a IA está trabalhando.
- “A última saída é antiga”: não quer dizer que parou. Aguarde um pouco e, se nada mudar, pergunte no campo de mensagem.
- “Na fila” na linha: chegou ao limite de execuções simultâneas e está esperando uma vaga.
- “Aguarda T12” na linha: está esperando a T12 terminar. Se a T12 parou, resolva a T12 primeiro.

## Reiniciei o PC ou ele entrou em suspensão

Quando você faz login no PC, o alpacawork inicia sozinho, e as tarefas continuam como estavam. O trabalho que estava rodando antes de reiniciar para. Abra as tarefas que passaram para “Requer atenção” e pressione “Continuar com a mesma IA”. Elas não são retomadas sozinhas.

Durante a suspensão, o trabalho não avança. Em um notebook, fechar a tampa faz parar.

## A tela não abre

Se aparece “Não é possível acessar esse site”, o alpacawork não está rodando. Inicie-o e recarregue a página.

- Execute `alpacawork start` no terminal. Se você instalou o alpacawork com o app de desktop, veja antes [Parar e iniciar](manage.md#parar-e-iniciar).

Se esqueceu a URL, veja [Abrir a tela de novo](manage.md#abrir-a-tela-de-novo).

De outros dispositivos, não dá para abrir `http://127.0.0.1:...`. Use a URL `https://` de [Usar pelo celular](remote.md#usar-pelo-celular) ou de [um PC acessado por SSH](manage.md#se-você-instalou-em-um-pc-acessado-por-ssh).

Se o alpacawork não inicia depois de você atualizar o Node.js, execute `alpacawork setup` e pressione Enter.

## Aparece “Offline” ou outro aviso

- “Você está offline” ou “Aguardando a resposta do alpacawork.”: confira se o alpacawork está rodando (“A tela não abre”, acima). Quando a conexão volta, tudo volta sozinho.
- “A versão do alpacawork mudou.”: pressione “Recarregar”.
- “Este PC está com carga alta”: em “Ver”, confira o que está pesado e diminua as execuções simultâneas.

## Os agentes de IA não funcionam

O estado aparece em “Configurações → Agentes”.

- “Você não fez login”: execute o comando de login em um terminal do PC onde o alpacawork está rodando. Faça o mesmo quando uma tarefa tiver parado com “Sem login”.

  | Agente de IA | Comando |
  | --- | --- |
  | Claude Code | `claude auth login` |
  | Codex | `codex login` |
  | GitHub Copilot | `gh auth login` |
  | Antigravity | `agy login` |
  | Grok Build | `grok login` |
  | pi | Inicie o `pi` e digite `/login` |

- “Executável não encontrado”: se a IA não estiver instalada, instale. Depois, feche as configurações e abra “Configurações” → “Agentes” de novo: o alpacawork a encontra sem precisar ser reiniciado. Se a mensagem continuar aparecendo, indique o local da IA.

  1. Em um terminal, execute um comando como `command -v claude` e anote o local que aparece. No PowerShell do Windows, execute `(Get-Command claude -CommandType Application | Select-Object -First 1).Source` no lugar. Troque `claude` pelo nome do comando da IA que você usa (`codex` para o Codex, `agy` para o Antigravity). Se nada aparecer, veja onde o instalador da IA o colocou. O do Claude Code usa `~/.local/bin/claude` (`%USERPROFILE%\.local\bin\claude.exe` no Windows).
  2. Pressione o nome do projeto, no canto superior esquerdo da tela → “Configurações” → “Agentes” e abra a linha dessa IA.
  3. Em “Executável”, dentro de “Configurações de inicialização”, digite em “Outro local” o local que você anotou e pressione “Salvar”.

- “Nenhum agente está ativado”: ative os agentes que vai usar.

Depois de corrigir, use “Continuar com a mesma IA” nas tarefas que tinham parado.

## A instalação para

Corrija a causa mostrada e execute o mesmo comando de novo; ele continua de onde parou.

- `requires Node >=24.16.0`: instale o Node.js 24.24 ou posterior e execute de novo.
- `command not found`, ou o PowerShell diz que não reconhece o comando: abra o terminal de novo. Se você instalou o alpacawork com o app de desktop, veja [Parar e iniciar](manage.md#parar-e-iniciar).
- Erros de permissão de escrita, `does not run as root`: execute sem `sudo`, com um Node.js instalado pelo nvm ou parecido.
- `User service manager is unavailable`: no Linux, entre novamente no PC com o usuário que usa o alpacawork e execute de novo. Trocar de usuário com `su` ou `sudo` não basta.

Para outras mensagens, cole o texto mostrado, sem alterar, na conversa com a IA e peça ajuda.

## O que passar à IA ao pedir ajuda

Abra o Claude Code ou o Codex no terminal, chame a skill alpacawork (`/alpacawork` ou `$alpacawork`) e passe:

- O texto mostrado, como está, e o número da tarefa (como T12)
- O que você fez antes de acontecer
- A saída de `alpacawork workspace url`

Bugs vão para as [Issues](https://github.com/alpacakit/alpacawork/issues). Vulnerabilidades não vão em uma Issue; informe seguindo o [SECURITY.md](https://github.com/alpacakit/alpacawork/blob/main/SECURITY.md).
