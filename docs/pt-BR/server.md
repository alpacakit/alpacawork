# Rodar a IA em outro PC

Coloque o alpacawork em um PC diferente do que você usa no dia a dia (por exemplo, um PC com Linux sem tela) para que a IA trabalhe lá. No seu PC de uso diário, conecte-se a ele pelo app. Você também pode abrir o mesmo alpacawork pelo celular.

## 1. Instalar o Tailscale nos dois PCs

Instale o [Tailscale](https://tailscale.com/) (gratuito para uso pessoal) no PC onde a IA roda e no seu PC de uso diário, e entre com a mesma conta nos dois. Assim você se conecta mesmo à distância, usando apenas os seus próprios dispositivos.

## 2. Instalar no PC onde a IA roda

Cole o texto abaixo no Claude Code ou no Codex desse PC. A IA instala o alpacawork, prepara o acesso a partir de outros dispositivos e, no final, informa o endereço para conexão.

```text
Leia o guia abaixo, instale o alpacawork neste PC e deixe-o pronto para eu me conectar pelo app de desktop do alpacawork em outro PC. No final, informe o endereço de conexão.
https://raw.githubusercontent.com/alpacakit/alpacawork/main/skills/alpacawork/references/setup.md
```

Para instalar por conta própria, instale o Node.js 24.16 ou posterior, execute `npm install -g alpacawork` e `alpacawork setup`, e depois siga a seção “Connect” do [guia de configuração](../../skills/alpacawork/references/setup.md#connect) para preparar a conexão a partir de outros dispositivos.

## 3. Conectar pelo app

Abra o app no seu PC de uso diário, escolha “Conectar à IA que roda em outro PC” e digite o endereço obtido (no formato `https://my-pc.example.ts.net`). A configuração inicial continua dentro do app.

## Quando não conecta

Confira se o PC onde a IA roda está ligado e não entrou em suspensão, e se os dois PCs estão conectados ao Tailscale com a mesma conta. Se ainda não conectar, veja [Solução de problemas](troubleshooting.md).
