# Dejar que la IA use un navegador y apps de escritorio

Por sí sola, la IA de alpacawork no maneja un navegador ni apps de escritorio. Con las dos skills de abajo, la IA puede leer páginas y pantallas de apps, hacer clic y escribir. Úsalas cuando quieras que la IA compruebe por sí misma las pantallas que hizo, o que haga trabajo en un sitio o en una app por ti.

| Skill | Qué hace | De dónde viene |
|---|---|---|
| agent-browser | Abre páginas en un navegador, las lee, hace clic, escribe y toma capturas | [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser) (npm: [agent-browser](https://www.npmjs.com/package/agent-browser)) |
| agent-desktop | Lee las pantallas de las apps de tu PC, hace clic y escribe | [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop) (npm: [agent-desktop](https://www.npmjs.com/package/agent-desktop)) |

Las dos las publica Vercel Labs con licencia Apache-2.0. No forman parte de alpacawork.

## Instalar

Márcalas en el tercer paso de la pantalla de configuración inicial y pulsa “Instalar (número) skills”, o pulsa “Instalar” más tarde en Configuración → Skills recomendadas. En la configuración inicial, ninguna viene marcada.

La instalación hace lo mismo que ejecutar lo siguiente en una terminal, en este orden. La skill se coloca en `~/.agents/skills`, con un enlace desde `~/.claude/skills` si está Claude Code.

```sh
npm install --global agent-browser
npx skills add vercel-labs/agent-browser -g

npm install --global agent-desktop
npx skills add https://github.com/vercel-labs/agent-desktop --skill agent-desktop -g
```

Una skill queda instalada cuando están tanto la skill como su comando. “Actualizar” en Configuración → Skills recomendadas también actualiza el comando. La fecha de la última versión en Configuración es la de la skill: si solo el comando tiene una versión nueva, ejecuta `npm install --global agent-browser` (o `agent-desktop`) en una terminal.

## Antes de usarlas

- **El navegador que usa agent-browser:** el Chrome que ya está en el PC. Si no hay ninguno, instala Chrome. Salvo en Ubuntu 23.10 y posteriores, también puedes ejecutar `agent-browser install` en una terminal para descargar un navegador para él (Chrome for Testing) en `~/.agent-browser/browsers`. El navegador descargado se usa antes que el Chrome del PC, y en Ubuntu 23.10 y posteriores puede no arrancar por una restricción del sistema. Si el navegador no arranca, `agent-browser doctor` muestra por qué.
- **agent-desktop en un Mac:** necesita el permiso de “Accesibilidad” en “Ajustes del Sistema → Privacidad y seguridad”, y también el de “Grabación de pantalla” para tomar capturas. El permiso se da a la app que inició agent-desktop, así que, en lugar de una terminal, pide en el campo de entrada de alpacawork “Muestra la guía de permisos de agent-desktop” y concédelo como indique la guía que se abre.
- **agent-desktop en Linux:** solo funciona mientras tienes la sesión de escritorio iniciada. Si `supported_surfaces` en `agent-desktop status` está vacío, no puede leer las pantallas de las apps.
- No se han probado en Windows.

## Pedírselo a la IA

Una vez instaladas, pide las cosas como siempre. La IA usa una skill cuando el trabajo necesita un navegador o una app. Para asegurarte de que la use, escríbelo en la petición, por ejemplo “Ábrelo en un navegador y compruébalo”.

## Precauciones

- La IA de alpacawork actúa sin pedir permiso mientras trabaja. Escribe en la [política del proyecto](projects.md#política-del-proyecto) lo que no debe hacer en un navegador o en una app (comprar, enviar, borrar, etc.).
- agent-browser abre el Chrome del PC con un perfil aparte y vacío, así que no usa tus sesiones iniciadas. Pero si pides a la IA que use un perfil de Chrome (`--profile`), puede entrar en todos los sitios en los que ese perfil tiene la sesión iniciada.
- agent-desktop lee lo que muestran las apps abiertas.
- Las capturas y lo que se leyó se envían al proveedor de tu IA y quedan en los archivos de la tarea y en los registros de la conversación, contenido privado incluido.

## Quitar

Desinstalar alpacawork no quita estas dos. Para quitar solo la skill, abre sus detalles en Configuración → Skills recomendadas y pulsa “Quitar”. Para quitar también el comando, ejecuta sus líneas en una terminal.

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

En Windows, ejecuta sus líneas en PowerShell. Si instalaste alpacawork con la app de escritorio, ejecuta antes la línea de PowerShell de [Detener e iniciar](manage.md#detener-e-iniciar). Omite las líneas que fallen porque algo no se encuentra o no se reconoce.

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

Para quitar también el navegador descargado y los ajustes y el estado que dejó el comando, ejecuta `rm -rf ~/.agent-browser` o `rm -rf ~/.agent-desktop`. En Windows, ejecuta `Remove-Item -Recurse -Force "$env:USERPROFILE\.agent-browser"` o `Remove-Item -Recurse -Force "$env:USERPROFILE\.agent-desktop"`.

Si concediste Accesibilidad o Grabación de pantalla en un Mac, quítalos de cada lista en Ajustes del Sistema.
