# Adaptar ao seu trabalho

Como definir os projetos, a política do projeto e as IAs que você usa. A IA muda qualquer configuração desta página se você pedir no campo de mensagem (só o login nas IAs e as chaves de API você faz por conta própria).

## Usar em um repositório existente

Escolha a pasta do repositório como “Pasta de trabalho” do projeto. Não é preciso mover nada. A IA também lê, como sempre, o `AGENTS.md` e o `CLAUDE.md` da pasta.

Para mudar depois: pressione o nome do projeto, no canto superior esquerdo da tela → “Configurações” → “Projetos” → o projeto → “Escolher” em “Pasta de trabalho” → “Salvar” (com esse projeto selecionado, você também pode pressionar a engrenagem na linha dele no menu).

A IA altera arquivos sem pedir confirmação. Se você fizer um commit antes de começar, vai conseguir distinguir e desfazer as mudanças da IA.

## Criar mais projetos

Crie um projeto para cada repositório. Pressione o nome do projeto, no canto superior esquerdo → “Novo projeto”, informe o nome e a pasta de trabalho e pressione “Criar”.

Cada projeto tem um “Resumo”, uma frase que diz para que ele serve. A IA o lê para escolher o projeto de uma solicitação que não diz a qual pertence, e todas as IAs que trabalham no projeto o recebem. Enquanto o resumo estiver vazio, a IA o escreve na próxima vez que coloca uma solicitação no projeto. Você pode alterá-lo nas configurações do projeto.

Para colocar um projeto dentro de outro, escolha esse outro em “Projeto pai”, nas configurações do projeto, e pressione “Salvar”. A partir daí, a política e as configurações do projeto que o contém também valem para ele. Para tirá-lo de lá, escolha “Nível superior (sem projeto pai)”.

Um projeto que você não usa mais pode ser arquivado no final das configurações do projeto.

## Política do projeto

Escreva em frases simples, em “Política do projeto” nas configurações do projeto, o que a IA pode decidir sozinha, o que ela deve perguntar antes e o que ela não deve fazer. Isso chega a todas as IAs do projeto.

O que você quer em todos os projetos, escreva em “Política global”, no alto de “Configurações → Política”. A mesma aba mostra as políticas de todos os projetos, para ler e editar lado a lado. Quando houver conflito, vale a política do projeto. Em um projeto dentro de outro, vale a do projeto interno.

O uso é basicamente o mesmo do `AGENTS.md`. Escreva na política as instruções que você quer que a IA leia só quando usa o alpacawork.

```text
Como fazer: para mudanças na aparência, mostre uma prévia e pergunte antes de criar
O que você decide: a forma de trabalhar, os testes e a arrumação; decida sem perguntar e me relate
O que não fazer: não faça push para o GitHub nem publique sem aprovação
```

A política é um combinado com a IA, não um mecanismo que a impede. Para limitar o que a IA alcança, use um PC ou um usuário do sistema operacional separado para o trabalho.

## As IAs que você usa

| Agente de IA | O que ele exige |
| --- | --- |
| Claude Code | Login pela própria CLI ou uma [chave de API](#passar-uma-chave-de-api) |
| Codex | Login pela própria CLI (`codex login`) |
| GitHub Copilot | Login na GitHub CLI (`gh auth login`). O próprio Copilot já vem incluído |
| Antigravity (`agy`) | Login (`agy login`) |
| Grok Build, pi | Login ou uma [chave de API](#passar-uma-chave-de-api) |
| OpenCode (`opencode`) | Um provedor do [OpenCode 2](https://opencode.ai/docs/) configurado na máquina do servidor |

O alpacawork executa a CLI oficial do Antigravity em modo sem interface, conforme permitido pelos [termos do Antigravity](https://antigravity.google/terms/). O Gemini 4 Hydrogen está disponível no plano gratuito. Consulte a [lista de modelos do Google](https://antigravity.google/docs/models) para saber quais planos incluem o Gemini 4 Neon.

Para que o Antigravity encontre a skill do alpacawork, adicione o caminho absoluto de `~/.agents/skills` a `entries` em `~/.gemini/config/skills.json`. Veja o [exemplo de configuração do Google](https://antigravity.google/docs/customization-discovery?tab=cli#share-customizations-across-projects).

Para escolher as IAs que vai usar, ative-as em “Configurações → Agentes” e pressione “Salvar”. Se “Padrão de responsáveis e membros”, em “Configurações → Atribuição de modelos”, já indica modelos, só eles são usados, então adicione lá também um modelo da nova IA. Para dividir o trabalho entre elas, escreva isso na política (“Implementação com o Codex, verificação com o Claude Code”).

Se o provedor exigir login, abra o OpenCode 2 na máquina do servidor e use `/connect`. O OpenCode usa o modelo configurado nele, a menos que você escolha um `provider/model` no alpacawork. Inclua `#variante` para escolher uma variante do modelo. O OpenCode segue as [permissões de ferramentas](https://opencode.ai/docs/permissions/) e recusa pedidos de aprovação durante a execução.

Depois de conectar o OpenCode Go, abra Configurações → Agentes, abra a linha `opencode`, adicione os dois modelos abaixo com “Adicionar um modelo” e salve. Em seguida, abra Configurações → Atribuição de modelos, adicione o modelo correspondente em cada um destes lugares e salve.

- Padrão de responsáveis e membros: `opencode-go/glm-5.3#high`
- Coordenador: `opencode-go/glm-5.3-flash#low`

Para usar o OpenCode só quando as outras IAs não estiverem disponíveis, coloque-o depois delas. Quando a cota do OpenCode Go acaba, a execução do OpenCode falha e o trabalho não passa para a próxima IA. Você pode adicionar o perfil do OpenCode e os modelos disponíveis em `config.yaml`. Escolha a ordem e o modelo de cada função em Configurações. [Exemplo de configuração do OpenCode Go](../opencode-go.yaml)

Com o pi, você também pode criar um agente que roda com um modelo local.

As IAs usam os planos e as configurações que você já tem. A cobrança também segue os seus planos.

## Escolher o modelo

Ao lado do botão de enviar do campo de mensagem aparece o modelo que a IA que é seu ponto de contato usa (por exemplo `opus(low)`). Ao tocar nele e depois na engrenagem, abre “Coordenador” em “Configurações → Atribuição de modelos”, onde você escolhe essa IA e as que são usadas em seguida quando ela não está disponível. Na mesma tela, os modelos para as tarefas, e a ordem deles, são definidos em “Padrão de responsáveis e membros”. Para usar outros em um tipo de trabalho, defina-os em “Modelos por tipo de trabalho”. Para usar outro modelo em um trabalho específico, escreva-o na solicitação ou na política (“Faça este trabalho com o opus”). Uma conversa que passou para a próxima IA por limite de uso ou de capacidade continua com essa IA. Para voltar à primeira IA, pressione “Limpar conversa” ou mude essa linha nas configurações.

Os modelos e opções disponíveis são configurados em “Configurações → Agentes”. Para IAs que escolhem modelos de uma lista (Claude Code, Codex, Antigravity e Grok Build), abra a linha, ative os modelos que vai usar na lista “Modelos”, escolha o “Modelo pré-selecionado” e pressione “Salvar” (pressione “Atualizar” para buscar a lista mais recente). Se quiser escrever a lista manualmente, pressione “Duplicar e editar”: uma confirmação será aberta e, ao pressionar “Duplicar e editar” nela, é criada uma cópia personalizada que você pode editar à mão mantendo a IA original atualizada pela lista. Para IAs em que você informa os modelos livremente (GitHub Copilot, pi, OpenCode e IAs personalizadas), escreva o nome em “Adicionar um modelo”, pressione “Adicionar” e depois “Salvar”.

## Passar uma chave de API

Não escreva a chave no campo de mensagem nem na tela; escreva-a você mesmo em um arquivo. Esse método não serve para o Codex: faça login com `codex login`.

1. Pressione o nome do projeto, no canto superior esquerdo da tela → “Configurações” → “Geral” e veja o local em “Arquivo de ambiente”, dentro de “Outros” (normalmente `~/.config/alpacawork/env`).
2. Execute isto no terminal para preparar um arquivo que só você possa ler. Se o local do passo 1 for diferente, troque `~/.config/alpacawork` por essa pasta nas três linhas.

   ```sh
   mkdir -p ~/.config/alpacawork
   touch ~/.config/alpacawork/env
   chmod 600 ~/.config/alpacawork/env
   ```

3. Abra o arquivo e escreva um `NOME=chave` por linha: `ANTHROPIC_API_KEY=...` para o Claude Code ou `XAI_API_KEY=...` para o Grok Build.
4. Abra a linha da IA em “Configurações” → “Agentes” e confira se o nome está em “Variáveis de ambiente a passar”, dentro de “Configurações de inicialização”. Se não estiver, acrescente e pressione “Salvar”.
5. Reinicie o alpacawork ([Parar e iniciar](manage.md#parar-e-iniciar)). Se “Arquivo de ambiente” mostrar “(número) variáveis definidas”, o arquivo foi lido.

## Quantas rodam ao mesmo tempo

No início, até 8 IAs rodam ao mesmo tempo. Se isso gastar demais os seus limites de uso, diminua “Máx. de execuções simultâneas” em “Configurações → Geral” → “Opções avançadas” e pressione “Salvar”.
