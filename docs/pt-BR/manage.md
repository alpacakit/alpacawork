# Abrir de novo, parar e atualizar

## Abrir a tela de novo

A URL da tela (no formato `http://127.0.0.1:43127/`) não muda, mesmo que você feche o navegador ou reinicie o PC. Salve-a nos favoritos.

Se esqueceu a URL, execute `alpacawork open` no terminal, e a tela abre no navegador. Onde não é possível abrir um navegador, como em um PC acessado por SSH, aparecem a URL e o jeito de abri-la.

## No Windows

Instale o alpacawork, o Node.js e os agentes de IA dentro do Ubuntu no WSL2. Cole o texto de instalação também na IA dentro do Ubuntu. Se você não tem o WSL2, cole o mesmo texto na IA do Windows, e ela orienta a preparação.

A tela abre no navegador do Windows. O alpacawork só roda enquanto o Ubuntu está rodando. Se você fechar todas as janelas do Ubuntu, ele pode parar; por isso, deixe uma aberta enquanto usa. Depois de reiniciar o Windows, abra o Ubuntu pelo menu Iniciar, e o alpacawork inicia junto.

Se aparecer uma mensagem dizendo que o systemd está desativado, ative-o nesta ordem.

1. No Ubuntu, acrescente estas duas linhas a `/etc/wsl.conf` (é preciso `sudo`).

   ```ini
   [boot]
   systemd=true
   ```

2. No PowerShell, execute `wsl --shutdown` e abra o Ubuntu de novo.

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

Parar o servidor não para o trabalho das IAs em atividade. Para parar o trabalho, [pare](guide.md#adiar-e-parar) a tarefa.

## Atualizar

Quando sai uma nova versão, aparece uma marca no ícone de menu ao lado do nome do projeto, no canto superior esquerdo, e em “Configurações” dentro do menu. Abra “Configurações”, pressione “Atualizar” e, na tela de confirmação, pressione “Atualizar” de novo. Quando terminar e aparecer “Recarregar”, pressione.

- As IAs em atividade continuam sem parar. Não é possível voltar à versão anterior.
- Nas versões em que aparece “Copiar a instrução de parada” no lugar de “Atualizar”, a atualização é feita depois que as IAs em atividade param. Envie no campo de mensagem a instrução copiada, atualize quando as IAs pararem e, depois, peça: “Retome o trabalho que estava pausado”.
- Se não avançar, pressione o botão do aviso que aparece no alto das configurações (“Tentar novamente”, “Continuar” e outros). Se mesmo assim não avançar, peça ajuda à IA.

Sem usar a tela, execute `alpacawork deploy npm:alpacawork`. Só `npm install -g alpacawork` não atualiza o alpacawork que está rodando.

## Desinstalar

Siga estes passos em ordem no PC de onde quer remover o alpacawork.

- Se nunca usou o app de desktop, pule os passos 3 e 4.
- Se usou o app só para se conectar a outro PC, faça apenas os passos 3 e 4.

1. Confira se não há nada em “Em andamento” na lista de tarefas. Se houver, espere terminar ou [pare a tarefa](guide.md#adiar-e-parar). Enquanto uma IA está trabalhando, o `alpacawork uninstall` do passo 2 para sem remover nada.

2. Remova o alpacawork.

   - Depois de `alpacawork uninstall`, não passe para o próximo comando antes de aparecer “O alpacawork foi removido deste PC”. Se passar, talvez não consiga executar `alpacawork uninstall` de novo.
   - Se você escolheu outra pasta de dados na configuração, anote o local que o `alpacawork uninstall` mostra. Você vai usá-lo no passo 5.

   Os passos dependem de como você o instalou.

   - Com **Rodar a IA neste PC** no app de desktop:

     1. Feche o app.
     2. Execute isto no terminal. Quando aparecer a lista do que será removido, pressione Enter.

        ```sh
        export PATH="$(ls -d ~/.local/share/alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
        alpacawork uninstall
        ```

     3. Quando aparecer “O alpacawork foi removido deste PC”, execute isto para apagar o Node.js que o app instalou. O `npm uninstall -g alpacawork` sugerido não é necessário.

        ```sh
        rm -r ~/.local/share/alpacawork/desktop-node
        ```

   - Pelo Claude Code, pelo Codex ou pelo terminal:

     1. Execute isto no terminal. Quando aparecer a lista do que será removido, pressione Enter.

        ```sh
        alpacawork uninstall
        ```

     2. Quando aparecer “O alpacawork foi removido deste PC”, execute isto.

        ```sh
        npm uninstall -g alpacawork
        ```

     Você também pode pedir “Desinstale o alpacawork” ao Claude Code ou ao Codex aberto no terminal.

3. Remova o app de desktop. Feche-o antes.

   - Mac: mova para o Lixo o `alpacawork.app`, que fica na pasta Aplicativos.
   - Linux: execute `sudo apt remove alpacawork-desktop`.

4. Apague as configurações do app de desktop.

   - Mac: execute `rm -r ~/Library/Application\ Support/alpacawork-desktop`.
   - Linux: execute `rm -r ~/.config/alpacawork-desktop`.

   Elas guardam o endereço a que o app se conecta e o texto que você ainda não enviou. Se ficarem, o app se conecta ao mesmo endereço quando for instalado de novo.

5. Se não precisar dos dados ou quiser começar do zero quando instalar o alpacawork de novo, apague a pasta de dados. Ela guarda as tarefas, as conversas e os arquivos feitos pela IA. Se ela ficar, as tarefas anteriores aparecem quando você instalar de novo. Se você escolheu outra pasta na configuração, coloque o local dela no lugar de `~/alpacawork`. A exclusão não pode ser desfeita.

   ```sh
   rm -rf ~/alpacawork
   ```

6. Se você marcou “Deixar a IA operar o navegador” ou “Deixar a IA operar apps do PC” na configuração inicial ou em Configurações e também não precisa deles, remova-os como descrito em [Remover](browser-and-desktop.md#remover). Eles ficam porque agentes de IA fora do alpacawork também podem usá-los. Se uma linha falhar porque o `npm` não foi encontrado, pule-a.

O passo 2 também remove os arquivos de configuração e de chaves de API e todas as outras skills instaladas na configuração inicial ou em Configurações.

## Onde ficam os dados e o que é enviado para fora

As tarefas, as conversas e os arquivos criados pela IA ficam na pasta de dados do PC (no início, `~/alpacawork`). Podem ficar ali segredos que a IA leu, então não entregue essa pasta a ninguém. Quando os valores de uma tarefa (objetivo, conclusão, notas etc.) são reescritos ou apagados, os valores anteriores também ficam ali, para que se possa ler a tarefa como estava num momento passado. Não escreva senhas nem chaves neles: apagar um valor não remove as versões anteriores.

O conteúdo das tarefas e das conversas não é enviado ao desenvolvedor. O que sai do PC é o seguinte:

- As instruções para a IA e o conteúdo que ela lê: para o provedor da IA que você usa (como quando você usa o Claude Code e outros normalmente)
- A verificação e o download de novas versões: para o npm
- As notificações (número e título da tarefa): passam criptografadas pelo serviço de notificações do navegador
- Os dados de uso: só se você escolher enviar ([Dados de uso](telemetry.md))

Para fazer uma cópia de segurança, pare o alpacawork e copie a pasta inteira com `cp -a ~/alpacawork <destino>`.
