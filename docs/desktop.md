# Desktop app (prototype)

The desktop app opens the alpacawork screen in a window of its own. Your tasks and data stay on the alpacawork server, as before; the app only connects to that server.

The usual way to open the screen is your browser ([Open the screen](../README.md#open-the-screen)). The browser screen can also be installed as an app, with "Install" in Chrome or Edge or "Add to Dock" in Safari ([Open the screen again](manage.md#open-the-screen-again)). The desktop app on this page is a separate app.

## Where it stands

- There are no installers yet. You build the app from the repository's source and start it yourself.
- Starting and connecting have been checked on Linux (x64) only. Using it on macOS or Windows, and connecting to a server on another PC, have not been checked.
- With the published `alpacawork` (0.1.11 and earlier), the app can't connect to the local server by itself. Enter the server's URL instead (see "Connect" below).

## Get ready

1. Install the server. Install alpacawork as in [Install](../README.md#install), up to `alpacawork setup`.
2. Install the build tools: Node.js 24.16 or later, pnpm, [rustup](https://rustup.rs/), and the system libraries Tauri uses. The packages to install on Ubuntu or Debian are in the [desktop app's developer README](../apps/desktop/README.md#prerequisites).
3. Get the repository and install its dependencies at its root.

   ```sh
   git clone https://github.com/alpacakit/alpacawork.git
   cd alpacawork
   pnpm install
   ```

## Start it

On Linux, build the app at the repository root and run it. The first build takes a few minutes.

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

After that, `./target/release/alpacawork-desktop` alone starts it.

On macOS, follow the [app bundle instructions](../apps/desktop/README.md#macos-app-bundle).

## Connect

When no URL is saved, the app looks for the server running on this PC as it starts. If it finds none, "Connection settings" opens.

1. Find the URL of the server to connect to. For the server on this PC, run this in a terminal and use the URL in `localUrl`.

   ```sh
   alpacawork workspace url
   ```

   To connect to a server on another PC, first set it up as in [Use it from your phone](remote.md#use-it-from-your-phone), then run the same command on that PC and use the URL in `publicUrl` (it is empty until that setup is done).
2. Enter it in "Server URL" in "Connection settings", and choose "Save and connect". The URL must start with `http://` or `https://` and contain no username or password.
3. The app uses the saved URL on later launches too.

With an `alpacawork` that supports connecting by itself, steps 1 and 2 aren't needed. If running `alpacawork backend workspace url` in a terminal prints a URL, your version supports it (`unknown command 'url'` means it doesn't). The app uses the `alpacawork` on its `PATH` or in `~/.local/bin`.

## After you start using it

You use the screen as in a browser. These are the differences:

- Notifications: push notifications don't arrive. While the app is open, tasks waiting for you are listed under "Awaiting review" on the screen. To hear about them while you're away, set up [Get notifications](remote.md#get-notifications) in a browser or on your phone.
- Phone setup: open "Settings (the gear) → App & phone" on the screen in a browser.
- Updates: update alpacawork as in [Update](manage.md#update). That doesn't update the app itself; to update the app, update the repository and build again as in "Start it".

## If it doesn't connect

- You can open "Connection settings" at any time from the app's menu, "alpacawork → Connection Settings…" (`Ctrl+,`).
- "No running local alpacawork server was found": with the published `alpacawork` (0.1.11 and earlier), this appears even when the server is running; enter the URL as in "Connect" above. With a version that connects by itself, start the server with `alpacawork start` and choose "Use local server".
- The window stays gray with nothing in it: the app can't reach the server at the saved URL. Open "Connection settings" from the menu and enter the right URL (for the server on this PC, the one in `localUrl`). With a version that connects by itself, "Use local server" also takes you back to the server on this PC.
- "The URL was saved. Restart the app to connect.": close the app and start it again.
- If it still doesn't open, open the screen in your browser. For problems with the server, see [Troubleshooting](troubleshooting.md).
