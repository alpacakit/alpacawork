# Adaptarlo a tu trabajo

Cómo decidir los proyectos, la política y las IA que usas. Todos los ajustes de esta página los cambia la IA si se lo pides en el cuadro de texto (solo el inicio de sesión en la IA y las claves de API tienes que hacerlos tú).

## Usarlo con un repositorio existente

Elige la carpeta de ese repositorio como “Carpeta de trabajo” del proyecto. No hace falta mover nada. La IA sigue leyendo los `AGENTS.md` y `CLAUDE.md` de la carpeta como siempre.

Para cambiarla después: pulsa el nombre del proyecto arriba a la izquierda → “Configuración” → “Proyectos” → el proyecto → “Elegir” en “Carpeta de trabajo” → “Guardar” (si ese proyecto está seleccionado, también puedes pulsar el engranaje en su fila del menú).

La IA modifica archivos sin pedir confirmación. Si haces un commit antes de empezar, podrás distinguir los cambios de la IA y deshacerlos.

## Añadir proyectos

Crea un proyecto por repositorio. Pulsa el nombre del proyecto arriba a la izquierda → “Nuevo proyecto”, escribe el nombre y la carpeta de trabajo, y pulsa “Crear”.

Cada proyecto tiene un “Resumen”, una frase que dice para qué sirve. La IA lo lee para elegir el proyecto de una solicitud que no dice a cuál corresponde, y todas las IA que trabajan en el proyecto lo reciben. Mientras el resumen esté vacío, la IA lo escribe la próxima vez que coloca una solicitud en el proyecto. Puedes cambiarlo en la configuración del proyecto.

Para poner un proyecto dentro de otro, elige ese otro en “Proyecto superior”, en la configuración del proyecto, y pulsa “Guardar”. A partir de entonces también se le aplican la política y los ajustes del proyecto que lo contiene. Para sacarlo, elige “Primer nivel (sin proyecto superior)”.

Los proyectos que ya no uses se pueden archivar desde el final de la configuración del proyecto.

## Política del proyecto

Escribe con frases normales, en “Política del proyecto” de la configuración del proyecto, lo que dejas en manos de la IA, lo que quieres que te pregunte antes y lo que no debe hacer. Llega a todas las IA de ese proyecto.

Lo que quieras en todos los proyectos, escríbelo en “Política global”, arriba en “Configuración → Política”. En la misma pestaña aparecen las políticas de todos los proyectos, para leerlas y editarlas juntas. Si se contradicen, prevalece la política del proyecto. En un proyecto dentro de otro, prevalece la del proyecto interior.

Sirve básicamente para lo mismo que `AGENTS.md`. En la política, escribe las instrucciones que quieres que la IA lea solo cuando usa alpacawork.

```text
Cómo trabajar: antes de hacer un cambio que afecte al aspecto, muestra un ejemplo y pregunta
Lo que dejo en tus manos: decide sin preguntar cómo trabajar, las pruebas y la limpieza, e informa
Lo que no debes hacer: hacer push a GitHub o publicar sin aprobación
```

La política es algo que la IA se compromete a cumplir, no un mecanismo que la frene. Si quieres limitar lo que la IA puede tocar, usa un PC o un usuario del sistema operativo aparte para el trabajo.

## Las IA que usas

| Agente de IA | Qué necesita |
| --- | --- |
| Claude Code | Haber iniciado sesión en su CLI o una [clave de API](#pasar-claves-de-api) |
| Codex | Haber iniciado sesión en su CLI (`codex login`) |
| GitHub Copilot | Haber iniciado sesión en GitHub CLI (`gh auth login`). El agente viene incluido |
| Antigravity (`agy`) | Haber iniciado sesión (`agy login`) |
| Grok Build, pi | Haber iniciado sesión o una [clave de API](#pasar-claves-de-api) |
| OpenCode (`opencode`) | Un proveedor de [OpenCode 2](https://opencode.ai/docs/) configurado en el equipo del servidor |

alpacawork ejecuta la CLI oficial de Antigravity en modo sin interfaz, tal como permiten las [condiciones de Antigravity](https://antigravity.google/terms/). Gemini 4 Hydrogen está disponible en el plan gratuito. Consulta la [lista de modelos de Google](https://antigravity.google/docs/models) para saber qué planes incluyen Gemini 4 Neon.

Para que Antigravity encuentre la skill de alpacawork, añade la ruta absoluta de `~/.agents/skills` a `entries` en `~/.gemini/config/skills.json`. Consulta el [ejemplo de configuración de Google](https://antigravity.google/docs/customization-discovery?tab=cli#share-customizations-across-projects).

Activa las IA que vas a usar en “Configuración → Agentes” y pulsa “Guardar”. Si “Predeterminado de responsables y miembros”, en “Configuración → Asignación de modelos”, ya indica modelos, solo se usan esos, así que añade también allí un modelo de la IA nueva. Si quieres repartirlas según el trabajo, escríbelo en la política (“Implementación con Codex, revisión con Claude Code”).

Si el proveedor requiere iniciar sesión, abre OpenCode 2 en el equipo del servidor y usa `/connect`. OpenCode usa su modelo configurado, salvo que elijas un `provider/model` en alpacawork. Añade `#variante` para elegir una variante del modelo. OpenCode aplica sus [permisos de herramientas](https://opencode.ai/docs/permissions/) y rechaza las solicitudes de aprobación durante la ejecución.

Después de conectar OpenCode Go, abre Configuración → Agentes, abre la fila `opencode`, añade los dos modelos de abajo con “Añadir un modelo” y guarda. Luego abre Configuración → Asignación de modelos, añade el modelo correspondiente en cada uno de estos lugares y guarda.

- Predeterminado de responsables y miembros: `opencode-go/glm-5.3#high`
- Coordinador: `opencode-go/glm-5.3-flash#low`

Para usar OpenCode solo cuando las otras IA no estén disponibles, colócalo después de ellas. Cuando se agota el cupo de OpenCode Go, la ejecución de OpenCode falla y el trabajo no pasa a la siguiente IA. Puedes añadir el perfil de OpenCode y los modelos disponibles en `config.yaml`. Elige el orden y el modelo de cada rol en Configuración. [Ejemplo de configuración de OpenCode Go](../opencode-go.yaml)

Con pi también puedes crear un agente que funcione con un modelo local.

Se usan tus suscripciones y configuraciones actuales de las IA tal como están. El coste también es el de tu plan.

## Elegir el modelo

Junto al botón de enviar del cuadro de texto ves el modelo que usa la IA que es tu punto de contacto (por ejemplo `opus(low)`). Al pulsarlo y después pulsar el engranaje se abre “Coordinador” en “Configuración → Asignación de modelos”, donde eliges esa IA y las que se usan después si no está disponible. En la misma pantalla, los modelos para las tareas, y su orden, se configuran en “Predeterminado de responsables y miembros”. Para usar otros en un tipo de trabajo, configúralos en “Modelos por tipo de trabajo”. Para usar otro modelo en un trabajo concreto, indícalo en la solicitud o en la política (“Haz este trabajo con opus”). Una conversación que pasó a la siguiente IA por un límite de uso o de capacidad sigue con esa IA. Para volver a la primera IA, pulsa “Borrar conversación” o cambia esa fila en la configuración.

Qué modelos y opciones están disponibles se configura en “Configuración → Agentes”. En las IA que eligen modelos de una lista (Claude Code, Codex, Antigravity y Grok Build), abre la fila, activa los modelos que vas a usar en la lista “Modelos”, elige el “Modelo preseleccionado” y pulsa “Guardar” (pulsa “Actualizar” para obtener la lista más reciente). Si quieres escribir la lista a mano, pulsa “Duplicar y editar”: se abrirá una confirmación y, al pulsar ahí “Duplicar y editar”, se crea una copia personalizada que puedes editar a mano manteniendo la IA original actualizada desde la lista. En las IA donde escribes los modelos libremente (GitHub Copilot, pi, OpenCode y las IA personalizadas), escribe el nombre en “Añadir un modelo”, pulsa “Añadir” y luego “Guardar”.

## Pasar claves de API

No escribas las claves en el cuadro de texto ni en la pantalla; escríbelas tú en un archivo. Este método no sirve para Codex: inicia sesión con `codex login`.

1. Pulsa el nombre del proyecto, arriba a la izquierda de la pantalla → “Configuración” → “General”, y comprueba la ruta en “Archivo de entorno”, dentro de “Otros” (normalmente `~/.config/alpacawork/env`).
2. Ejecuta esto en una terminal para preparar un archivo que solo tú puedas leer. Si la ruta del paso 1 es distinta, sustituye `~/.config/alpacawork` por esa carpeta en las tres líneas.

   ```sh
   mkdir -p ~/.config/alpacawork
   touch ~/.config/alpacawork/env
   chmod 600 ~/.config/alpacawork/env
   ```

3. Abre el archivo y escribe un `NOMBRE=clave` por línea: `ANTHROPIC_API_KEY=...` para Claude Code o `XAI_API_KEY=...` para Grok Build.
4. Abre la fila de la IA en “Configuración” → “Agentes” y comprueba que el nombre está en “Variables de entorno que se pasan”, dentro de “Configuración de inicio”. Si no está, añádelo y pulsa “Guardar”.
5. Reinicia alpacawork ([Detener e iniciar](manage.md#detener-e-iniciar)). Si en “Archivo de entorno” aparece “(número) variables definidas”, el archivo se ha leído.

## Cuántas se ejecutan a la vez

Al principio se ejecutan hasta 8 IA a la vez. Si consumes demasiado de tu límite de uso, reduce “Máximo de ejecuciones simultáneas” en “Configuración → General” → “Opciones avanzadas” y pulsa “Guardar”.
