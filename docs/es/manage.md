# Volver a abrir, detener, actualizar y desinstalar

Cómo manejar alpacawork una vez instalado: abrir la pantalla, detenerlo, actualizarlo, desinstalarlo y hacer una copia de seguridad de los datos.

## Volver a abrir la pantalla

La URL de la pantalla (con la forma `http://127.0.0.1:43127/`) no cambia aunque cierres el navegador o reinicies el PC. Guárdala en marcadores.

Si olvidaste la URL, ejecuta `alpacawork open` en una terminal y la pantalla se abrirá en el navegador. Donde no se puede abrir un navegador, como en un PC al que te conectas por SSH, el comando muestra la URL y cómo abrirla.

## Usarlo en Windows

En Windows necesitas alpacawork 0.2.0 o posterior. Instala alpacawork, Node.js y los agentes de IA directamente en Windows. No se usa WSL.

- Usa una terminal que no hayas abierto como administrador.
- Pon la carpeta de datos en una unidad NTFS local, fuera de carpetas sincronizadas como OneDrive. La ubicación inicial, `alpacawork` en tu carpeta de usuario, sirve.
- alpacawork no se puede instalar en un PC que sincroniza toda la carpeta de usuario, aunque cambies la carpeta de datos.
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

La forma de desinstalar depende de cómo se instaló alpacawork.

- Si empezaste con la app, [desinstala desde la app](#desinstalar-desde-la-app).
- Si se instaló desde Claude Code, Codex o una terminal, [desinstala desde una terminal](#desinstalar-en-un-pc-preparado-desde-una-terminal).

### Desinstalar desde la app

1. En la app, pulsa “Desinstalar…” en “Configuración → General” → “Otros”. En Windows también puedes empezar desde **Configuración → Aplicaciones → Aplicaciones instaladas**.
2. Si tampoco necesitas las tareas ni las conversaciones, marca “Eliminar también las tareas, las conversaciones y los archivos que creó la IA”. Si los eliminas, no se puede deshacer.
3. Pulsa “Desinstalar”. Si una IA está trabajando, elige si quieres detener el trabajo y continuar, o cancelar.

| Elemento | Después de desinstalar |
|---|---|
| La app, su configuración y el programa en segundo plano de alpacawork (el servidor) | Se eliminan |
| Las tareas, las conversaciones y los archivos que creó la IA (la carpeta de datos) | Se eliminan solo si marcaste la casilla. Si los conservas, podrás seguir donde lo dejaste al instalar de nuevo. Si más adelante no los necesitas, mueve la carpeta a la Papelera. La confirmación muestra dónde está; si no la cambiaste, es la carpeta `alpacawork` de tu carpeta de usuario |
| Los archivos fuera de la carpeta de datos, como tus propias carpetas en las que trabajó la IA | Se conservan |
| Claude Code y otros agentes de IA, y las herramientas que manejan el navegador o las apps del PC | Se conservan. Si instalaste las herramientas, puedes [quitarlas aparte](browser-and-desktop.md#quitar) |

- Si la confirmación dice que el programa en segundo plano de alpacawork se conservará, ese programa se instaló aparte de la app. Después de quitar la app, [desinstálalo desde una terminal](#desinstalar-en-un-pc-preparado-desde-una-terminal).
- Si solo usabas la app para conectarte a otro PC, ese PC no se ve afectado.

### Si quitaste primero solo la app

Si moviste la app a la Papelera en un Mac, o la quitaste con `apt` en Linux, se conservan el programa en segundo plano de alpacawork, su configuración, y tus tareas, conversaciones y archivos que creó la IA. En un minuto aproximadamente se abre el navegador y te pregunta si quieres desinstalar también el resto.

**Cuando te lo pregunta**

1. Si tampoco necesitas las tareas ni las conversaciones, marca “Eliminar también las tareas, las conversaciones y los archivos que creó la IA”. Si no la marcas, se conservan.
2. Pulsa “Desinstalar”. Si una IA está trabajando, elige si quieres detener el trabajo y continuar, o volver.
3. Después de que aparezca “alpacawork se ha detenido”, el resto se elimina automáticamente, normalmente en unos segundos. Ha terminado cuando en tu carpeta de usuario no hay ninguna carpeta `.alpacawork`. Esa carpeta está oculta: para verla, pulsa Comando + Mayús + punto en Mac o, normalmente, Ctrl + H en Linux.
4. Si `.alpacawork` sigue ahí después de un minuto, [instala la app de nuevo](../../README.es.md#app-de-escritorio) y desinstala desde ella.

**Si no te lo preguntó, o cerraste la página sin responder**

1. Reinicia el PC. Se abre el navegador y se te vuelve a preguntar.
2. Si sigue sin preguntarte, instala la app de nuevo y desinstala desde ella.

**Si elegiste “No desinstalar” y después quieres quitarlo**

Instala la app de nuevo y desinstala desde ella.

### Si aparece “No se pudo completar la desinstalación”

Cuando aparezca en la ventana de la app, sigue estos pasos en orden. Si ya pulsaste “Eliminar solo la aplicación”, haz solo el paso 3.

1. Pulsa “Reintentar” en esa ventana.
2. Si vuelve a aparecer el mismo mensaje, reinicia el PC y desinstala otra vez desde la app.
3. Si no funciona, cierra la app y ejecuta estas dos líneas en una terminal. La primera permite usar el comando `alpacawork` que instaló la app y la segunda desinstala. En Mac, la app Terminal está en la carpeta Utilidades, dentro de Aplicaciones. Para eliminar también tus tareas, conversaciones y los archivos que creó la IA, añade `--delete-data` al final de la segunda línea.

   ```sh
   export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
   alpacawork uninstall --delete-app-leftovers
   ```

   En Windows, abre PowerShell desde el menú Inicio y ejecuta estas dos líneas en su lugar.

   ```powershell
   $env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
   alpacawork.cmd uninstall --delete-app-leftovers
   ```

   - Cuando aparezca la lista de lo que se va a quitar, pulsa Intro para quitarlo o `Ctrl-C` para cancelar.
   - Mientras una IA está trabajando, se detiene sin quitar nada. Espera a que termine, o añade `--stop-agents` al final de la segunda línea para detener el trabajo y desinstalar.
   - Si `alpacawork` no se encuentra o no se reconoce, el servidor no está instalado. Continúa con el paso siguiente y, al final, elimina la carpeta `.alpacawork` de tu carpeta de usuario. La carpeta `alpacawork`, sin el punto inicial, es la carpeta de datos.
4. Cuando veas “alpacawork se quitó de este PC” (si también eliminaste los datos, “alpacawork y sus datos se quitaron de este PC”), quita la app. Si ya la quitaste con “Eliminar solo la aplicación”, has terminado.
   - Mac: mueve a la Papelera `alpacawork.app`, que está en la carpeta Aplicaciones.
   - Linux: ejecuta `sudo apt remove alpacawork-desktop`.
   - Windows: quítala desde **Configuración → Aplicaciones → Aplicaciones instaladas**.

Si se detiene al eliminar la carpeta de datos, desinstala sin marcar la casilla o sin `--delete-data`, y después mueve esa carpeta a la Papelera.

Si aun así no puedes desinstalarlo, avísanos en [Issues](https://github.com/alpacakit/alpacawork/issues) e incluye el texto que apareció. Si fue en la ventana de la app, incluye el final del registro que abre “Ver registro de errores”.

### Desinstalar en un PC preparado desde una terminal

Si el servidor se instaló desde Claude Code, Codex o una terminal, desinstálalo desde una terminal.

1. Si una IA está trabajando, espera a que termine o [detenla](guide.md#pausar-y-detener). Mientras trabaja, el paso siguiente se detiene sin quitar nada.
2. Ejecuta esto en una terminal. Para eliminar también las tareas, las conversaciones y los archivos que creó la IA (la carpeta de datos), añade `--delete-data` al final.

   ```sh
   alpacawork uninstall
   ```

   Aparece la lista de lo que se va a quitar y de lo que se conserva, con su ubicación. Pulsa Intro para quitarlo o `Ctrl-C` para cancelar.
3. Cuando veas “alpacawork se quitó de este PC” (si también eliminaste los datos, “alpacawork y sus datos se quitaron de este PC”), ejecuta esto. Si lo haces antes de ver ese texto, es posible que no puedas repetir el paso 2.

   ```sh
   npm uninstall -g alpacawork
   ```

También puedes pedir “Desinstala alpacawork” a Claude Code o Codex iniciado en una terminal.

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
