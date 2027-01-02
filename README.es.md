<p align="center">
  <a href="README.md">English</a> · <a href="README.ja.md">日本語</a> · <a href="README.zh-CN.md">简体中文</a> · <b>Español</b> · <a href="README.pt-BR.md">Português (Brasil)</a>
</p>

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/wordmark-dark.png">
    <img src="docs/images/wordmark.png" alt="alpacawork" width="380">
  </picture>
</h1>

<h3 align="center">Usa Claude Code, Codex y otros agentes compatibles desde un solo chat.</h3>

<p align="center">
  Escribe lo que quieres. Los agentes de IA de tu PC, como Claude Code y Codex, lo dividen en tareas y las ejecutan a la vez.<br/>
  Tú respondes las preguntas de la IA y revisas los resultados. También desde tu teléfono.
</p>

<p align="center">
  <a href="#instalar"><b>Instalar</b></a> ·
  <a href="#app-de-escritorio"><b>App de escritorio</b></a> ·
  <a href="docs/es/getting-started.md">Primeros pasos</a> ·
  <a href="docs/es/concept.md">Cómo funciona</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/alpacawork"><img alt="npm" src="https://img.shields.io/npm/v/alpacawork?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark-es.gif">
    <img src="docs/images/hero-es.gif" alt="Una petición escrita en un solo cuadro llega al coordinador, que crea tareas en tres proyectos (sitio web, app móvil, marketing) y asigna a cada una una IA como opus · high o gpt-5 · high; una tarea hace una pregunta, la respondes y todas terminan" width="640">
  </picture>
</p>

## ¿Qué es alpacawork?

alpacawork reúne a varias IA para sacar adelante el trabajo. Es una herramienta de orquestación de IA basada en tareas. Te permite coordinar Claude Code y Codex, con las cuentas que ya usas, desde un único cuadro de chat.

Solo tienes que pedirle el trabajo a la IA que atiende el chat, la coordinadora. Esta comprueba cómo va y transmite las instrucciones a las IA responsables de las tareas. Así puedes delegar tanto la división de tareas como las instrucciones detalladas.

<p align="center">
  <img src="docs/images/demo-dark-es.gif" alt="Un diagrama junto a la aplicación muestra cómo una solicitud se convierte en tres propuestas que Claude y Codex preparan en paralelo. Los cambios se piden en el mismo chat y llegan a la IA responsable de la tarea. Si una IA alcanza su límite, otra retoma el trabajo a partir del registro. Una conversación larga se compacta automáticamente y, si sigue creciendo, el trabajo continúa en una nueva. Eliges una opción para responder y revisas el resultado en el móvil antes de deslizar a la derecha para terminar." width="800">
</p>

### Pide

- Usa un solo cuadro de chat para pedir trabajo y cambios en [varios proyectos](docs/es/projects.md#añadir-proyectos).
- [Indica cómo hacerlo con tus palabras](docs/es/concept.md#indica-cómo-trabajar-con-tus-palabras). Por ejemplo, «Haz tres propuestas con modelos distintos».
- Usa tu cuenta de siempre, `CLAUDE.md`, las skills y MCP. [También admite Copilot y pi](docs/es/projects.md#las-ia-que-usas).
- Con dos skills más, la IA puede [usar un navegador y apps de escritorio](docs/es/browser-and-desktop.md), por ejemplo para comprobar las pantallas que hizo.

### El trabajo avanza

- Cada [tarea](docs/es/concept.md#el-trabajo-avanza-por-tareas-no-por-conversaciones) conserva su historial y sus resultados si cambias de IA o de chat.
- Si un error o un límite de uso detiene el trabajo, [cambia de IA y continúa desde ahí](docs/es/guide.md#tareas-detenidas).
- Con más turnos, [baja la precisión](https://arxiv.org/abs/2505.06120). La IA decide si compacta el chat o abre otro.

### Revisa

- Cuando necesita una decisión, la IA te [pregunta con opciones y una recomendación](docs/es/guide.md#responder-una-pregunta).
- Las preguntas y los [informes](docs/es/guide.md#revisar-un-informe) pueden incluir capturas o videos para ayudarte a decidir.
- Pide, responde y revisa resultados desde el [móvil](docs/es/remote.md#usarlo-desde-tu-teléfono). [Desliza](docs/es/guide.md#en-el-teléfono) para responder o terminar la revisión.

## Instalar

Para instalar la app de escritorio, ve a [App de escritorio](#app-de-escritorio).

Pega el siguiente texto en Claude Code o Codex, en tu PC. La IA instala alpacawork y te indica la URL de la pantalla de configuración inicial, que normalmente también se abre en tu navegador.

```text
Descarga la siguiente guía, léela completa y síguela para instalar alpacawork en este PC.
https://raw.githubusercontent.com/alpacakit/alpacawork/main/skills/alpacawork/references/setup.md
```

Para instalarlo con comandos, instala [Node.js](https://nodejs.org/es/download) 24.24 o posterior y ejecuta estas dos líneas en una terminal, en orden. La configuración inicial muestra lo que va a preparar y empieza cuando presionas Enter. En Windows, lee antes [Usarlo en Windows](docs/es/manage.md#usarlo-en-windows).

```sh
npm install -g alpacawork
alpacawork setup
```

Funciona en macOS (Apple silicon), Linux (x64) y Windows (x64, con alpacawork 0.2.0 o posterior). Después de instalarlo, sigue [Primeros pasos](docs/es/getting-started.md) para hacer tu primera solicitud.

### App de escritorio

La app de escritorio abre alpacawork en su propia ventana. Si alpacawork aún no está en este PC, la app lo instala por ti. También puede conectarse al alpacawork de otro PC.

1. Para ejecutar la IA en este PC, instala antes en él un agente de IA, como Claude Code o Codex, e inicia sesión desde su CLI ([qué necesita cada IA](docs/es/projects.md#las-ia-que-usas)). La app instala el Node.js que necesita alpacawork.
   - Windows: instala el agente directamente en Windows, no en WSL. Si toda tu carpeta de usuario se sincroniza (con OneDrive, por ejemplo), la app no puede instalar alpacawork. En ese caso, sigue antes [Instalar](#instalar) y guarda los datos en una carpeta que no se sincronice.
2. Descarga el archivo para tu PC. Los enlaces siempre descargan la versión más reciente.
   - Ubuntu o Debian: borra antes cualquier archivo anterior con el mismo nombre de la carpeta de descargas.

   | Tu PC | Descarga |
   |---|---|
   | Mac (Apple silicon) | [alpacawork-mac-arm64.dmg](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-mac-arm64.dmg) |
   | Windows (x64) | [alpacawork-win-x64.exe](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-win-x64.exe) |
   | Ubuntu o Debian (x64) | [alpacawork-linux-amd64.deb](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-linux-amd64.deb) |

3. Instala la app y ábrela.
   - Mac: abre el archivo descargado y, en la ventana que aparece, arrastra alpacawork a la carpeta Applications (Aplicaciones). Después, abre alpacawork desde esa carpeta.
   - Windows: ejecuta el archivo descargado. La app para Windows no está firmada, así que puede aparecer **Windows protegió su PC**. En ese caso, elige **Más información** y luego **Ejecutar de todas formas**. Después, abre alpacawork desde el menú Inicio.
   - Ubuntu o Debian: con el archivo en la carpeta de descargas, ejecuta esto en una terminal. Después, abre alpacawork desde la lista de aplicaciones.

     ```sh
     sudo apt install "$(xdg-user-dir DOWNLOAD)"/alpacawork-linux-amd64.deb
     ```

4. Si alpacawork aún no está en este PC, al abrir la app aparece una pantalla para elegir en qué PC se ejecuta la IA.
   - En este PC: elige **Ejecutar la IA en este PC**. Cuando se abra la pantalla de configuración inicial, continúa desde [Completar la configuración](docs/es/getting-started.md#3-completar-la-configuración) en la guía de primeros pasos.
   - En otro PC: sigue [Ejecutar la IA en otro PC](docs/es/server.md) para preparar ese PC y conectarte a él.

Para quitar alpacawork, la app o su configuración, consulta [Desinstalar](docs/es/manage.md#desinstalar).

### Abrir la pantalla

Para abrir la pantalla en el navegador, pídelo así en Claude Code o Codex (`$alpacawork` en Codex).

```text
/alpacawork abre la pantalla
```

En una terminal, también se abre con `alpacawork open`.

## Ten en cuenta

- **Es gratis (licencia MIT).** El uso de IA se factura según el plan que ya tienes con Claude Code, Codex u otro agente.
- **Se ejecuta en tu PC.** Mantén el PC encendido y configúralo para que no entre en suspensión mientras usas alpacawork.
- **Los agentes se ejecutan sin detenerse a pedir aprobación para usar herramientas.** Claude Code usa `bypassPermissions` y Codex usa `danger-full-access`. OpenCode aplica sus propios permisos de herramientas. Su configuración predeterminada permite muchas operaciones sin preguntar y, durante la ejecución, rechaza las que requieren aprobación. Puedes indicar en la [política del proyecto](docs/es/projects.md#política-del-proyecto) qué debe evitar la IA o qué debe consultarte antes.
- **Las tareas, las conversaciones y los archivos de resultados se guardan en tu PC.** alpacawork no los envía a ningún servidor externo gestionado por sus desarrolladores. Tus instrucciones a la IA y lo que la IA lee se envían al proveedor de la IA, igual que cuando usas cada agente de IA directamente ([más sobre el tratamiento de los datos](docs/es/manage.md#dónde-se-guardan-los-datos-y-qué-se-envía-fuera)).

## Documentación

- [Primeros pasos](docs/es/getting-started.md): instalar, pedir una tarea y revisarla
- [Índice de la documentación](docs/es/README.md): la lista de todas las páginas: cómo usarlo, la configuración, la solución de problemas y más
- Por favor, informa de los errores en [Issues](https://github.com/alpacakit/alpacawork/issues)
- Los anuncios de nuevas versiones se publican en X: [@codemafia0000](https://x.com/codemafia0000)

## Licencia

[Licencia MIT](LICENSE). La skill alpacawork-betterreport incluye [@resvg/resvg-wasm](https://www.npmjs.com/package/@resvg/resvg-wasm), con la [Mozilla Public License 2.0](skills/alpacawork-betterreport/scripts/vendor/resvg-wasm/LICENSE).
