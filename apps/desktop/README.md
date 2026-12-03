# alpacawork desktop (prototype)

A [Tauri 2](https://v2.tauri.app/) prototype that connects to one alpacawork server.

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

On first launch the app connects to `http://127.0.0.1:5499/`. To change the address, choose **Settings → General → Change server URL**. You can also choose **alpacawork → Connection Settings…** from the app menu if the server is unreachable. **Save and connect** switches to the new server and keeps that address for later launches. The URL must use HTTP or HTTPS and contain no username or password.

A release build (`target/release/alpacawork-desktop`) also accepts an optional per-launch address:

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop http://127.0.0.1:5499/
```

Drop `--no-bundle` to also make installers (`.deb`, `.rpm`, AppImage on Linux; `.app`, `.dmg` on macOS) under `target/release/bundle/`.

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
