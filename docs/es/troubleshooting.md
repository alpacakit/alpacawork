# Solución de problemas

Si la pantalla se abre, lo más rápido es preguntar a la IA en el cuadro de texto (“¿Por qué no avanza la tarea del formulario de reservas?”). La IA puede leer los pasos para arreglarlo.

No borres tú la carpeta de datos (`~/alpacawork`) ni los archivos de registro para empezar de nuevo.

## Una tarea se detuvo

En las tareas de “Requiere atención”, la ejecución de la IA se detuvo. Al abrirla, el motivo aparece bajo el título.

- “Falló”: pulsa “Seguir con la misma IA”, “Seguir con otra IA” o “Detener”. Si quieres que cambie la forma de hacerlo, en lugar de pulsar un botón, escríbelo en el cuadro de texto y envíalo. Si el modelo estaba saturado, pulsa “Seguir con la misma IA” más tarde; si se alcanzó el límite de uso, púlsalo cuando el límite se restablezca. Para seguir sin esperar, pulsa “Seguir con otra IA”, añade qué IA usar a la frase que aparece en el cuadro de texto y envíala. Si la tarea muestra a qué hora continuará automáticamente, no hace falta pulsar nada. Si no muestra ninguna hora, no se reanuda sola aunque el límite se restablezca.
- “Límite alcanzado”: los intercambios automáticos entre IA llegaron al número fijado (20 al principio). Si te parece bien que siga, pulsa “Continuar”.
- Motivos sin botones (“Recepción sin confirmar”, “Sin perfil de inicio”, etc.): lee el texto que aparece y da una instrucción en el cuadro de texto, como “Continúa”. Su significado está en [Motivos de detención](reference.md#motivos-de-detención).

## Enviaste algo y no avanza

El estado del envío aparece encima del cuadro de texto. Al pulsarlo, se abre la conversación con la IA que es tu punto de contacto.

- “Enviando…”, “En cola”, “Trabajando en ello…”, etc.: espera.
- “No enviado (motivo)”: lee el motivo, corrígelo y vuelve a enviarlo.
- “No se pudo confirmar si llegó”: abre la conversación y pulsa “Reenviar” o “Cancelar”.
- “No se pudo recibir una respuesta”: pulsa “Reenviar”. Los adjuntos no se reenvían, así que, si la solicitud tenía adjuntos, vuelve a escribirla y envíala. Si es por el límite de uso, espera a que se restablezca o elige otro modelo antes de enviar.
- “No se pudo iniciar el coordinador.”: consulta “Los agentes de IA no están disponibles”, más abajo.

## No sabes si una tarea está avanzando

- Si el tiempo de la fila “En curso” aumenta, la IA está trabajando.
- “La última salida es antigua”: no significa necesariamente que se haya detenido. Espera un poco y, si no cambia, pregunta en el cuadro de texto.
- “En cola” en la fila: se alcanzó el máximo de ejecuciones simultáneas y está esperando un hueco.
- “Espera a T12” en la fila: está esperando a que termine T12. Si T12 se detuvo, resuelve T12 primero.

## Reiniciaste el PC o entró en suspensión

Cuando inicias sesión en el PC, alpacawork se inicia solo y las tareas siguen como estaban. El trabajo que estaba en marcha antes de reiniciar se detiene. Abre las tareas que pasaron a “Requiere atención” y pulsa “Seguir con la misma IA”. No se reanudan solas.

Durante la suspensión, el trabajo no avanza. Un portátil se detiene al cerrar la tapa.

## La pantalla no se abre

Si aparece “No se puede acceder a este sitio web”, alpacawork no está en marcha. Inícialo y vuelve a cargar la página.

- Ejecuta `alpacawork start` en una terminal. Si instalaste alpacawork con la app de escritorio, consulta antes [Detener e iniciar](manage.md#detener-e-iniciar).

Si olvidaste la URL, consulta [Volver a abrir la pantalla](manage.md#volver-a-abrir-la-pantalla).

Desde otros dispositivos no se puede abrir `http://127.0.0.1:...`. Usa la URL `https://` de [Usarlo desde tu teléfono](remote.md#usarlo-desde-tu-teléfono) o de [un PC al que te conectas por SSH](manage.md#si-lo-instalaste-en-un-pc-al-que-te-conectas-por-ssh).

Si no se inicia desde que actualizaste Node.js, ejecuta `alpacawork setup` y presiona Enter.

## Aparece “Sin conexión” u otro aviso

- “Estás sin conexión”, “Esperando a que alpacawork responda.”: comprueba que alpacawork está en marcha (“La pantalla no se abre”, más arriba). Cuando vuelve la conexión, se recupera solo.
- “La versión de alpacawork cambió.”: pulsa “Recargar”.
- “Este equipo tiene mucha carga”: comprueba con “Ver” qué trabajo es pesado y reduce el máximo de ejecuciones simultáneas.

## Los agentes de IA no están disponibles

El estado aparece en “Configuración → Agentes”.

- “Sin sesión iniciada”: ejecuta el comando para iniciar sesión en una terminal del PC donde funciona alpacawork. Haz lo mismo si una tarea se ha detenido con “Sin sesión”.

  | Agente de IA | Comando |
  | --- | --- |
  | Claude Code | `claude auth login` |
  | Codex | `codex login` |
  | GitHub Copilot | `gh auth login` |
  | Antigravity | `agy login` |
  | Grok Build | `grok login` |
  | pi | Inicia `pi` y escribe `/login` |

- “No se encontró el ejecutable”: si la IA no está instalada, instálala. Después, cierra la configuración y vuelve a abrir “Configuración” → “Agentes”: alpacawork la encuentra sin necesidad de reiniciarlo. Si el mensaje sigue apareciendo, indica la ruta de la IA.

  1. En una terminal, ejecuta un comando como `command -v claude` y anota la ruta que aparece. En PowerShell de Windows, ejecuta `(Get-Command claude -CommandType Application | Select-Object -First 1).Source` en su lugar. Sustituye `claude` por el nombre del comando de la IA que usas (`codex` para Codex, `agy` para Antigravity). Si no aparece nada, mira dónde lo puso el instalador de la IA. El de Claude Code usa `~/.local/bin/claude` (`%USERPROFILE%\.local\bin\claude.exe` en Windows).
  2. Pulsa el nombre del proyecto, arriba a la izquierda de la pantalla → “Configuración” → “Agentes”, y abre la fila de esa IA.
  3. En “Ejecutable”, dentro de “Configuración de inicio”, escribe en “Otra ubicación” la ruta que anotaste y pulsa “Guardar”.

- “No hay ningún agente activado”: activa los agentes que vas a usar.

Después de arreglarlo, haz avanzar las tareas detenidas con “Seguir con la misma IA”.

## La instalación se detiene

Corrige la causa que aparece y vuelve a ejecutar el mismo comando: sigue desde donde se quedó.

- `requires Node >=24.16.0`: instala Node.js 24.24 o posterior y vuelve a ejecutarlo.
- `command not found`, o PowerShell dice que no reconoce el comando: vuelve a abrir la terminal. Si instalaste alpacawork con la app de escritorio, consulta [Detener e iniciar](manage.md#detener-e-iniciar).
- Errores al escribir archivos, `does not run as root`: ejecútalo sin `sudo`, con un Node.js instalado con nvm u otro gestor similar.
- `User service manager is unavailable`: en Linux, vuelve a iniciar sesión en el PC con el usuario que usa alpacawork y ejecútalo de nuevo. Cambiar de usuario con `su` o `sudo` no basta.

Si aparece otro mensaje, pégale a la IA el texto tal cual y pregúntale.

## Qué darle a la IA cuando le consultes

Inicia Claude Code o Codex en una terminal, llama a la skill de alpacawork (`/alpacawork` o `$alpacawork`) y pásale lo siguiente.

- El texto que apareció, tal cual. El número de la tarea (como T12)
- Qué hiciste justo antes de que ocurriera
- La salida de `alpacawork workspace url`

Informa de los errores en [Issues](https://github.com/alpacakit/alpacawork/issues). Las vulnerabilidades no las escribas en un Issue: comunícalas siguiendo los pasos de [SECURITY.md](https://github.com/alpacakit/alpacawork/blob/main/SECURITY.md).
