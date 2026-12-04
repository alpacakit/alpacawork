# alpacawork desktop (prototype)

A [Tauri 2](https://v2.tauri.app/) prototype that connects to one alpacawork server. For first-time setup as a user, see [Desktop app (prototype)](../../docs/desktop.md).

It has been run on Linux (x64) only. The macOS steps and the installers below have not been tried, and no installers are published.

## Prerequisites

- Node.js and pnpm, as for the rest of this repository (`pnpm install` at the root installs the Tauri CLI).
- Rust through [rustup](https://rustup.rs/). The version is pinned in `rust-toolchain.toml` at the repository root; rustup installs it on the first `cargo` or `tauri` command.
- The system libraries Tauri needs ([Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)). On Ubuntu or Debian:

  ```sh
  sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
  ```

  On macOS, the Xcode Command Line Tools (`xcode-select --install`).

The rest of the repository builds and tests without any of these; only this app needs them.

## Run

From the repository root:

```sh
pnpm --filter @alpacawork/desktop tauri dev

# Use a different URL for this launch
pnpm --filter @alpacawork/desktop tauri dev -- -- http://127.0.0.1:5173/
```

Under `tauri dev` the connection form does not render yet: its window accepts only the bundled page's release origin, not the dev server (`http://localhost:1430`). Pass the address as an argument, as above, or use the release build below.

Without a saved address, the app asks the installed `alpacawork` CLI for the running local server's address via `alpacawork backend workspace url`. The CLI must be on the app's `PATH` or in `~/.local/bin`. The app opens connection settings if the CLI cannot find a running server. Published `alpacawork` 0.1.11 and earlier lack this command, so with them the app opens connection settings until an address is saved; `alpacawork workspace url` prints the address to enter.

In **Settings → General → Change server URL**, **Save and connect** switches to the entered server and saves that address for later launches. The URL must use HTTP or HTTPS and contain no username or password. **Use local server** finds and connects to the running local server and restores automatic discovery on later launches. You can also open this form from **alpacawork → Connection Settings…** when the current server is unreachable. A server running published 0.1.11 or earlier shows no such item in its settings; use the menu.

A release build (`target/release/alpacawork-desktop`) also accepts an optional per-launch address:

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop https://work.example.com/
```

Drop `--no-bundle` to also make installers under `target/release/bundle/`.

### macOS app bundle

Build and open the app bundle to use the Dock icon. These commands have not been tested on a Mac.

```sh
pnpm --filter @alpacawork/desktop tauri build --bundles app
open target/release/bundle/macos/alpacawork.app
```

The macOS `icon.icns` uses the PWA maskable artwork resized to an 824 px rounded square on a transparent 1024 px canvas. When using `tauri icon` with that artwork, keep only the generated ICNS.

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
