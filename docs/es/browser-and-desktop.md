# Dejar que la IA use un navegador y apps de escritorio

Por sí sola, la IA de alpacawork no maneja un navegador ni apps de escritorio. Con las dos skills de abajo, la IA puede leer páginas y pantallas de apps, hacer clic y escribir. Úsalas cuando quieras que la IA compruebe por sí misma las pantallas que hizo, o que haga trabajo en un sitio o en una app por ti.

| Skill | Qué hace | De dónde viene |
|---|---|---|
| agent-browser | Abre páginas en un navegador, las lee, hace clic, escribe y toma capturas | [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser) (npm: [agent-browser](https://www.npmjs.com/package/agent-browser)) |
| agent-desktop | Lee las pantallas de las apps de tu PC, hace clic y escribe | [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop) (npm: [agent-desktop](https://www.npmjs.com/package/agent-desktop)) |

Las dos las publica Vercel Labs con licencia Apache-2.0. No forman parte de alpacawork.

## Instalar

Márcalas en el tercer paso de la pantalla de configuración inicial y pulsa “Instalar (número) skills”, o pulsa “Instalar” más tarde en Configuración → Habilidades recomendadas. En la configuración inicial, ninguna viene marcada.

La instalación hace lo siguiente, en este orden.

1. Instala el comando: `npm install --global agent-browser` (o `agent-desktop`)
2. Solo para agent-browser, descarga el navegador que usa (Chrome for Testing) en `~/.agent-browser/browsers`: `agent-browser install`
3. Coloca la skill en `~/.agents/skills`, con un enlace desde `~/.claude/skills` si está Claude Code

La pantalla muestra “Instalada” cuando están tanto la skill como el comando. “Actualizar” en Configuración → Habilidades recomendadas también actualiza el comando.

Para instalarlas en una terminal:

```sh
npm install --global agent-browser
agent-browser install
npx skills add vercel-labs/agent-browser -g

npm install --global agent-desktop
npx skills add https://github.com/vercel-labs/agent-desktop --skill agent-desktop -g
```

## Antes de usarlas

- **agent-desktop en un Mac:** necesita el permiso de “Accesibilidad” en “Ajustes del Sistema → Privacidad y seguridad”, y también el de “Grabación de pantalla” para tomar capturas. El permiso se da a la app que inició agent-desktop, así que, en lugar de una terminal, pide en el campo de entrada de alpacawork “Muestra la guía de permisos de agent-desktop” y concédelo como indique la guía que se abre.
- **agent-desktop en Linux:** solo funciona mientras tienes la sesión de escritorio iniciada. Si `supported_surfaces` en `agent-desktop status` está vacío, no puede leer las pantallas de las apps.
- **Si el navegador de agent-browser no arranca en Linux:** `agent-browser install --with-deps` instala también las bibliotecas del sistema que necesita el navegador (usa sudo). `agent-browser doctor` muestra la causa.
- No se han probado en Windows (WSL2).

## Precauciones

- La IA de alpacawork actúa sin pedir permiso mientras trabaja. Escribe en la [política del proyecto](projects.md#política-del-proyecto) lo que no debe hacer en un navegador o en una app (comprar, enviar, borrar, etc.).
- agent-browser abre un navegador distinto de tu Chrome habitual, sin tus sesiones iniciadas. Pero si pides a la IA que use un perfil de Chrome (`--profile`), puede entrar en todos los sitios en los que ese perfil tiene la sesión iniciada.
- agent-desktop lee lo que muestran las apps de tu pantalla. El contenido privado que haya en pantalla puede enviarse al proveedor de tu IA y quedar en los archivos de la tarea.
- Las capturas y lo que se leyó quedan en los archivos de la tarea y en los registros de la conversación.

## Quitar

Desinstalar alpacawork no quita estas dos. Ejecuta lo siguiente en una terminal.

```sh
npm uninstall --global agent-browser agent-desktop
rm -rf ~/.agents/skills/agent-browser ~/.agents/skills/agent-desktop
rm -f ~/.claude/skills/agent-browser ~/.claude/skills/agent-desktop
rm -rf ~/.agent-browser ~/.agent-desktop   # el navegador descargado y los ajustes y el estado que dejaron las herramientas
```

Si concediste Accesibilidad o Grabación de pantalla en un Mac, quítalos de cada lista en Ajustes del Sistema.
