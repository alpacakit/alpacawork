# Volver a abrir, detener y actualizar

## Volver a abrir la pantalla

La URL de la pantalla (con la forma `http://127.0.0.1:43127/`) no cambia aunque cierres el navegador o reinicies el PC. Guárdala en marcadores.

Si olvidaste la URL, ejecuta `alpacawork open` en una terminal y la pantalla se abrirá en el navegador. Donde no se puede abrir un navegador, como en un PC al que te conectas por SSH, el comando muestra la URL y cómo abrirla.

## Usarlo en Windows

alpacawork, Node.js y los agentes de IA se instalan dentro de Ubuntu en WSL2. El texto de instalación también se pega en la IA de dentro de Ubuntu. Si no tienes WSL2, pega el mismo texto en la IA de Windows y te guiará desde la preparación.

La pantalla se abre en el navegador de Windows. alpacawork solo funciona mientras Ubuntu está en marcha. Si cierras todas las ventanas de Ubuntu, puede detenerse, así que deja una abierta mientras lo usas. Después de reiniciar Windows, al abrir Ubuntu desde el menú Inicio, alpacawork también se inicia.

Si te dice que systemd está desactivado, actívalo así:

1. En Ubuntu, añade estas dos líneas a `/etc/wsl.conf` (necesitas `sudo`).

   ```ini
   [boot]
   systemd=true
   ```

2. En PowerShell, ejecuta `wsl --shutdown` y vuelve a abrir Ubuntu.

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

Detener el servidor no detiene el trabajo de las IA en marcha. Para detener el trabajo, [detén](guide.md#pausar-y-detener) la tarea.

## Actualizar

Cuando sale una versión nueva, aparece una marca en el icono de menú junto al nombre del proyecto, arriba a la izquierda, y en “Configuración” dentro del menú. Abre “Configuración”, pulsa “Actualizar” y vuelve a pulsar “Actualizar” en la pantalla de confirmación. Cuando termine y aparezca “Recargar”, púlsalo.

- Las IA que estén trabajando siguen sin detenerse. No se puede volver a la versión anterior.
- En las versiones en que aparece “Copiar instrucción de detención” en lugar de “Actualizar”, la actualización se instala cuando se han detenido las IA que estaban trabajando. Envía en el cuadro de texto la instrucción copiada, actualiza cuando las IA se detengan y después pide “Reanuda el trabajo que se había detenido”.
- Si no avanza, pulsa el botón del texto que aparece encima de la configuración (“Reintentar”, “Continuar”, etc.). Si aun así no avanza, consúltale a la IA.

Si no usas la pantalla, ejecuta `alpacawork deploy npm:alpacawork`. Con solo `npm install -g alpacawork`, el alpacawork que está en marcha no se actualiza.

## Desinstalar

Sigue estos pasos en orden en el PC del que quieras quitar alpacawork.

- Si no has usado la app de escritorio, omite los pasos 3 y 4.
- Si solo has usado la app para conectarte a otro PC, haz únicamente los pasos 3 y 4.

1. Comprueba que no haya nada en “En curso” en la lista de tareas. Si lo hay, espera a que termine o [detenlo](guide.md#pausar-y-detener). Mientras una IA está trabajando, `alpacawork uninstall`, en el paso 2, se detiene sin borrar nada.

2. Quita alpacawork.

   - Después de `alpacawork uninstall`, no pases al siguiente comando hasta que veas “alpacawork se quitó de este PC”. Si lo haces antes, es posible que no puedas volver a ejecutar `alpacawork uninstall`.
   - Si elegiste otra carpeta de datos en la configuración inicial, anota la ubicación que muestra `alpacawork uninstall`. La necesitarás en el paso 5.

   Los pasos dependen de cómo lo instalaste.

   - Con **Ejecutar la IA en este PC** en la app de escritorio:

     1. Cierra la app.
     2. Ejecuta esto en una terminal. Cuando aparezca la lista de lo que se va a quitar, pulsa Enter.

        ```sh
        export PATH="$(ls -d ~/.local/share/alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
        alpacawork uninstall
        ```

     3. Cuando veas “alpacawork se quitó de este PC”, ejecuta esto para borrar el Node.js que instaló la app. El comando `npm uninstall -g alpacawork` que sugiere no hace falta.

        ```sh
        rm -r ~/.local/share/alpacawork/desktop-node
        ```

   - Desde Claude Code, Codex o una terminal:

     1. Ejecuta esto en una terminal. Cuando aparezca la lista de lo que se va a quitar, pulsa Enter.

        ```sh
        alpacawork uninstall
        ```

     2. Cuando veas “alpacawork se quitó de este PC”, ejecuta esto.

        ```sh
        npm uninstall -g alpacawork
        ```

     También puedes pedir “Desinstala alpacawork” a Claude Code o Codex iniciado en una terminal.

3. Quita la app de escritorio. Ciérrala antes.

   - Mac: mueve a la Papelera `alpacawork.app`, que está en la carpeta Aplicaciones.
   - Linux: ejecuta `sudo apt remove alpacawork-desktop`.

4. Borra la configuración de la app de escritorio.

   - Mac: ejecuta `rm -r ~/Library/Application\ Support/alpacawork-desktop`.
   - Linux: ejecuta `rm -r ~/.config/alpacawork-desktop`.

   Contiene la dirección a la que se conecta la app y el texto que aún no habías enviado. Si la dejas, al instalar de nuevo la app se conectará a la misma dirección.

5. Si no necesitas tus datos o quieres empezar de cero cuando vuelvas a instalar alpacawork, borra la carpeta de datos. Contiene las tareas, las conversaciones y los archivos que hizo la IA. Si la dejas, tus tareas anteriores aparecerán al instalar de nuevo. Si elegiste otra carpeta en la configuración inicial, pon su ubicación en lugar de `~/alpacawork`. El borrado no se puede deshacer.

   ```sh
   rm -rf ~/alpacawork
   ```

6. Si en la configuración inicial o en Configuración marcaste “Dejar que la IA maneje el navegador” o “Dejar que la IA maneje apps del PC” y tampoco los necesitas, quítalos como se indica en [Quitar](browser-and-desktop.md#quitar). Se conservan porque también pueden usarlos agentes de IA fuera de alpacawork. Si una línea falla porque no se encuentra `npm`, omítela.

El paso 2 también elimina los archivos de configuración y de claves de API, y todas las demás skills instaladas desde la configuración inicial o desde Configuración.

## Dónde se guardan los datos y qué se envía fuera

Las tareas, las conversaciones y los archivos que crea la IA están en la carpeta de datos del PC (al principio, `~/alpacawork`). Pueden quedar secretos que leyó la IA, así que no se la des a nadie. Cuando se reescriben o se vacían los valores de una tarea (su objetivo, conclusión, notas, etc.), los valores anteriores también quedan ahí, para poder leer la tarea tal como estaba en un momento pasado. No escribas contraseñas ni claves en ellos: vaciar un valor no borra sus versiones anteriores.

Al desarrollador no se le envía el contenido de las tareas ni de las conversaciones. Lo que sale fuera es lo siguiente:

- Las instrucciones a la IA y lo que lee la IA: al proveedor de tu IA (igual que cuando usas Claude Code u otro directamente)
- La comprobación y la descarga de versiones nuevas: a npm
- Las notificaciones (el número y el título de la tarea): pasan cifradas por el servicio de notificaciones del navegador
- Los datos de uso: solo si eliges enviarlos ([Datos de uso](telemetry.md))

Para hacer una copia de seguridad, detén alpacawork y copia la carpeta entera con `cp -a ~/alpacawork <destino>`.
