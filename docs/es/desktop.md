# App de escritorio (prototipo)

La app de escritorio abre la pantalla de alpacawork en su propia ventana. Tus tareas y datos siguen en el servidor de alpacawork, como hasta ahora; la app solo se conecta a ese servidor.

Lo habitual es abrir la pantalla en el navegador ([Abrir la pantalla](../../README.es.md#abrir-la-pantalla)). La pantalla del navegador también se puede instalar como app, con “Instalar” en Chrome o Edge o con “Añadir al Dock” en Safari ([Volver a abrir la pantalla](manage.md#volver-a-abrir-la-pantalla)). La app de escritorio de esta página es otra app distinta.

## Estado actual

- Aún no hay instaladores. Compilas la app desde el código fuente del repositorio y la inicias tú.
- El inicio y la conexión solo se han comprobado en Linux (x64). No se ha comprobado su uso en macOS ni en Windows, ni la conexión a un servidor de otro PC.
- Con el `alpacawork` publicado (0.1.11 y anteriores), la app no puede conectarse sola al servidor local. Introduce la URL del servidor (ver “Conectar” más abajo).

## Preparar

1. Instala el servidor. Instala alpacawork como en [Instalar](../../README.es.md#instalar), hasta `alpacawork setup`.
2. Instala las herramientas de compilación: Node.js 24.16 o posterior, pnpm, [rustup](https://rustup.rs/) y las bibliotecas del sistema que usa Tauri. Los paquetes que hay que instalar en Ubuntu o Debian están en el [README para desarrolladores de la app de escritorio](../../apps/desktop/README.md#prerequisites) (en inglés).
3. Obtén el repositorio e instala sus dependencias en la raíz.

   ```sh
   git clone https://github.com/alpacakit/alpacawork.git
   cd alpacawork
   pnpm install
   ```

## Iniciar

En Linux, compila la app en la raíz del repositorio y ejecútala. La primera compilación tarda unos minutos.

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

Después, basta con `./target/release/alpacawork-desktop` para iniciarla.

En macOS, sigue las [instrucciones del paquete de la app](../../apps/desktop/README.md#macos-app-bundle) (en inglés).

## Conectar

Si no hay una URL guardada, al iniciarse la app busca el servidor que está en marcha en este PC. Si no encuentra ninguno, se abre “Configuración de conexión”.

1. Averigua la URL del servidor al que te vas a conectar. Para el servidor de este PC, ejecuta esto en una terminal y usa la URL de `localUrl`.

   ```sh
   alpacawork workspace url
   ```

   Para conectarte a un servidor de otro PC, configúralo primero como en [Usarlo desde tu teléfono](remote.md#usarlo-desde-tu-teléfono); luego ejecuta el mismo comando en ese PC y usa la URL de `publicUrl` (está vacía hasta hacer esa configuración).
2. Introdúcela en “URL del servidor” de “Configuración de conexión” y elige “Guardar y conectar”. La URL debe empezar por `http://` o `https://` y no contener nombre de usuario ni contraseña. La ventana de configuración se muestra en el idioma del sistema operativo (en inglés, “Server URL” y “Save and connect”).
3. La app usa la URL guardada también en los siguientes inicios.

Con un `alpacawork` que permite conectarse solo, los pasos 1 y 2 no hacen falta. Si al ejecutar `alpacawork backend workspace url` en una terminal aparece una URL, tu versión lo permite (`unknown command 'url'` significa que no). La app usa el `alpacawork` de su `PATH` o de `~/.local/bin`.

## Después de empezar a usarla

La pantalla se usa igual que en el navegador. Estas son las diferencias:

- Notificaciones: no llegan notificaciones push. Mientras la app está abierta, las tareas que esperan por ti aparecen en “Por revisar” en la pantalla. Para enterarte cuando no estás, configura [Recibir notificaciones](remote.md#recibir-notificaciones) en el navegador o en el teléfono.
- Configurar el teléfono: abre “Configuración (el engranaje) → App y teléfono” en la pantalla del navegador.
- Actualizaciones: actualiza alpacawork como en [Actualizar](manage.md#actualizar). Eso no actualiza la app en sí; para actualizarla, actualiza el repositorio y vuelve a compilar como en “Iniciar”.

## Si no se conecta

- Puedes abrir “Configuración de conexión” en cualquier momento desde el menú de la app, “alpacawork → Connection Settings…” (`Ctrl+,`).
- “No se encontró un servidor local de alpacawork activo”: con el `alpacawork` publicado (0.1.11 y anteriores), aparece aunque el servidor esté en marcha; introduce la URL como en “Conectar”. Con una versión que se conecta sola, inicia el servidor con `alpacawork start` y elige “Usar servidor local”.
- La ventana se queda gris y vacía: la app no llega al servidor de la URL guardada. Abre “Configuración de conexión” desde el menú e introduce la URL correcta (para el servidor de este PC, la de `localUrl`). Con una versión que se conecta sola, “Usar servidor local” también te devuelve al servidor de este PC.
- “Se guardó la URL. Reinicia la aplicación para conectar.”: cierra la app y vuelve a iniciarla.
- Si aún no se abre, abre la pantalla en el navegador. Para problemas del servidor, consulta [Solución de problemas](troubleshooting.md).
