# Desktop app (prototype)

The desktop app opens the alpacawork screen in a window of its own. Your tasks and data stay on the alpacawork server, as before; the app connects to that server.

The usual way to open the screen is your browser ([Open the screen](../README.md#open-the-screen)). The browser screen can also be installed as an app, with "Install" in Chrome or Edge or "Add to Dock" in Safari ([Open the screen again](manage.md#open-the-screen-again)). The desktop app on this page is a separate app.

This page is for people who build and use the desktop app. How the app is made and how to develop it are in the [desktop app's developer README](../apps/desktop/README.md).

## Two prototypes

| | Connect-only app | App with a bundled server |
|---|---|---|
| What it does | Connects to a running alpacawork server | The same, plus "Prepare a server on this computer" to set up a server on this PC |
| What the PC you use it on needs | A server set up with `alpacawork setup` (or the URL of a server on another PC) | Nothing (no Node.js or npm) |
| Where you can build it | Linux (x64), macOS | Linux (x64, glibc), macOS (Apple silicon) |
| What the build makes | An executable, or a macOS .app | A Debian package (.deb) on Linux, a .app on macOS |

## Where it stands

- There are no installers yet. You build the app from the repository's source yourself.
- Starting and connecting with the connect-only app have been checked on Linux (x64) only. Using it on macOS or Windows, and connecting to a server on another PC, have not been checked.
- The Linux x64 Debian bundle was built and the app ran with a test user service manager. The macOS app bundle has yet to be built and run.
- Neither prototype covers Windows, signed downloads, or updating the app automatically.
- With the published `alpacawork` (0.1.11 and earlier), the app can't connect to the local server by itself. Enter the server's URL instead (see "Connect" below).

## Get ready

Install these on the PC you build on. To use the app with a bundled server on another PC, you still build it on this one.

1. Install the build tools: Node.js 24.16 or later, pnpm, [rustup](https://rustup.rs/), and the system libraries Tauri uses. The packages to install on Ubuntu or Debian are in the [desktop app's developer README](../apps/desktop/README.md#prerequisites).
2. Get the repository and install its dependencies at its root.

   ```sh
   git clone https://github.com/alpacakit/alpacawork.git
   cd alpacawork
   pnpm install
   ```

3. For the connect-only app, install the server on the PC you use it on: install alpacawork as in [Install](../README.md#install), up to `alpacawork setup`. The app with a bundled server doesn't need this.

## Start the connect-only app

On Linux, build the app at the repository root and run it. The first build takes a few minutes.

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

After that, `./target/release/alpacawork-desktop` alone starts it.

On macOS, follow the [app bundle instructions](../apps/desktop/README.md#macos-app-bundle).

Once it starts, go on to "Connect" below.

## Build and install the app with a bundled server

Check out the commit with this prototype, then run this at the repository root. The build downloads dependencies and Node.js, so it needs a network connection.

```sh
pnpm --filter @alpacawork/desktop build:preview
```

The build puts its result here:

- Linux: a .deb in `target/release/bundle/deb/`. On the PC you use it on, install it with `sudo apt install ./<file name>.deb` and start the app from your app list.
- macOS: `target/release/bundle/macos/alpacawork.app`. Move it to the Applications folder and open it.

The app contains the alpacawork server from the same commit as the source, and the official Node.js 24.

## Use this computer (app with a bundled server)

When no connection is saved and no server is running on this PC, "Connection settings" opens as the app starts. Choose "Prepare a server on this computer", and the app gets the server on this PC ready and connects to it:

- If a server is running, the app uses it as it is.
- If a server installed before is stopped, the app starts it.
- If there is none yet, the app installs its Node.js, the server and the managed skills for your user, and starts the server as a user service. The first time can take a few minutes.

The server it installs is the same as one installed with `alpacawork setup` in [Install](../README.md#install). Where your data is ([Where your data is, and what is sent out](manage.md#where-your-data-is-and-what-is-sent-out)) and how the server starts are the same too. The server keeps running after you close the app.

If setting up fails, read the message on the screen and choose "Prepare a server on this computer" again; it picks up where it stopped. To connect to a server on another PC instead, enter its URL in the same window (see "Connect" below).

The app doesn't do these:

- Install or sign in to AI agents. Install Claude Code, Codex or another agent and sign in to it yourself ([Before you start](getting-started.md#before-you-start)).
- Update the server automatically, or replace a server that is already there.

## Use it on another PC

To install the server on another PC, the npm steps in [Install](../README.md#install) still work. Connect to that PC's server by entering its URL as in "Connect" below.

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
- Updates: update an alpacawork installed with npm as in [Update](manage.md#update). That doesn't update the app itself; to update the app, update the repository and build it again. How to update a server installed by the app with a bundled server has not been checked.

## If it doesn't connect

- You can open "Connection settings" at any time from the app's menu, "alpacawork → Connection Settings…" (`Ctrl+,`).
- "No running local alpacawork server was found": with the published `alpacawork` (0.1.11 and earlier), this appears even when the server is running; enter the URL as in "Connect" above. With a version that connects by itself, start the server with `alpacawork start` and choose "Use local server".
- The window stays gray with nothing in it: the app can't reach the server at the saved URL. Open "Connection settings" from the menu and enter the right URL (for the server on this PC, the one in `localUrl`). With a version that connects by itself, "Use local server" also takes you back to the server on this PC. In the app with a bundled server, this button is called "Prepare a server on this computer".
- If the app can’t prepare the bundled Node.js, rebuild it or enter a server URL.
- If setup keeps failing, see `~/.local/state/alpacawork/setup.log` (or `$XDG_STATE_HOME/alpacawork/setup.log` if set). If the app finds an existing alpacawork skill during a new setup, review the setup in a terminal or enter a server URL.
- "Another setup is still in progress" (app with a bundled server): wait for the other setup to finish, then try again.
- "The connection was saved. Restart the app to connect.": close the app and start it again.
- If it still doesn't open, open the screen in your browser. For problems with the server, see [Troubleshooting](troubleshooting.md).
