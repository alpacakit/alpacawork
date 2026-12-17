# Ejecutar la IA en otro PC

Instala alpacawork en un PC distinto del que usas habitualmente (por ejemplo, un PC con Linux sin pantalla) para que la IA trabaje allí. En tu PC habitual, te conectas a él desde la app. También puedes abrir el mismo alpacawork desde tu teléfono.

## 1. Instalar Tailscale en ambos PC

Instala [Tailscale](https://tailscale.com/) (gratis para uso personal) tanto en el PC donde se ejecuta la IA como en tu PC habitual, e inicia sesión con la misma cuenta. Así puedes conectarte incluso a distancia usando solo tus propios dispositivos.

## 2. Instalar en el PC donde se ejecuta la IA

Pega el siguiente texto en Claude Code o Codex en ese PC. La IA instala alpacawork, lo prepara para conectarse desde otros dispositivos y, al final, te indica la dirección para conectarte.

```text
Lee la siguiente guía, instala alpacawork en este PC y déjalo listo para conectarme desde la app de escritorio de alpacawork en otro PC. Al final, dime la dirección de conexión.
https://raw.githubusercontent.com/alpacakit/alpacawork/main/skills/alpacawork/references/setup.md
```

Para instalarlo por tu cuenta, instala Node.js 24.16 o posterior, ejecuta `npm install -g alpacawork` y `alpacawork setup`, y luego sigue la sección “Connect” de la [guía de configuración](../../skills/alpacawork/references/setup.md#connect) para preparar la conexión desde otros dispositivos.

## 3. Conectar desde la app

Abre la app en tu PC habitual, elige “Conectar con la IA de otro PC” y escribe la dirección que obtuviste (con la forma `https://my-pc.example.ts.net`). La configuración inicial continúa dentro de la app.

## Si no se conecta

Comprueba que el PC donde se ejecuta la IA está encendido y no en suspensión, y que en ambos PC has iniciado sesión en Tailscale con la misma cuenta. Si sigue sin conectarse, consulta [Solución de problemas](troubleshooting.md).
