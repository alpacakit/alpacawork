# App de escritorio (prototipo)

La app de escritorio abre la pantalla de alpacawork en su propia ventana. Tus tareas y datos siguen en el servidor de alpacawork, como hasta ahora; la app se conecta a ese servidor.

Lo habitual es abrir la pantalla en el navegador ([Abrir la pantalla](../../README.es.md#abrir-la-pantalla)). La pantalla del navegador también se puede instalar como app, con “Instalar” en Chrome o Edge o con “Añadir al Dock” en Safari ([Volver a abrir la pantalla](manage.md#volver-a-abrir-la-pantalla)). La app de escritorio de esta página es otra app distinta.

Esta página es para quien compila y usa la app de escritorio. Cómo está hecha la app y cómo desarrollarla se explica en el [README para desarrolladores de la app de escritorio](../../apps/desktop/README.md) (en inglés).

## Dos prototipos

| | App solo de conexión | App con servidor incluido |
|---|---|---|
| Qué hace | Se conecta a un servidor de alpacawork en marcha | Lo mismo y, además, prepara un servidor en este PC con “Preparar un servidor en este equipo” |
| Qué necesita el PC donde la usas | Un servidor preparado con `alpacawork setup` (en Windows, dentro de Ubuntu en WSL2), o la URL de un servidor de otro PC | Nada (ni Node.js ni npm) |
| Dónde se puede compilar | Linux (x64), macOS, Windows 11 (x64) | Linux (x64, glibc), macOS (Apple silicon) |
| Qué genera la compilación | Un ejecutable en Linux, una .app en macOS o un instalador NSIS (.exe) en Windows | Un paquete Debian (.deb) en Linux y una .app en macOS |

## Estado actual

- Aún no se distribuyen instaladores. Compilas la app desde el código fuente del repositorio tú mismo.
- El inicio y la conexión de la app solo de conexión solo se han comprobado en Linux (x64). Su uso en macOS y en Windows (compilación del instalador NSIS, inicio desde el menú Inicio, conexión a un servidor en WSL2 y uso diario), así como la conexión a un servidor de otro PC, no se ha comprobado en equipos reales.
- Se compiló el paquete Debian de Linux x64 y se probó la app con un gestor de servicios de prueba. La compilación y el uso de la .app de macOS están pendientes. La app con servidor incluido no incluye Windows.
- Ninguno de los dos prototipos incluye descargas firmadas ni actualización automática de la app.

## Preparar

Instala lo siguiente en el PC donde compilas. Aunque vayas a usar la app con servidor incluido en otro PC, se compila en este.

1. Instala las herramientas de compilación: Git, Node.js 24.16 o posterior, pnpm, [rustup](https://rustup.rs/) y las herramientas del sistema que usa Tauri ([requisitos previos de Tauri](https://v2.tauri.app/start/prerequisites/)).
   - En Ubuntu o Debian, instala los paquetes indicados en el [README para desarrolladores de la app de escritorio](../../apps/desktop/README.md#prerequisites) (en inglés).
   - En Windows 11 (x64), instala Git, Node.js, pnpm, rustup y Microsoft C++ Build Tools (Visual Studio Build Tools con la carga de trabajo «Desarrollo para el escritorio con C++») en Windows. Microsoft Edge WebView2 viene preinstalado en Windows 11; si falta, instala WebView2 Runtime.
2. Obtén el repositorio en la rama del prototipo (`desktop-tauri-window-and-connection`, ya que la app de escritorio aún no está en `main`) e instala sus dependencias en la raíz (en Windows, ejecútalo en PowerShell).

   ```sh
   git clone --branch desktop-tauri-window-and-connection https://github.com/alpacakit/alpacawork.git alpacawork-source
   cd alpacawork-source
   ```

   En Windows, instala las dependencias de compilación de la aplicación desde PowerShell con este comando.

   ```powershell
   pnpm --filter @alpacawork/desktop install --frozen-lockfile --os=win32 --cpu=x64
   ```

   En Linux y macOS, ejecuta `pnpm install` desde la raíz del repositorio.

3. Para la app solo de conexión, prepara el servidor en el PC donde la usas. Si ya puedes conectarte a un servidor en otro PC, omite este paso. La app con servidor incluido no lo necesita (solo Linux y macOS).
   - En Linux o macOS, instala alpacawork como en [Instalar](../../README.es.md#instalar), hasta `alpacawork setup`.
   - En Windows, el servidor se ejecuta dentro de Ubuntu en WSL2, no en el propio Windows. Si alpacawork ya está instalado y en marcha en Ubuntu, omite este paso y no lo reinstales.
     - **Si aún no tienes Ubuntu en WSL2 (PowerShell como administrador):** ejecuta `wsl --install -d Ubuntu`, reinicia Windows si hace falta y crea tu usuario de Ubuntu al iniciarlo por primera vez (consulta la [guía oficial de instalación de WSL de Microsoft](https://learn.microsoft.com/windows/wsl/install)). Si Ubuntu ya está instalado, omite este paso.
     - **Instala Node.js dentro de Ubuntu (Ubuntu en WSL2):** un Ubuntu recién instalado no trae Node.js ni npm. Instala Node.js 24.16 o posterior dentro de Ubuntu con un método que permita ejecutar `npm install -g` sin `sudo` (por ejemplo, un gestor de versiones como `nvm`, `fnm` o `mise`; consulta la [guía oficial de descarga de Node.js para Linux](https://nodejs.org/en/download)). Luego ejecuta `node -v` y `command -v node npm` en Ubuntu para confirmar que la versión es 24.16 o posterior y que las rutas están dentro de Ubuntu (sin empezar por `/mnt/`, que apunta a Windows).
     - **Instala y configura el servidor (Ubuntu en WSL2):** sigue [Usarlo en Windows](manage.md#usarlo-en-windows) e [Instalar](../../README.es.md#instalar) dentro de Ubuntu hasta completar `npm install -g alpacawork` y `alpacawork setup`. No hace falta un agente de IA para `alpacawork setup`, pero antes de encargar trabajo necesitas instalar e iniciar sesión en un comando de IA compatible dentro de Ubuntu ([Antes de empezar](getting-started.md#antes-de-empezar)). Cuando termine `alpacawork setup`, guarda la URL que muestra y úsala para conectar la app de escritorio en “Conectar” más abajo (en lugar de abrirla en un navegador de Windows).

## Iniciar la app solo de conexión

En Linux, compila la app en la raíz del repositorio y ejecútala. La primera compilación tarda unos minutos.

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

Después, basta con `./target/release/alpacawork-desktop` para iniciarla.

En macOS, sigue las [instrucciones del paquete de la app](../../apps/desktop/README.md#macos-app-bundle) (en inglés).

En Windows 11 (x64), compila e inicia la app en Windows, y ejecuta el servidor dentro de Ubuntu en WSL2:

1. **En Windows (PowerShell):** en la raíz del repositorio, compila el instalador NSIS. La primera compilación tarda unos minutos.

   ```powershell
   pnpm --filter @alpacawork/desktop tauri build --bundles nsis
   ```

   Esto crea un instalador NSIS (`*-setup.exe`) en `target/release/bundle/nsis/`. Ejecútalo para instalar la app y luego abre **alpacawork** desde el menú Inicio.
2. **En Ubuntu (WSL2):** abre Ubuntu desde el menú Inicio y deja abierta una ventana de Ubuntu mientras uses alpacawork. Si alpacawork ya está instalado, no lo reinstales; comprueba si el servidor está en marcha con `alpacawork status` y ejecuta `alpacawork start` si está detenido. Usa la URL que mostró `alpacawork setup` o ejecuta `alpacawork workspace url` en Ubuntu y anota la URL de `localUrl` (por ejemplo, `http://127.0.0.1:43127/`).

Cuando se inicie la app, sigue con “Conectar” más abajo.

## Compilar e instalar la app con servidor incluido

Este prototipo es solo para Linux (x64, glibc) y macOS (Apple silicon); Windows no está incluido.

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

En Linux o macOS, si no hay una URL guardada, la app busca el servidor en ejecución en este equipo. En Windows, el servidor se ejecuta dentro de Ubuntu en WSL2, por lo que «Conectar automáticamente a este equipo» no aparece; al iniciar la app por primera vez, se abre «Configuración de conexión» para que introduzcas la URL obtenida en Ubuntu en «Usar una URL de servidor». Si al iniciarse no logra conectarse, sigue intentándolo. Elige «Reintentar ahora» para comprobar de inmediato o «Configuración de conexión» para cambiar la dirección.

1. Averigua la URL del servidor al que te vas a conectar. Para el servidor de este PC, ejecuta esto en una terminal (en Windows, dentro de Ubuntu en WSL2) y usa la URL de `localUrl`.

   ```sh
   alpacawork workspace url
   ```

   Para conectarte a un servidor de otro PC, configúralo primero como en [Usarlo desde tu teléfono](remote.md#usarlo-desde-tu-teléfono); luego ejecuta el mismo comando en ese PC y usa la URL de `publicUrl` (está vacía hasta hacer esa configuración).
2. En “Configuración de conexión”, elige “Usar una URL de servidor”, introduce la dirección y pulsa “Guardar y conectar”. La URL debe empezar por `http://` o `https://` y no contener nombre de usuario ni contraseña. La ventana de configuración se muestra en el idioma del sistema operativo (en inglés, “Use a server URL” y “Save and connect”).
3. La app usa la URL guardada también en los siguientes inicios.

La conexión automática (Linux y macOS) vuelve a encontrar el mismo espacio de trabajo cuando cambia el puerto. Si se pueden perder cambios sin guardar, la app pide confirmación antes de cambiar de conexión. Una URL introducida a mano (también en Windows) se usa tal cual hasta que la cambies.

## Después de empezar a usarla

La pantalla se usa igual que en el navegador. Estas son las diferencias:

- Notificaciones: no llegan notificaciones push. Mientras la app está abierta, las tareas que esperan por ti aparecen en “Por revisar” en la pantalla. Para enterarte cuando no estás, configura [Recibir notificaciones](remote.md#recibir-notificaciones) en el navegador o en el teléfono.
- Configurar el teléfono: abre “Configuración (el engranaje) → App y teléfono” en la pantalla del navegador.
- Actualizaciones: actualiza el alpacawork instalado con npm como en [Actualizar](manage.md#actualizar). Eso no actualiza la app en sí; para actualizarla, actualiza el repositorio y vuelve a compilarla. No se ha comprobado cómo actualizar un servidor instalado por la app con servidor incluido.
- Para recargar, elige «alpacawork → Reload» o pulsa ⌘R en macOS o Ctrl+R en Linux y Windows. La app pide confirmación si al recargar puedes perder cambios sin guardar.

## Si no se conecta

- Puedes abrir “Configuración de conexión” en cualquier momento desde el menú de la app, “alpacawork → Connection Settings…” (`Ctrl+,`).
- En Windows (WSL2), si el servidor se ha detenido (por ejemplo, tras reiniciar Windows o cerrar todas las ventanas de Ubuntu): abre Ubuntu desde el menú Inicio y deja abierta una ventana de Ubuntu. Si sigue sin conectarse, ejecuta `alpacawork start` en Ubuntu. La pantalla de espera reintenta automáticamente, o puedes elegir «Reintentar ahora» (`Ctrl+R`).
- En Windows (WSL2), si ha cambiado el puerto del servidor: ejecuta `alpacawork workspace url` en Ubuntu y compara `localUrl` con la URL que aparece actualmente en «Configuración de conexión» (desde la pantalla de espera o «alpacawork → Connection Settings…», `Ctrl+,`). Si son distintas, introduce la nueva URL y pulsa «Guardar y conectar».
- En Linux o macOS, si ves “No se encontró un servidor local del alpacawork activo”, inicia el servidor con `alpacawork start` y elige “Conectar automáticamente a este equipo”, o introduce su URL.
- Si sigue apareciendo «Esperando al servidor», comprueba si el servidor está en marcha. Para corregir una URL guardada, abre «Configuración de conexión». En Linux o macOS, para volver al servidor de este equipo, elige «Conectar automáticamente a este equipo» y pulsa «Guardar y conectar» (en Windows, introduce en su lugar la URL obtenida en Ubuntu).
- Si falla la preparación del Node.js incluido, vuelve a compilar la app o introduce la URL de un servidor.
- Si la preparación falla, consulta el último error en `~/.local/share/alpacawork/desktop-setup/last-error.log`. Si ya existe una skill de alpacawork, revisa la instalación en una terminal o introduce la URL de un servidor.
- “Otra preparación sigue en curso” (app con servidor incluido): espera a que termine la otra preparación y vuelve a intentarlo.
- “Se guardó la conexión. Reinicia la aplicación para conectar.”: cierra la app y vuelve a iniciarla.
- Si aún no se abre, abre la pantalla en el navegador. Para problemas del servidor, consulta [Solución de problemas](troubleshooting.md).
