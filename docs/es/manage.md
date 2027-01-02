# Volver a abrir, detener y actualizar

## Volver a abrir la pantalla

La URL de la pantalla (con la forma `http://127.0.0.1:43127/`) no cambia aunque cierres el navegador o reinicies el PC. Guárdala en marcadores.

Si olvidaste la URL, ejecuta `alpacawork open` en una terminal y la pantalla se abrirá en el navegador. Donde no se puede abrir un navegador, como en un PC al que te conectas por SSH, el comando muestra la URL y cómo abrirla.

## Usarlo en Windows

En Windows necesitas alpacawork 0.2.0 o posterior. Instala alpacawork, Node.js y los agentes de IA directamente en Windows. No se usa WSL.

- Usa una terminal que no hayas abierto como administrador.
- Pon la carpeta de datos en una unidad NTFS local, fuera de carpetas sincronizadas como OneDrive. La ubicación inicial, `alpacawork` en tu carpeta de usuario, sirve salvo que sincronices toda esa carpeta.
- Si PowerShell dice que la ejecución de scripts está deshabilitada, escribe `npm.cmd` en lugar de `npm` y `alpacawork.cmd` en lugar de `alpacawork`.
- alpacawork solo funciona mientras tengas la sesión de Windows iniciada. Sigue funcionando con la pantalla bloqueada y se detiene al cerrar la sesión.

En esta documentación, `~` es tu carpeta de usuario (`%USERPROFILE%`).

## Si lo instalaste en un PC al que te conectas por SSH

La URL de ese PC no se abre en el navegador de tu equipo. Pide a la IA de ese PC “Haz que alpacawork se pueda usar desde otros dispositivos” y abre la URL `https://` que te indique.

## Detener e iniciar

alpacawork se inicia solo cuando inicias sesión en el PC. Para manejarlo tú, ejecuta lo siguiente en una terminal.

| Qué hacer | Comando |
| --- | --- |
| Detener | `alpacawork stop` |
| Iniciar después de detenerlo | `alpacawork start` |
| Reiniciar | `alpacawork restart` |
| Ver si está en marcha | `alpacawork status` |

Si instalaste alpacawork con **Ejecutar la IA en este PC** en la app de escritorio, ejecuta antes esto en la misma terminal. Si no, no se encuentra `alpacawork`.

```sh
export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
```

En Windows, ejecuta esto en PowerShell y escribe `alpacawork.cmd` en lugar de `alpacawork`.

```powershell
$env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
```

Detener el servidor no detiene el trabajo de las IA en marcha. Para detener el trabajo, [detén](guide.md#pausar-y-detener) la tarea.

## Actualizar

Cuando sale una versión nueva, aparece una marca en el icono de menú junto al nombre del proyecto, arriba a la izquierda, y en “Configuración” dentro del menú. Abre “Configuración”, pulsa “Actualizar” y vuelve a pulsar “Actualizar” en la pantalla de confirmación. Cuando termine y aparezca “Recargar”, púlsalo.

- Las IA que estén trabajando siguen sin detenerse. No se puede volver a la versión anterior.
- En las versiones en que aparece “Copiar instrucción de detención” en lugar de “Actualizar”, la actualización se instala cuando se han detenido las IA que estaban trabajando. Envía en el cuadro de texto la instrucción copiada, actualiza cuando las IA se detengan y después pide “Reanuda el trabajo que se había detenido”.
- Si no avanza, pulsa el botón del texto que aparece encima de la configuración (“Reintentar”, “Continuar”, etc.). Si aun así no avanza, consúltale a la IA.

Si no usas la pantalla, ejecuta `alpacawork deploy npm:alpacawork`. Con solo `npm install -g alpacawork`, el alpacawork que está en marcha no se actualiza.

## Desinstalar

La forma de desinstalar depende de cómo instalaste alpacawork en este PC.

### Si usas la app de escritorio

1. En la app, pulsa “Desinstalar…” en “Configuración → General” → “Otros”. También está en el menú de la app. En Windows también puedes empezar desde **Configuración → Aplicaciones → Aplicaciones instaladas**.
2. Elige si quieres eliminar también las tareas, las conversaciones y los archivos que creó la IA, y pulsa “Desinstalar”. Si no lo eliges, se conservan y tus tareas anteriores aparecerán al instalar de nuevo. Si los eliminas, no se puede deshacer.

Se eliminan la app, su configuración y el servidor que instaló la app. Si la app solo se conecta a otro PC, ese PC no se ve afectado.

- Si una IA está trabajando, puedes detener el trabajo y desinstalar, o cancelar.
- Si moviste la app a la Papelera en un Mac, o la quitaste con `apt` en Linux, en un minuto aproximadamente se abre el navegador y te pregunta si quieres desinstalar también el servidor.
- Si instalaste el servidor desde Claude Code, Codex o una terminal, el servidor se conserva. Quítalo como se indica a continuación.

### Si lo instalaste desde Claude Code, Codex o una terminal

1. Ejecuta esto en una terminal. Cuando aparezca la lista de lo que se va a quitar, pulsa Intro. Para borrar también las tareas y conversaciones, añade `--delete-data`.

   ```sh
   alpacawork uninstall
   ```

2. Cuando veas “alpacawork se quitó de este PC” (con `--delete-data`, “alpacawork y sus datos se quitaron de este PC”), ejecuta esto. Si lo haces antes, es posible que no puedas volver a ejecutar `alpacawork uninstall`.

   ```sh
   npm uninstall -g alpacawork
   ```

Mientras una IA está trabajando, `alpacawork uninstall` se detiene sin borrar nada. Espera a que termine o [detenla](guide.md#pausar-y-detener). También puedes pedir “Desinstala alpacawork” a Claude Code o Codex iniciado en una terminal.

### Si no puedes desinstalar desde la app

Si la app ya no está pero el servidor sigue en el PC, vuelve a instalar la app y desinstala desde ella. Si la desinstalación falla una y otra vez, quítalo desde una terminal. Si la app sigue ahí, quítala antes: en Mac, mueve a la Papelera `alpacawork.app`, que está en la carpeta Aplicaciones; en Linux, ejecuta `sudo apt remove alpacawork-desktop`; en Windows, usa **Aplicaciones instaladas**.

Después ejecuta esto. Cuando aparezca la lista de lo que se va a quitar, pulsa Intro. Para borrar también las tareas y conversaciones, añade `--delete-data`.

```sh
export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
alpacawork uninstall --desktop-app
```

En Windows, ejecuta esto en PowerShell en su lugar.

```powershell
$env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
alpacawork.cmd uninstall --desktop-app
```

Si `alpacawork` no se encuentra o no se reconoce, la instalación se detuvo antes de instalar alpacawork. Ejecuta esto en su lugar.

```sh
rm -r ~/.alpacawork/desktop-node ~/.alpacawork/desktop
```

En Windows, ejecuta esto en PowerShell en su lugar.

```powershell
Remove-Item -Recurse "$env:USERPROFILE\.alpacawork\desktop-node", "$env:USERPROFILE\.alpacawork\desktop"
```

### Herramientas para el navegador y las apps del PC

Si en la configuración inicial o en Configuración marcaste “Dejar que la IA maneje el navegador” o “Dejar que la IA maneje apps del PC” y tampoco los necesitas, quítalos como se indica en [Quitar](browser-and-desktop.md#quitar). Se conservan porque también pueden usarlos agentes de IA fuera de alpacawork. Si una línea falla porque `npm` no se encuentra o no se reconoce, omítela.

## Hacer una copia de seguridad de los datos

1. Comprueba que no haya nada en “En curso” en la lista de tareas.
2. Ejecuta `alpacawork stop` en una terminal ([Detener e iniciar](#detener-e-iniciar)).
3. Copia la carpeta de datos entera en una carpeta nueva. Si elegiste otra carpeta en la configuración inicial, pon su ubicación en lugar de la del comando.

   - Mac y Linux: `cp -a ~/alpacawork "<destino>"`
   - Windows (PowerShell): `robocopy "$env:USERPROFILE\alpacawork" "<destino>" /E`

4. Comprueba que la copia tenga los mismos archivos y ejecuta `alpacawork start`.

## Dónde se guardan los datos y qué se envía fuera

Las tareas, las conversaciones y los archivos que crea la IA están en la carpeta de datos del PC (al principio, `~/alpacawork`). Pueden quedar secretos que leyó la IA, así que no se la des a nadie. Cuando se reescriben o se vacían los valores de una tarea (su objetivo, conclusión, notas, etc.), los valores anteriores también quedan ahí, para poder leer la tarea tal como estaba en un momento pasado. No escribas contraseñas ni claves en ellos: vaciar un valor no borra sus versiones anteriores.

Al desarrollador no se le envía el contenido de las tareas ni de las conversaciones. Lo que sale fuera es lo siguiente:

- Las instrucciones a la IA y lo que lee la IA: al proveedor de tu IA (igual que cuando usas Claude Code u otro directamente)
- La comprobación y la descarga de versiones nuevas: a npm
- Las notificaciones (el número y el título de la tarea): pasan cifradas por el servicio de notificaciones del navegador
- Los datos de uso: solo si eliges enviarlos ([Datos de uso](telemetry.md))
