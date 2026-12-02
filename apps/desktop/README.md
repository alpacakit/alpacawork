# alpacawork desktop (prototype)

A desktop window, built with [Tauri 2](https://v2.tauri.app/), that shows one web address — for example the alpacawork screen. It is a prototype: the window has no menus, tray icon or updater yet.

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
# Open an address directly
pnpm --filter @alpacawork/desktop tauri dev -- -- http://127.0.0.1:5499/

# Without an address, the window shows a field to type one
pnpm --filter @alpacawork/desktop tauri dev
```

Only `http://` and `https://` addresses open. To see the alpacawork screen, use the address `alpacawork open` prints.

A release build (`target/release/alpacawork-desktop`) takes the address as its only argument:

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
  src/                  Start page shown when no address is given (plain HTML, no build step)
  src-tauri/
    tauri.conf.json     App name, identifier, content security policy, bundle settings
    capabilities/       What each window's own pages may call
    src/lib.rs          Window and commands
    src/address.rs      Which addresses may be opened
```

Pages opened from an address get no access to the app's commands: the only capability is for the app's own start page.
