# App de escritorio (prototipo)

La app de escritorio abre la pantalla de alpacawork en su propia ventana. Tus tareas y datos siguen en el servidor de alpacawork, como hasta ahora; la app se conecta a ese servidor.

Lo habitual es abrir la pantalla en el navegador ([Abrir la pantalla](../../README.es.md#abrir-la-pantalla)). La pantalla del navegador también se puede instalar como app, con “Instalar” en Chrome o Edge o con “Añadir al Dock” en Safari ([Volver a abrir la pantalla](manage.md#volver-a-abrir-la-pantalla)). La app de escritorio de esta página es otra app distinta.

Esta página es para quien compila y usa la app de escritorio. Cómo está hecha la app y cómo desarrollarla se explica en el [README para desarrolladores de la app de escritorio](../../apps/desktop/README.md) (en inglés).

## Dos prototipos

| | App solo de conexión | App con servidor incluido |
|---|---|---|
| Qué hace | Se conecta a un servidor de alpacawork en marcha | Lo mismo y, además, prepara un servidor en este PC con “Preparar un servidor en este equipo” |
| Qué necesita el PC donde la usas | Un servidor preparado con `alpacawork setup` (o la URL de un servidor de otro PC) | Nada (ni Node.js ni npm) |
| Dónde se puede compilar | Linux (x64), macOS, Windows (x64) | Linux (x64, glibc), macOS (Apple silicon) |
| Qué genera la compilación | Un ejecutable, una .app de macOS o un instalador .exe de Windows | Un paquete Debian (.deb) en Linux y una .app en macOS |

## Estado actual

- Aún no hay instaladores. Compilas la app desde el código fuente del repositorio tú mismo.
- El inicio y la conexión de la app solo de conexión solo se han comprobado en Linux (x64). No se ha comprobado su uso en macOS ni la conexión a un servidor de otro PC.
- La versión de Windows y su instalador NSIS los compila CI desde el mismo código. Todavía no se ha comprobado el inicio ni la conexión en Windows.
- Se compiló el paquete Debian de Linux x64 y se probó la app con un gestor de servicios de prueba. La compilación y el uso de la .app de macOS están pendientes.
- Ninguno de los dos prototipos incluye descargas firmadas ni actualización automática de la app.

## Preparar

Instala lo siguiente en el PC donde compilas. Aunque vayas a usar la app con servidor incluido en otro PC, se compila en este.

1. Instala las herramientas de compilación: Node.js 24.16 o posterior, pnpm, [rustup](https://rustup.rs/) y las bibliotecas del sistema que usa Tauri. Los paquetes que hay que instalar en Ubuntu o Debian están en el [README para desarrolladores de la app de escritorio](../../apps/desktop/README.md#prerequisites) (en inglés).

   En Windows, instala las [herramientas de compilación de Microsoft C++](https://visualstudio.microsoft.com/visual-cpp-build-tools/) con la carga de trabajo «Desarrollo para el escritorio con C++». Windows 11 ya incluye WebView2, que dibuja la ventana de la app.
2. Obtén el repositorio e instala sus dependencias en la raíz.

   ```sh
   git clone https://github.com/alpacakit/alpacawork.git alpacawork-source
   cd alpacawork-source
   pnpm install
   ```

3. Para la app solo de conexión, instala el servidor en el PC donde la usas: instala alpacawork como en [Instalar](../../README.es.md#instalar), hasta `alpacawork setup`. La app con servidor incluido no lo necesita.

## Iniciar la app solo de conexión

En Linux, compila la app en la raíz del repositorio y ejecútala. La primera compilación tarda unos minutos.

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

Después, basta con `./target/release/alpacawork-desktop` para iniciarla.

En macOS, sigue las [instrucciones del paquete de la app](../../apps/desktop/README.md#macos-app-bundle) (en inglés).

En Windows, compila la app y su instalador desde un Developer PowerShell en la raíz del repositorio. La primera compilación tarda unos minutos y usa las herramientas de compilación de C++ y WebView2 que Windows 11 ya tiene.

```powershell
pnpm --filter @alpacawork/desktop tauri build --bundles nsis
```

El instalador se crea en `target\release\bundle\nsis\`. Ejecútalo, instala la app y ábrela desde el menú Inicio. Para probarla sin instalador, `pnpm --filter @alpacawork/desktop tauri build --no-bundle` crea `target\release\alpacawork-desktop.exe`, que puedes abrir directamente.

Cuando se inicie, sigue con “Conectar” más abajo.

## Compilar e instalar la app con servidor incluido

Sitúate en el commit que contiene este prototipo y ejecuta esto en la raíz del repositorio. La compilación descarga dependencias y Node.js, así que necesita conexión a la red.

```sh
pnpm --filter @alpacawork/desktop build:preview
```

El resultado queda aquí:

- Linux: un .deb en `target/release/bundle/deb/`. En el PC donde la usas, instálalo con `sudo apt install ./<nombre del archivo>.deb` e inicia la app desde tu lista de aplicaciones.
- macOS: `target/release/bundle/macos/alpacawork.app`. Muévela a la carpeta Aplicaciones y ábrela.

La app incluye el servidor de alpacawork del mismo commit que el código fuente y Node.js 24 oficial.

## Usar este equipo (app con servidor incluido)

Al iniciar la app por primera vez, se abre «Configuración de conexión» si este equipo aún no tiene un servidor instalado. También puedes abrirla desde la pantalla de espera. Elige «Preparar un servidor en este equipo» y pulsa «Preparar y conectar»:

- Si hay un servidor en marcha, lo usa tal cual.
- Si un servidor instalado antes está detenido, lo inicia.
- Si todavía no hay ninguno, instala para tu usuario su Node.js, el servidor y las skills gestionadas, e inicia el servidor como servicio del usuario. La primera vez puede tardar unos minutos.

El servidor que instala es el mismo que se instala con `alpacawork setup` en [Instalar](../../README.es.md#instalar). Dónde se guardan los datos ([Dónde se guardan los datos y qué se envía fuera](manage.md#dónde-se-guardan-los-datos-y-qué-se-envía-fuera)) y cómo se inicia el servidor tampoco cambian. El servidor sigue en marcha después de cerrar la app.

Si la preparación falla, lee el mensaje de la pantalla y vuelve a pulsar “Preparar y conectar”; continúa desde donde se detuvo. Para conectarte a un servidor de otro PC, introduce su URL en la misma ventana (ver “Conectar” más abajo).

La app no hace lo siguiente:

- Instalar agentes de IA ni iniciar sesión en ellos. Instala Claude Code, Codex u otro agente e inicia sesión por tu cuenta ([Antes de empezar](getting-started.md#antes-de-empezar)).
- Actualizar el servidor automáticamente ni sustituir un servidor que ya existe.

## Usarla en otro PC

Para instalar el servidor en otro PC, siguen sirviendo los pasos con npm de [Instalar](../../README.es.md#instalar). Conéctate al servidor de ese PC introduciendo su URL como en “Conectar” más abajo.

## Conectar

Si no hay una URL guardada, la app busca el servidor en ejecución en este equipo. Si al iniciarse no logra conectarse, sigue intentándolo. Elige «Reintentar ahora» para comprobar de inmediato o «Configuración de conexión» para cambiar la dirección.

En Windows, el servidor se ejecuta en Ubuntu en WSL2 y la app no puede buscarlo por sí misma. El primer inicio abre «Configuración de conexión» con «Usar una URL de servidor», y la URL guardada se usa en los siguientes inicios.

1. Averigua la URL del servidor al que te vas a conectar. Para el servidor de este PC, ejecuta esto en una terminal y usa la URL de `localUrl`.

   ```sh
   alpacawork workspace url
   ```

   Para conectarte a un servidor de otro PC, configúralo primero como en [Usarlo desde tu teléfono](remote.md#usarlo-desde-tu-teléfono); luego ejecuta el mismo comando en ese PC y usa la URL de `publicUrl` (está vacía hasta hacer esa configuración).

   En Windows, ejecuta el mismo comando en la terminal de Ubuntu. Su dirección, como `http://127.0.0.1:5499/`, se abre desde Windows mientras Ubuntu esté en marcha ([Usarlo en Windows](manage.md#usarlo-en-windows)).
2. En “Configuración de conexión”, elige “Usar una URL de servidor”, introduce la dirección y pulsa “Guardar y conectar”. La URL debe empezar por `http://` o `https://` y no contener nombre de usuario ni contraseña. La ventana de configuración se muestra en el idioma del sistema operativo (en inglés, “Use a server URL” y “Save and connect”).
3. La app usa la URL guardada también en los siguientes inicios.

La conexión automática vuelve a encontrar el mismo espacio de trabajo cuando cambia el puerto. Si se pueden perder cambios sin guardar, la app pide confirmación antes de cambiar de conexión. Una URL introducida a mano se usa tal cual hasta que la cambies.

## Después de empezar a usarla

La pantalla se usa igual que en el navegador. Estas son las diferencias:

- Notificaciones: no llegan notificaciones push. Mientras la app está abierta, las tareas que esperan por ti aparecen en “Por revisar” en la pantalla. Para enterarte cuando no estás, configura [Recibir notificaciones](remote.md#recibir-notificaciones) en el navegador o en el teléfono.
- Configurar el teléfono: abre “Configuración (el engranaje) → App y teléfono” en la pantalla del navegador.
- Actualizaciones: actualiza el alpacawork instalado con npm como en [Actualizar](manage.md#actualizar). Eso no actualiza la app en sí; para actualizarla, actualiza el repositorio y vuelve a compilarla. No se ha comprobado cómo actualizar un servidor instalado por la app con servidor incluido.
- Para recargar, elige «alpacawork → Reload» o pulsa ⌘R en macOS o Ctrl+R en Windows y Linux. La app pide confirmación si al recargar puedes perder cambios sin guardar.
- Enlaces y archivos: los comandos y enlaces de una tarea se abren en tu navegador predeterminado. En macOS y Windows, arrastra archivos desde el Finder o el Explorador a la ventana para adjuntarlos a la entrada; un archivo soltado nunca sustituye la pantalla.

## Si no se conecta

- Puedes abrir “Configuración de conexión” en cualquier momento desde el menú de la app, “alpacawork → Connection Settings…” (`Ctrl+,`).
- Si ves “No se encontró un servidor local del alpacawork activo”, inicia el servidor con `alpacawork start` y elige “Conectar automáticamente a este equipo”, o introduce su URL.
- En Windows, si la app sigue esperando, abre Ubuntu y ejecuta `alpacawork start`; después comprueba que la URL guardada coincide con la que muestra `alpacawork workspace url`. La configuración de conexión de Windows no ofrece «Conectar automáticamente a este equipo».
- Si sigue apareciendo «Esperando al servidor», comprueba si el servidor está en marcha. Para corregir una URL guardada, abre «Configuración de conexión». Para volver a este equipo, elige «Conectar automáticamente a este equipo» y pulsa «Guardar y conectar».
- Si falla la preparación del Node.js incluido, vuelve a compilar la app o introduce la URL de un servidor.
- Si la preparación falla, consulta el último error en `~/.local/share/alpacawork/desktop-setup/last-error.log`. Si ya existe una skill de alpacawork, revisa la instalación en una terminal o introduce la URL de un servidor.
- “Otra preparación sigue en curso” (app con servidor incluido): espera a que termine la otra preparación y vuelve a intentarlo.
- “Se guardó la conexión. Reinicia la aplicación para conectar.”: cierra la app y vuelve a iniciarla.
- Si aún no se abre, abre la pantalla en el navegador. Para problemas del servidor, consulta [Solución de problemas](troubleshooting.md).
