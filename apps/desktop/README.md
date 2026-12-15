# alpacawork desktop

This guide is for developers who run, test, or package the alpacawork desktop app. The app opens an alpacawork server interface in a dedicated window, connecting to a server on this PC or on another PC. The app is not distributed yet, and any packages you build are for testing. These steps were verified on Ubuntu 24.04 x64. None of them is verified on a real Mac yet. The same commands are expected to work on an Apple silicon Mac, and each section says where a Mac needs a different step.

## Run the app locally

Use Node 24.16.0 ([`.nvmrc`](../../.nvmrc)). Run these commands from the repository root.

1. Install workspace dependencies:

   ```sh
   pnpm install --frozen-lockfile
   ```

2. Build the shared packages that the desktop app imports:

   ```sh
   pnpm build:packages
   ```

3. Build and start the desktop app:

   ```sh
   pnpm --filter @alpacawork/desktop start
   ```

   The app window opens, and the command stays running until you close the app.

What appears in the window depends on your user's state on this PC:

- alpacawork is installed and running: the app opens your existing alpacawork interface.
- alpacawork is installed but stopped: the app shows a waiting screen. Run `alpacawork start` in a terminal, and the app opens the interface automatically once the server starts.
- alpacawork is not installed: the app opens the "Welcome to alpacawork" window. The window shows "Use alpacawork on another PC". On macOS arm64 and Linux x64, the window also shows "Use on this PC", which installs alpacawork (read [Keep your own alpacawork safe](#keep-your-own-alpacawork-safe) first).

On Linux, if `pnpm --filter @alpacawork/desktop start` exits with a `chrome-sandbox` ownership or permissions error, Electron's sandbox helper installed by `pnpm install` is not owned by `root`. For local development only, pass `--no-sandbox` (`pnpm` forwards `--no-sandbox` to Electron):

```sh
pnpm --filter @alpacawork/desktop start --no-sandbox
```

If you previously connected with "Use alpacawork on another PC", the app opens that saved server before any alpacawork on this PC. To switch servers, select "Connection Settings" in the app menu (`Cmd/Ctrl+Shift+,`), or open Settings → General → Connection inside alpacawork. Press `Cmd/Ctrl+R` to reload.

Because `pnpm --filter @alpacawork/desktop start` occupies the terminal while the app is open, run the desktop unit tests in another terminal from the repository root:

```sh
pnpm --filter @alpacawork/desktop test
```

## Keep your own alpacawork safe

Unless you click "Use on this PC", the app does not change your alpacawork installation or its settings. It writes only to its own `alpacawork-desktop` directory. Clicking "Use on this PC" installs real alpacawork on this PC.

### What the app reads and writes

On Linux and macOS, the app reads `installation.json` in `$XDG_CONFIG_HOME/alpacawork/` (or `~/.config/alpacawork/` when `XDG_CONFIG_HOME` is unset). `alpacawork setup` writes `installation.json`, and the desktop app only reads it. If the alpacawork server described in `installation.json` is running, the app opens your existing alpacawork interface.

During normal use, the app writes only to its own `alpacawork-desktop` directory:

- Linux: `$XDG_CONFIG_HOME/alpacawork-desktop` (or `~/.config/alpacawork-desktop` when `XDG_CONFIG_HOME` is unset)
- macOS: `~/Library/Application Support/alpacawork-desktop`
- Windows: `%APPDATA%\alpacawork-desktop` (not verified on a Windows PC)

`alpacawork-desktop` stores the saved server address (`server-url`), the installer log (`install.log`), and browser data from the opened interface. Deleting `alpacawork-desktop` resets the app to its initial state.

### What "Use on this PC" installs

"Use on this PC" appears only on macOS arm64 and Linux x64 when alpacawork is not installed for your user. Windows is built not to show "Use on this PC", though that is not verified on a Windows PC yet.

Even in local development, clicking "Use on this PC" runs [`installers/unix.sh`](installers/unix.sh). It requires internet access and does three things:

- Downloads Node 24.16.0 from `nodejs.org` into `$XDG_DATA_HOME/alpacawork/desktop-node/` (or `~/.local/share/alpacawork/desktop-node/` when `XDG_DATA_HOME` is unset).
- Installs the published `alpacawork` package from the npm registry (not your local repository build) into that Node directory. The `alpacawork` command stays in that Node's `bin` directory and is not added to your shell `PATH`.
- Runs `alpacawork setup`, which registers a login service for your user (a systemd user service on Linux, or a launchd agent in `~/Library/LaunchAgents` on macOS). `alpacawork setup` also creates a data directory (`~/alpacawork` initially) and settings in `~/.config/alpacawork/`.

Clicking "Use on this PC" opens the "Getting things ready" screen and moves through "Downloading", "Installing alpacawork", and "Setting up alpacawork". Setup takes several minutes. You can stop setup with "Cancel". When setup finishes, the app opens the installed alpacawork interface. If setup fails, the app shows "Setup couldn't finish", and "View log" opens `install.log`.

To check installer behavior without installing alpacawork, run `pnpm --filter @alpacawork/desktop test`. [`tests/installer.test.js`](tests/installer.test.js) runs the installer script with a temporary directory and substitute commands.

### Before you click "Use on this PC"

Removing an installation made by "Use on this PC" is not verified yet. Click "Use on this PC" only on a PC or user account you can reset, such as a virtual machine or a test user account.

[Uninstall in `docs/manage.md`](../../docs/manage.md#uninstall) runs `alpacawork uninstall` from a terminal. The desktop app places `alpacawork` in `desktop-node/node-v24.16.0-<platform>/bin/`, outside your shell `PATH`, and running uninstall from there is not verified yet.

## See the welcome window on a Linux PC that already has alpacawork

This procedure is for Linux only and is not verified on macOS. On a Mac that already has alpacawork, the app opens that alpacawork. To see the welcome window, use a Mac without alpacawork or follow this Linux procedure.

On Linux, `installation.json` and the app's `alpacawork-desktop` directory live under `XDG_CONFIG_HOME`, so pointing `XDG_CONFIG_HOME` to a temporary directory makes the app start as if alpacawork were not installed.

1. Start a synthetic server (a test alpacawork server populated with fake data) by following [`scripts/dev-fixtures/README.md`](../../scripts/dev-fixtures/README.md). Keep the synthetic server running until step 3 is finished.

   The server prints its URL in a single JSON line, such as `{"url":"http://127.0.0.1:<port>/",...}`.

2. In another terminal from the repository root, start the desktop app with a temporary `XDG_CONFIG_HOME` (verified on Ubuntu 24.04 x64). If your PC does not hit the `chrome-sandbox` error, omit `--no-sandbox`:

   ```sh
   d=$(mktemp -d)
   XDG_CONFIG_HOME=$d pnpm --filter @alpacawork/desktop start --no-sandbox
   ```

   The "Welcome to alpacawork" window opens. Do not click "Use on this PC" here, because it still runs the real installer and registers a login service on your PC (see [Keep your own alpacawork safe](#keep-your-own-alpacawork-safe)).

3. Choose "Use alpacawork on another PC" and enter the synthetic server URL from step 1.

   The app connects to the synthetic server.

4. Close the app, then delete the temporary directory in the terminal from step 2:

   ```sh
   rm -r "$d"
   ```

   Stop the synthetic server with `Ctrl-C`, then delete the test directory created for the synthetic server by following [`scripts/dev-fixtures/README.md`](../../scripts/dev-fixtures/README.md).

## Build packages

Linux x64 (`.deb`) packages can be built locally or on GitHub. Apple silicon Mac (`.zip`) packages are built on GitHub. Building locally on a Mac with `package` is not verified yet (required tools are unknown), so use the GitHub workflow instead. Windows x64 has packaging configuration only, with no built package or build procedure yet. Intel Macs and Linux arm64 are not supported.

### Build on your PC (Linux x64)

Use Node 24.16.0 and complete only step 1 of [Run the app locally](#run-the-app-locally) (`pnpm install --frozen-lockfile`) first. `pnpm --filter @alpacawork/desktop package` builds the shared packages and the desktop app on its own. On Ubuntu 24.04 x64, no extra packaging tools are needed.

From the repository root, run:

```sh
pnpm --filter @alpacawork/desktop package
```

Output is written to `apps/desktop/dist-packages/alpacawork-<version>-linux-amd64.deb`, where `<version>` is `version` in `apps/desktop/package.json`.

### Build on GitHub

The "Build desktop packages" workflow builds the Linux x64 `.deb` package and the Apple silicon Mac `.zip` archive.

1. With write access to this repository, add the `build-desktop` label to a pull request from a branch in this repository.

   The workflow runs on the pull request's head commit.

2. Open "Build desktop packages" from the pull request's Checks tab (or the Actions tab) and download an artifact zip from Artifacts:

   - `alpacawork-desktop-linux-x64.zip` contains `alpacawork-<version>-linux-amd64.deb`.
   - `alpacawork-desktop-mac-arm64.zip` contains `alpacawork-<version>-mac-arm64.zip`.

You can also run the workflow manually from the Actions tab by selecting a branch.

### Try the built package

#### Run on Linux x64 without installing

Verified on Ubuntu 24.04 x64. Extracting and running the package does not change your PC. If you downloaded the `.deb` from GitHub, use its path instead:

```sh
dpkg-deb -x apps/desktop/dist-packages/alpacawork-<version>-linux-amd64.deb /tmp/alpacawork-desktop
/tmp/alpacawork-desktop/opt/alpacawork/alpacawork-desktop --no-sandbox
```

Because the extracted `chrome-sandbox` binary is not owned by `root`, `--no-sandbox` is required. The app behaves the same as in [Run the app locally](#run-the-app-locally) and reads your PC's alpacawork installation. Clean up with `rm -r /tmp/alpacawork-desktop`.

#### Install on Linux x64 with `apt`

Installing the `.deb` package with `apt` is not verified yet. Try [Run on Linux x64 without installing](#run-on-linux-x64-without-installing) first.

```sh
sudo apt install ./apps/desktop/dist-packages/alpacawork-<version>-linux-amd64.deb
```

The command installs the `alpacawork-desktop` package, adding the `alpacawork-desktop` command and an "alpacawork" entry in your application list. Remove the package with `sudo apt remove alpacawork-desktop`.

#### Open on Apple silicon Macs

Extract the downloaded artifact zip, then extract `alpacawork-<version>-mac-arm64.zip` inside it and open `alpacawork.app`. The package has no Apple Developer ID signature and no Apple notarization (Apple's pre-distribution check). macOS blocks the downloaded app the first time you open it. Open System Settings → Privacy & Security and click "Open Anyway" to open `alpacawork.app`. Opening the package on a Mac is not verified yet. If it does not open, run the app from source by following [Run the app locally](#run-the-app-locally).
