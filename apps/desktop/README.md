# alpacawork desktop

This guide is for developers who run, test, or package the alpacawork desktop app.
The app opens an alpacawork server interface in a dedicated window, connecting to a server on this PC or on another PC.

## Run the app locally

Use Node 24.16.0 (listed in [`.nvmrc`](../../.nvmrc)).
Run the following commands from the repository root.

1. Install workspace dependencies:

   ```sh
   pnpm install --frozen-lockfile
   ```

2. Build the shared packages:

   ```sh
   pnpm build:packages
   ```

3. Start the desktop app:

   ```sh
   pnpm --filter @alpacawork/desktop start
   ```

   The app window opens, and the command stays running until you close the app.

What appears in the window depends on whether alpacawork is already set up for your user on this PC:

- If alpacawork is already installed and running for your user, the app opens your existing alpacawork interface.
- If alpacawork is installed for your user but stopped, the app shows a screen waiting for the server to start.
- If alpacawork is not installed for your user, the app opens the "Welcome to alpacawork" window with two options: "Use on this PC" and "Use alpacawork on another PC".

On Linux, if `pnpm --filter @alpacawork/desktop start` exits with a `chrome-sandbox` ownership or permissions error, Electron's sandbox helper installed by `pnpm install` is not owned by `root`.
For local development only, pass `--no-sandbox`:

```sh
pnpm --filter @alpacawork/desktop start --no-sandbox
```

To change the server after opening the app, select "Connection Settings" in the app menu (`Cmd/Ctrl+Shift+,`), or open Settings → General → Connection inside alpacawork.
Press `Cmd/Ctrl+R` to reload the page.

To run the desktop unit tests, close the app or open another terminal at the repository root and run:

```sh
pnpm --filter @alpacawork/desktop test
```

## Test without touching your alpacawork installation (Linux)

These steps are verified on Linux only.
On macOS, the app's data directory does not follow `HOME`, so isolation via `HOME` is unverified there.

The app reads two user locations: the alpacawork installation record in your user config directory and the desktop app's own data directory.
Setting `HOME`, `XDG_CONFIG_HOME`, and `XDG_DATA_HOME` to an empty directory separates those two locations, so the app opens the "Welcome to alpacawork" window as if alpacawork were not installed.

Before starting, follow [Run the app locally](#run-the-app-locally) once so dependencies are installed and the app is built.

1. Start a synthetic alpacawork server by following [`scripts/dev-fixtures/README.md`](../../scripts/dev-fixtures/README.md).

   The server prints its URL in a single JSON line, such as `{"url":"http://127.0.0.1:<port>/",...}`.

2. In another terminal, change into `apps/desktop` and start Electron directly with temporary directories.
   If your PC does not hit the `chrome-sandbox` error, omit `--no-sandbox`.

   ```sh
   d=$(mktemp -d)
   HOME=$d XDG_CONFIG_HOME=$d/config XDG_DATA_HOME=$d/data node_modules/.bin/electron . --no-sandbox
   ```

   The "Welcome to alpacawork" window opens without reading your real alpacawork installation.

3. Choose "Use alpacawork on another PC" and enter the synthetic server URL from step 1.

   The app connects to the synthetic server.

When `HOME` is isolated, launch `electron` directly instead of `pnpm`.
Running `pnpm` with an isolated `HOME` causes Corepack to try fetching `pnpm` over the network (the same caveat is in [`scripts/dev-fixtures/README.md`](../../scripts/dev-fixtures/README.md)).

## Before clicking "Use on this PC"

Even in local development, clicking "Use on this PC" runs the real installer ([`installers/unix.sh`](installers/unix.sh)).
The installer downloads Node, installs the `alpacawork` npm package, and runs `alpacawork setup`, which registers a service for your user on this PC.
Service registration still persists on your PC even when you launch the app with isolated `HOME`, `XDG_CONFIG_HOME`, and `XDG_DATA_HOME` directories.
Do not click "Use on this PC" unless you intend to install alpacawork on your PC.

To check installer behavior without running a real install, run `pnpm --filter @alpacawork/desktop test`.
[`tests/installer.test.js`](tests/installer.test.js) tests installer decisions, such as leaving an existing terminal-installed alpacawork untouched, using isolated directories and fake commands.

On macOS arm64 and Linux x64, "Use on this PC" is available.
On Windows x64, "Use on this PC" is not available.
On Windows x64, the app finds an already running alpacawork on that PC or connects to another PC.

## Build distributable packages

### Build on your PC

From the repository root, run:

```sh
pnpm --filter @alpacawork/desktop package
```

The package for your current OS is written to `apps/desktop/dist-packages/`.

- On Linux x64, `pnpm --filter @alpacawork/desktop package` builds a `.deb` package. The `.deb` package installs a desktop launcher entry and the Chromium sandbox configuration.
- On Apple silicon Macs, `pnpm --filter @alpacawork/desktop package` builds a `.zip` archive containing `alpacawork.app`.

### Build on GitHub

The "Build desktop packages" workflow builds the Linux `.deb` package and the macOS `.zip` archive.

1. Add the `build-desktop` label to a pull request from a branch in this repository.

   The workflow runs on the pull request's head commit.

2. Open the completed workflow run page and download `alpacawork-desktop-linux-x64` or `alpacawork-desktop-mac-arm64` from Artifacts.

After the workflow is on the default branch, you can also run the workflow manually from the Actions tab.

### Opening the macOS .zip archive

The macOS `.zip` archive is not signed with an Apple Developer ID and is not notarized.
It has only an ad-hoc signature that works on the Mac that built it.
If you download the `.zip` archive to a Mac, macOS blocks `alpacawork.app` the first time you open it.
Open System Settings → Privacy & Security to allow and open `alpacawork.app`.

## Where the app stores its data

The app stores its files in the `alpacawork-desktop` directory inside the OS application data directory (on Linux, `$XDG_CONFIG_HOME/alpacawork-desktop`, or `~/.config/alpacawork-desktop` when `XDG_CONFIG_HOME` is unset).
`alpacawork-desktop` contains the saved server address (`server-url`) and the installer log (`install.log`).
