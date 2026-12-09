# Desktop app (prototype)

The desktop app opens the alpacawork screen in a window of its own. Your tasks and data stay on the alpacawork server, as before; the app connects to that server.

The usual way to open the screen is your browser ([Open the screen](../README.md#open-the-screen)). The browser screen can also be installed as an app, with "Install" in Chrome or Edge or "Add to Dock" in Safari ([Open the screen again](manage.md#open-the-screen-again)). The desktop app on this page is a separate app.

This page is for people who build and use the desktop app. How the app is made and how to develop it are in the [desktop app's developer README](../apps/desktop/README.md).

## Two prototypes

| | Connect-only app | App with a bundled server |
|---|---|---|
| What it does | Connects to a running alpacawork server | The same, plus "Prepare a server on this computer" to set up a server on this PC |
| What the PC you use it on needs | A server set up with `alpacawork setup` (on Windows, inside Ubuntu on WSL2), or the URL of a server on another PC | Nothing (no Node.js or npm) |
| Where you can build it | Linux (x64), macOS, Windows 11 (x64) | Linux (x64, glibc), macOS (Apple silicon) |
| What the build makes | An executable on Linux, a .app on macOS, or an NSIS installer (.exe) on Windows | A Debian package (.deb) on Linux, a .app on macOS |

## Where it stands

- There are no distributed installers yet. You build the app from the repository's source yourself.
- Starting and connecting with the connect-only app have been checked on Linux (x64) only. Using it on macOS or Windows (building the NSIS installer, starting from the Start menu, connecting to a WSL2 server, and everyday operations), and connecting to a server on another PC, have not been checked on real machines.
- The Linux x64 Debian bundle was built and the app ran with a test user service manager. The macOS app bundle has yet to be built and run. The app with a bundled server does not cover Windows.
- Signed downloads and updating the app automatically are not covered by either prototype.

## Get ready

Install these on the PC you build on. To use the app with a bundled server on another PC, you still build it on this one.

1. Install the build tools: Git, Node.js 24.16 or later, pnpm, [rustup](https://rustup.rs/), and the system tools Tauri uses ([Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)).
   - On Ubuntu or Debian, install the packages listed in the [desktop app's developer README](../apps/desktop/README.md#prerequisites).
   - On Windows 11 (x64), install Git, Node.js, pnpm, rustup, and Microsoft C++ Build Tools (Visual Studio Build Tools with the "Desktop development with C++" workload) on Windows. Microsoft Edge WebView2 is pre-installed on Windows 11; install the WebView2 Runtime if it is missing.
2. Get the repository on the prototype branch (`desktop-tauri-window-and-connection`, since the desktop app is not on `main` yet) and install its dependencies at its root (on Windows, run these in PowerShell).

   ```sh
   git clone --branch desktop-tauri-window-and-connection https://github.com/alpacakit/alpacawork.git alpacawork-source
   cd alpacawork-source
   ```

   On Windows, install the desktop build dependencies in PowerShell with the following command.

   ```powershell
   pnpm --filter @alpacawork/desktop install --frozen-lockfile --os=win32 --cpu=x64
   ```

   On Linux and macOS, run `pnpm install` from the repository root.

3. For the connect-only app, prepare the server on the PC you use it on. If you can already connect to a server on another PC, skip this step. The app with a bundled server doesn't need this (Linux and macOS only).
   - On Linux or macOS, install alpacawork as in [Install](../README.md#install), up to `alpacawork setup`.
   - On Windows, the server runs inside Ubuntu on WSL2, not on Windows itself. If alpacawork is already installed and running in Ubuntu, skip this step and do not reinstall it.
     - **If Ubuntu on WSL2 is not installed yet (administrator PowerShell):** run `wsl --install -d Ubuntu`, restart Windows if prompted, and create your Ubuntu user on first launch (see [Microsoft's WSL installation guide](https://learn.microsoft.com/windows/wsl/install)). Skip this if Ubuntu is already installed.
     - **Install Node.js inside Ubuntu (Ubuntu on WSL2):** a fresh Ubuntu does not include Node.js or npm. Install Node.js 24.16 or later inside Ubuntu using a method that lets `npm install -g` run without `sudo` (such as a version manager like `nvm`, `fnm`, or `mise`; see the [official Node.js Linux download guide](https://nodejs.org/en/download)). Then run `node -v` and `command -v node npm` in Ubuntu to confirm the version is 24.16 or later and the paths are inside Ubuntu (not starting with `/mnt/`, which points to Windows).
     - **Install and set up the server (Ubuntu on WSL2):** follow [On Windows](manage.md#on-windows) and [Install](../README.md#install) inside Ubuntu through `npm install -g alpacawork` and `alpacawork setup`. An AI agent is not required for `alpacawork setup`, though you need a supported AI command installed and signed in inside Ubuntu before asking for work ([Before you start](getting-started.md#before-you-start)). When `alpacawork setup` finishes, keep the URL it prints and use it to connect the desktop app in "Connect" below (instead of opening it in a Windows browser).

## Start the connect-only app

On Linux, build the app at the repository root and run it. The first build takes a few minutes.

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

After that, `./target/release/alpacawork-desktop` alone starts it.

On macOS, follow the [app bundle instructions](../apps/desktop/README.md#macos-app-bundle).

On Windows 11 (x64), build and start the app on Windows, and run the server inside Ubuntu on WSL2:

1. **On Windows (PowerShell):** from the repository root, build the NSIS installer. The first build takes a few minutes.

   ```powershell
   pnpm --filter @alpacawork/desktop tauri build --bundles nsis
   ```

   This creates an NSIS installer (`*-setup.exe`) under `target/release/bundle/nsis/`. Run it to install the app, then open **alpacawork** from the Start menu.
2. **On Ubuntu (WSL2):** open Ubuntu from the Start menu and leave an Ubuntu window open while you use alpacawork. If alpacawork is already installed, do not reinstall it; check whether the server is running with `alpacawork status` and run `alpacawork start` if it is stopped. Use the URL printed by `alpacawork setup`, or run `alpacawork workspace url` in Ubuntu and note the URL in `localUrl` (for example `http://127.0.0.1:43127/`).

Once the app starts, go on to "Connect" below.

## Build and install the app with a bundled server

This prototype is for Linux (x64, glibc) and macOS (Apple silicon) only; Windows is not supported.

Check out the commit with this prototype, then run this at the repository root. The build downloads dependencies and Node.js, so it needs a network connection.

```sh
pnpm --filter @alpacawork/desktop build:preview
```

The build puts its result here:

- Linux: a .deb in `target/release/bundle/deb/`. On the PC you use it on, install it with `sudo apt install ./<file name>.deb` and start the app from your app list.
- macOS: `target/release/bundle/macos/alpacawork.app`. Move it to the Applications folder and open it.

The app contains the alpacawork server from the same commit as the source, and the official Node.js 24.

## Use this computer (app with a bundled server)

On first launch, the app opens “Connection settings” if this computer has no server installation. You can also open it from the waiting screen. Choose “Prepare a server on this computer,” then click “Prepare and connect”:

- If a server is running, the app uses it as it is.
- If a server installed before is stopped, the app starts it.
- If there is none yet, the app installs its Node.js, the server and the managed skills for your user, and starts the server as a user service. The first time can take a few minutes.

The server it installs is the same as one installed with `alpacawork setup` in [Install](../README.md#install). Where your data is ([Where your data is, and what is sent out](manage.md#where-your-data-is-and-what-is-sent-out)) and how the server starts are the same too. The server keeps running after you close the app.

If setting up fails, read the message on the screen and click "Prepare and connect" again to resume. To connect to a server on another PC instead, enter its URL in the same window (see "Connect" below).

The app doesn't do these:

- Install or sign in to AI agents. Install Claude Code, Codex or another agent and sign in to it yourself ([Before you start](getting-started.md#before-you-start)).
- Update the server automatically, or replace a server that is already there.

## Use it on another PC

To install the server on another PC, the npm steps in [Install](../README.md#install) still work. Connect to that PC's server by entering its URL as in "Connect" below.

## Connect

When no URL is saved on Linux or macOS, the app looks for the server running on this PC. On Windows, the server runs inside Ubuntu on WSL2, so "Connect to this computer automatically" is not shown; on first launch, "Connection settings" opens so you can enter the URL from Ubuntu under "Use a server URL". If the app cannot connect when it starts, it keeps trying. Select "Try again now" to check immediately or "Connection settings" to change the address.

1. Find the URL of the server to connect to. For the server on this PC, run this in a terminal (on Windows, inside Ubuntu on WSL2) and use the URL in `localUrl`.

   ```sh
   alpacawork workspace url
   ```

   To connect to a server on another PC, first set it up as in [Use it from your phone](remote.md#use-it-from-your-phone), then run the same command on that PC and use the URL in `publicUrl` (it is empty until that setup is done).
2. Choose "Use a server URL" in "Connection settings", enter the address, and click "Save and connect". The URL must start with `http://` or `https://` and contain no username or password.
3. The app uses the saved URL on later launches too.

When you use automatic connection (Linux and macOS), the app finds the running local workspace again if its port changes. It asks before switching if unsaved input could be lost. A manually entered URL (including on Windows) stays fixed until you change it.

## After you start using it

You use the screen as in a browser. These are the differences:

- Notifications: push notifications don't arrive. While the app is open, tasks waiting for you are listed under "Awaiting review" on the screen. To hear about them while you're away, set up [Get notifications](remote.md#get-notifications) in a browser or on your phone.
- Phone setup: open "Settings (the gear) → App & phone" on the screen in a browser.
- Updates: update an alpacawork installed with npm as in [Update](manage.md#update). That doesn't update the app itself; to update the app, update the repository and build it again. How to update a server installed by the app with a bundled server has not been checked.
- Reload: choose "alpacawork → Reload" or press ⌘R on macOS or Ctrl+R on Linux and Windows. If reloading may discard unsaved edits, the app asks first.

## If it doesn't connect

- You can open "Connection settings" at any time from the app's menu, "alpacawork → Connection Settings…" (`Ctrl+,`).
- On Windows (WSL2), if the server has stopped (for example, after restarting Windows or closing every Ubuntu window): open Ubuntu from the Start menu and keep an Ubuntu window open. If it still doesn't connect, run `alpacawork start` in Ubuntu. The waiting screen retries automatically, or select "Try again now" (`Ctrl+R`).
- On Windows (WSL2), if the server's port has changed: run `alpacawork workspace url` in Ubuntu and compare `localUrl` with the URL currently shown in "Connection settings" (from the waiting screen or "alpacawork → Connection Settings…", `Ctrl+,`). If they differ, enter the new URL and click "Save and connect".
- On Linux or macOS, if you see “No running local alpacawork server was found,” start the server with `alpacawork start` and choose “Connect to this computer automatically,” or enter its URL.
- If "Waiting for the server" persists, check that the server is running. To correct a saved URL, open "Connection settings" and enter the right address. On Linux or macOS, to switch back to this PC's server, choose "Connect to this computer automatically" and click "Save and connect" (on Windows, enter the URL from Ubuntu instead).
- If the app can’t prepare the bundled Node.js, rebuild it or enter a server URL.
- If setup keeps failing, see `~/.local/share/alpacawork/desktop-setup/last-error.log` for the latest error. If the app finds an existing alpacawork skill, review the setup in a terminal or enter a server URL.
- "Another setup is still in progress" (app with a bundled server): wait for the other setup to finish, then try again.
- "The connection was saved. Restart the app to connect.": close the app and start it again.
- If it still doesn't open, open the screen in your browser. For problems with the server, see [Troubleshooting](troubleshooting.md).
