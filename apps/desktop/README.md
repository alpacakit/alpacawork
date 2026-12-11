# alpacawork desktop (prototype)

A [Tauri 2](https://v2.tauri.app/) prototype that connects to one alpacawork server. This README is for working on the app: prerequisites, builds, checks and layout. For building and using it as a user, see [Desktop app (prototype)](../../docs/desktop.md).

The app connects to a server installed separately with `npm install -g alpacawork` and `alpacawork setup` (on Windows, inside Ubuntu on WSL2).

The app has run on Linux x64. The macOS build, the Windows NSIS build, and runtime behavior against a WSL2 server remain unverified on real hardware.

## Prerequisites

- Git, Node.js and pnpm, as for the rest of this repository (see the [Windows install command](#windows-nsis-installer) for the Windows Tauri CLI).
- Rust through [rustup](https://rustup.rs/). The version is pinned in `rust-toolchain.toml` at the repository root; rustup installs it on the first `cargo` or `tauri` command.
- The system libraries Tauri needs ([Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)). On Ubuntu or Debian:

  ```sh
  sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
  ```

  On macOS, the Xcode Command Line Tools (`xcode-select --install`).

  On Windows 11 x64, Microsoft Edge WebView2 (pre-installed on Windows 11; install the WebView2 Runtime if missing) and Microsoft C++ Build Tools (Visual Studio Build Tools with the "Desktop development with C++" workload).

The rest of the repository builds and tests without any of these; only this app needs them.

## Run

From the repository root:

```sh
pnpm --filter @alpacawork/desktop tauri dev --no-dev-server

# Use a different URL for this launch
pnpm --filter @alpacawork/desktop tauri dev --no-dev-server -- -- http://127.0.0.1:5173/
```

`--no-dev-server` serves the built-in pages from the app, so they can use the same permissions as in the release build.

Without a saved address, the app finds the running server on macOS and Linux by calling `alpacawork backend workspace url`. The command uses the local installation to select the workspace, and the app verifies its identity over loopback. If the server is unavailable, the app keeps looking for it on the waiting screen. On a fresh macOS or Linux setup with no local installation, Connection settings opens automatically. On Windows, the server runs inside Ubuntu on WSL2 rather than natively, so automatic local discovery is not offered; enter the server's `localUrl` in Connection settings on first launch, and the app reuses the saved URL on later launches. Select **Try again now** to check immediately or **Connection settings** to switch servers. `alpacawork workspace url` prints the address to enter manually.

Open connection settings to choose a connection method. **Connect to this computer automatically** (macOS and Linux only) uses the running local server and finds the same workspace again if its port changes. When the move could discard unsaved input, the app asks first. **Use a server URL** connects to the exact address and saves it for later launches (on Windows, Connection settings uses this method for the WSL2 server). The URL must use HTTP or HTTPS and contain no username or password. Click **Save and connect** to apply your choice. You can also open this form from **alpacawork → Connection Settings…** when the current server is unreachable. A published server without this prototype (0.1.14 or earlier) shows no such item in its settings; use the menu.

**alpacawork → Reload** (⌘R on macOS, Ctrl+R on Linux and Windows) reloads the main window. If reloading could discard unsaved edits, the app asks first. On the waiting screen this action tries the connection again.

On Linux, a release build (`target/release/alpacawork-desktop`) also accepts an optional per-launch address:

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop https://work.example.com/
```

Drop `--no-bundle` to also make installers under `target/release/bundle/`.

### macOS app bundle

Build and open `alpacawork.app` to use the alpacawork name and icon in the Dock. The executable inside the bundle is `alpacawork-desktop`. Launch the bundle from Finder or with `open`.

```sh
pnpm --filter @alpacawork/desktop tauri build --bundles app
open target/release/bundle/macos/alpacawork.app
```

The macOS `icon.icns` uses the PWA mark on a black, continuous-corner square, inset 100 px on a transparent 1024 px canvas. Generate its ICNS separately from the circular artwork used for the other desktop platforms.

### Windows NSIS installer

On Windows 11 x64 with Microsoft Edge WebView2, build the NSIS installer in PowerShell from the repository root:

```powershell
pnpm --filter @alpacawork/desktop install --frozen-lockfile --os=win32 --cpu=x64
pnpm --filter @alpacawork/desktop tauri build --bundles nsis
```

Tauri writes an NSIS installer (`*-setup.exe`) under `target/release/bundle/nsis/`. Run the installer, then launch **alpacawork** from the Start menu.

Run the server inside Ubuntu on WSL2: if Ubuntu is not installed yet, run `wsl --install -d Ubuntu` in an administrator PowerShell, restart Windows if needed, and create your Ubuntu user on first launch ([WSL installation guide](https://learn.microsoft.com/windows/wsl/install)); skip that if Ubuntu is already installed. In a fresh Ubuntu without Node.js/npm, install Node.js 24.16 or later inside Ubuntu without needing `sudo` for `npm install -g` (for example with `nvm`, `fnm`, or `mise`; see [Node.js Linux downloads](https://nodejs.org/en/download)) and confirm in Ubuntu with `node -v` and `command -v node npm` that the paths are not under `/mnt/`. Then follow [Install](../../README.md#install) and [On Windows](../../docs/manage.md#on-windows) inside Ubuntu through `alpacawork setup` if alpacawork is not installed yet (an AI CLI is not needed for setup, only inside Ubuntu before handing over work); if a server is already installed and running, do not reinstall it. Keep an Ubuntu window open, check or start the server with `alpacawork status` / `alpacawork start`, and use the URL printed by `alpacawork setup` or `localUrl` from `alpacawork workspace url`. On first launch, enter that URL under **Use a server URL** in Connection settings and click **Save and connect**. Later launches reuse the saved URL.

If the server stops (such as after restarting Windows or closing all Ubuntu windows), open Ubuntu and run `alpacawork start` if needed; the waiting screen retries automatically. If the server's port changes, run `alpacawork workspace url` in Ubuntu, compare `localUrl` with the saved URL in **alpacawork → Connection Settings…** (`Ctrl+,`), and update it if they differ.

Building the NSIS installer, launching from the Start menu, connecting to a WSL2 server, and everyday Windows interactions remain unverified on a real Windows machine.

## Check

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

Lints and shared settings are in the workspace `Cargo.toml` at the repository root.

## Layout

```
Cargo.toml              Cargo workspace: members, edition, lints, shared dependency versions
rust-toolchain.toml     Rust version for every machine
apps/desktop/
  package.json          Tauri CLI, pinned in the pnpm lockfile
  src/                  Bundled connection form (plain HTML, no build step)
  src-tauri/
    tauri.conf.json     App name, identifier, content security policy, bundle settings
    capabilities/       What each window's own pages may call
    src/lib.rs          Windows and commands
    src/address.rs      Which addresses may be opened
    src/connection.rs   One server URL in the app's config directory
    src/webview.js      Desktop affordances and window background sync
```

Server pages can request the bundled connection form and match the window background to their theme color. Only the bundled form can read or save the URL.
