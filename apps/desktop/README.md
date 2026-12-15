# alpacawork desktop

The alpacawork desktop app is an Electron app that opens the alpacawork server UI in a dedicated window, connected to a server on the same PC or on another PC. This guide is for developers who want to run, test, or build packages of the desktop app. The desktop app is not distributed yet, so packages built from this repository are for testing only.

## Supported platforms

| Task | Linux x64 | Apple silicon Mac (macOS arm64) |
|---|---|---|
| Run from source | Verified on Ubuntu 24.04 | Not verified; expected to use the same commands as Linux x64 |
| Start with a clean state | Verified on Ubuntu 24.04 | Not verified (see [Start with a clean state](#start-with-a-clean-state)) |
| Build a package | Local PC or GitHub (`.deb`) | GitHub only (`.zip`) |
| Open a built package | Verified without installing | Not verified |
| "Use on this PC" | Verified with a fake `alpacawork` package and commands; real install not tested | Not verified |

Windows x64, Intel Macs, and Linux arm64 are not supported (Windows has build configuration only). The steps in this guide target Linux x64, with Mac differences noted inline under "On a Mac".

## Run from source

Use Node `24.16.0` (listed in [`.nvmrc`](../../.nvmrc)) and pnpm `11.6.0`. See [Development environment](../../CONTRIBUTING.md#development-environment) in `CONTRIBUTING.md` for setup details. With nvm, `nvm use` selects the Node version. With Corepack, `corepack enable` selects the pnpm version. Run all `pnpm` commands from the repository root.

1. Install dependencies with `pnpm install --frozen-lockfile`.
2. Build the shared packages that the desktop app imports with `pnpm build:packages`.
3. Build and launch the desktop app with `pnpm --filter @alpacawork/desktop start`. The desktop app window opens. The command stays running in the terminal until you close the desktop app.

On Linux, if `pnpm --filter @alpacawork/desktop start` exits with a `chrome-sandbox` owner or permission error, add `--no-sandbox` for local development only: `pnpm --filter @alpacawork/desktop start --no-sandbox`. The error occurs because the sandbox helper installed by `pnpm install` is not owned by `root`. `pnpm` passes `--no-sandbox` to Electron.

### What the window shows

On startup, the desktop app checks four conditions in order and opens the first match:

1. **You previously connected with "Use alpacawork on another PC"**: The desktop app opens the saved server. If the saved server cannot be reached, the desktop app shows a waiting screen, where "Change connection" lets you switch servers.
2. **alpacawork is installed for your user and the alpacawork server is running**: The desktop app opens the local alpacawork UI. "Installed" means `installation.json` exists (`alpacawork setup` writes `installation.json`; see [Files the app reads and writes](#files-the-app-reads-and-writes)).
3. **alpacawork is installed for your user, but the alpacawork server is stopped**: The desktop app shows a waiting screen. If you installed alpacawork from a terminal, run `alpacawork start` in a terminal. If the desktop app installed alpacawork, run `$XDG_DATA_HOME/alpacawork/desktop-node/node-v24.16.0-<platform>/bin/alpacawork start` (default `~/.local/share/...`; `<platform>` is `linux-x64` or `darwin-arm64`). Once the server starts, the desktop app opens the UI automatically.
4. **alpacawork is not installed for your user**: The desktop app opens the "Welcome to alpacawork" window with two choices, "Use on this PC" and "Use alpacawork on another PC". Read [What "Use on this PC" does](#what-use-on-this-pc-does) before clicking "Use on this PC", because clicking "Use on this PC" can install alpacawork on your PC.

After the window opens, switch servers from the app menu via "Connection Settings" (`Ctrl+Shift+,` on Linux; `Cmd+Shift+,` on Mac), or in the alpacawork UI via Settings → General → Connection. "Connection Settings" shows the same two choices as the "Welcome to alpacawork" window. Reload the page with `Ctrl+R` on Linux or `Cmd+R` on Mac.

### Run the unit tests

If `pnpm --filter @alpacawork/desktop start` is still running, open a separate terminal. Run `pnpm --filter @alpacawork/desktop test` from the repository root. No build step is needed before running the unit tests. The unit tests pass when the final summary reports `fail 0`.

## Try the app without changing your own alpacawork

Launching the desktop app does not change your alpacawork installation or server configuration. The desktop app writes only to its own `alpacawork-desktop` folder (see [Files the app reads and writes](#files-the-app-reads-and-writes)). Because the desktop app opens your real alpacawork server, actions in the window affect your real alpacawork just like actions in a browser. Only clicking "Use on this PC" can install alpacawork on your PC. Installation runs only when alpacawork is not installed for your user (see [What "Use on this PC" does](#what-use-on-this-pc-does)).

### Start with a clean state

On Linux, use a temporary `XDG_CONFIG_HOME` when alpacawork is already installed and you want to see the "Welcome to alpacawork" window. Use the same method to launch the desktop app without opening your own alpacawork server. Both `installation.json` and `alpacawork-desktop` live under `XDG_CONFIG_HOME` (default `~/.config`). Pointing `XDG_CONFIG_HOME` to a temporary directory starts the desktop app as if alpacawork is not installed and the desktop app has never run. Your own alpacawork keeps running and is not touched. Before starting, complete steps 1 and 2 of [Run from source](#run-from-source) (`pnpm install --frozen-lockfile` and `pnpm build:packages`).

1. From the repository root, start the desktop app with a temporary `XDG_CONFIG_HOME` to open the "Welcome to alpacawork" window (append `--no-sandbox` to the second line if your Linux PC hits a `chrome-sandbox` error):
   ```sh
   d=$(mktemp -d)
   XDG_CONFIG_HOME=$d pnpm --filter @alpacawork/desktop start
   ```
2. Do not click "Use on this PC". Because `$XDG_CONFIG_HOME/alpacawork/installation.json` does not exist in the temporary directory, the installer runs a real `alpacawork setup`. What happens to your existing login service, data folder (default `~/alpacawork`), and configuration when alpacawork is already installed has not been verified.
3. To test connecting to a server, choose "Use alpacawork on another PC" and enter the URL you use to open your alpacawork in a browser. The desktop app opens your alpacawork and saves the URL in `$d/alpacawork-desktop/server-url`.
4. Close the desktop app, then delete the temporary directory in the same terminal with `rm -r "$d"`.

**On a Mac**: Clean-state isolation has not been verified on a real Mac. A temporary `XDG_CONFIG_HOME` hides `installation.json` (`$XDG_CONFIG_HOME/alpacawork/`), so the desktop app treats alpacawork as not installed. However, `XDG_CONFIG_HOME` does not move `~/Library/Application Support/alpacawork-desktop`, so saved connections and logs still use your real app folder. To keep everything separate, use a macOS user account without alpacawork installed.

### What "Use on this PC" does

What clicking "Use on this PC" does depends on your PC:

- **alpacawork is already installed for your user**: Nothing is installed. If the server is running, the desktop app opens the local alpacawork UI. If the server is stopped and the desktop app installed alpacawork, the desktop app starts the server and opens the UI. If the server is stopped and you installed alpacawork from a terminal, the desktop app leaves the installation untouched and shows the waiting screen.
- **alpacawork is not installed for your user, on Apple silicon Mac or Linux x64**: The desktop app installs alpacawork. The rest of this section describes that setup.
- **Any other platform**: Nothing is installed. The window shows "This PC can't run alpacawork" and offers "Use alpacawork on another PC".

Setup runs [installers/unix.sh](installers/unix.sh), even when the desktop app runs from source. Setup requires an internet connection and at least 512 MB of free disk space. The script performs three steps:

1. Downloads Node `24.16.0` from `nodejs.org` into `$XDG_DATA_HOME/alpacawork/desktop-node/` (or `~/.local/share/alpacawork/desktop-node/` if `XDG_DATA_HOME` is unset).
2. Installs the latest `alpacawork` package from npm (not your local repository build) into the `desktop-node` folder. The `alpacawork` binary goes into `node-v24.16.0-<platform>/bin/alpacawork` under `desktop-node` (`<platform>` is `linux-x64` or `darwin-arm64`) and is not added to your shell `PATH`.
3. Runs `alpacawork setup`, which registers a login service for your user (a systemd user service on Linux; a launchd agent in `~/Library/LaunchAgents` on macOS), creates the data folder (default `~/alpacawork`), and writes configuration under `$XDG_CONFIG_HOME/alpacawork/` (default `~/.config/alpacawork/`).

While setup runs, the window shows "Getting things ready" and moves through "Downloading", "Installing alpacawork", and "Setting up alpacawork". Setup takes a few minutes and opens the installed alpacawork UI when finished. Clicking "Cancel" stops setup immediately and returns to the "Welcome to alpacawork" window. Files already downloaded or installed remain on disk. Clicking "Use on this PC" again resumes from where setup stopped. If setup fails, the window shows "Setup couldn't finish". Clicking "View log" opens `install.log` in the `alpacawork-desktop` folder (see [Files the app reads and writes](#files-the-app-reads-and-writes)).

**No removal procedure**: There is no verified way to remove what "Use on this PC" installs. Click "Use on this PC" only in an environment you can recreate, such as a virtual machine or a test user account.

To check the installer behavior without installing anything on your PC, run `pnpm --filter @alpacawork/desktop test`. [tests/installer.test.js](tests/installer.test.js) runs [installers/unix.sh](installers/unix.sh) in a temporary directory with a fake `alpacawork` package and commands.

### Files the app reads and writes

| File or folder | Linux path | macOS path | App access |
|---|---|---|---|
| `installation.json` | `$XDG_CONFIG_HOME/alpacawork/installation.json` (default `~/.config/alpacawork/installation.json`) | `$XDG_CONFIG_HOME/alpacawork/installation.json` (default `~/.config/alpacawork/installation.json`) | Read only (`alpacawork setup` writes `installation.json`) |
| `alpacawork-desktop` folder | `$XDG_CONFIG_HOME/alpacawork-desktop` (default `~/.config/alpacawork-desktop`) | `~/Library/Application Support/alpacawork-desktop` | Read and write (only folder the desktop app writes to) |

The `alpacawork-desktop` folder stores the saved server URL (`server-url`), the installer log (`install.log`), and browser data for the opened UI. Deleting the `alpacawork-desktop` folder resets the desktop app to its first-run state.

## Build a package

### On Linux x64

1. Complete step 1 of [Run from source](#run-from-source) (`pnpm install --frozen-lockfile`) if you have not already done so.
2. From the repository root, run `pnpm --filter @alpacawork/desktop package`. `pnpm --filter @alpacawork/desktop package` also builds the shared packages and the desktop app. No extra tools were needed on Ubuntu 24.04 x64.
3. Find the built package at `apps/desktop/dist-packages/alpacawork-<version>-linux-amd64.deb`, where `<version>` is the `version` field in `apps/desktop/package.json`.

### On GitHub

The "Build desktop packages" workflow builds the Linux x64 `.deb` package and the Apple silicon Mac `.zip` package. Running `pnpm --filter @alpacawork/desktop package` on a Mac has not been verified, so the "Build desktop packages" workflow is the only way to build the Mac package. The workflow does not run on pull requests from forks. Adding labels requires write access to the alpacawork repository. Without write access, there is currently no way to build the Mac package yourself. Ask a maintainer instead.

1. Add the `build-desktop` label to a pull request opened from a branch in the alpacawork repository.
2. Wait until "Build desktop packages" shows a passing check on the pull request's Checks tab. The workflow builds the pull request's head commit.
3. Open "Build desktop packages" from the pull request's Checks tab (or the Actions tab) and download the zip file from Artifacts:
   - `alpacawork-desktop-linux-x64.zip` contains `alpacawork-<version>-linux-amd64.deb`.
   - `alpacawork-desktop-mac-arm64.zip` contains `alpacawork-<version>-mac-arm64.zip`.

With write access to the alpacawork repository, you can also run "Build desktop packages" manually for a branch from the Actions tab.

## Open a built package

### Linux x64

Extract and launch the `.deb` without installing it using `dpkg-deb` (included on Debian and Ubuntu; verified on Ubuntu 24.04 x64). Installing the `.deb` with `apt` has not been verified and is not covered in this guide.

1. Extract the `.deb` into `/tmp/alpacawork-desktop` with `dpkg-deb -x <deb-path> /tmp/alpacawork-desktop`. For a local build, run `dpkg-deb` from the repository root with `apps/desktop/dist-packages/alpacawork-<version>-linux-amd64.deb` as `<deb-path>`. For a GitHub build, use the path to `alpacawork-<version>-linux-amd64.deb` extracted from `alpacawork-desktop-linux-x64.zip`.
2. Launch the extracted desktop app with `--no-sandbox`. The flag is needed because the extracted `chrome-sandbox` file is not owned by `root`. Extracting and launching installs nothing on your PC.
   - To launch with your normal config (following [What the window shows](#what-the-window-shows)), run `/tmp/alpacawork-desktop/opt/alpacawork/alpacawork-desktop --no-sandbox`.
   - To launch without opening your own alpacawork (as in [Start with a clean state](#start-with-a-clean-state)), start with a temporary `XDG_CONFIG_HOME`. Run `rm -r "$d"` after closing the desktop app:
     ```sh
     d=$(mktemp -d)
     XDG_CONFIG_HOME=$d /tmp/alpacawork-desktop/opt/alpacawork/alpacawork-desktop --no-sandbox
     ```
3. After closing the desktop app, remove the extracted package directory with `rm -r /tmp/alpacawork-desktop`.

### Apple silicon Mac

Opening the Mac package has not been verified on a real Mac yet. To try the package without opening your own alpacawork, see the Mac note in [Start with a clean state](#start-with-a-clean-state) before opening `alpacawork.app`.

1. Unzip the downloaded `alpacawork-desktop-mac-arm64.zip`.
2. Unzip the inner `alpacawork-<version>-mac-arm64.zip` to extract `alpacawork.app`.
3. Open `alpacawork.app`. macOS blocks the first launch because the package is not signed with an Apple Developer ID or notarized (checked by Apple before distribution).
4. Open System Settings → Privacy & Security and click "Open Anyway".
5. The desktop app opens and follows [What the window shows](#what-the-window-shows). Read [What "Use on this PC" does](#what-use-on-this-pc-does) before clicking "Use on this PC".

If `alpacawork.app` does not open, launch the desktop app using [Run from source](#run-from-source) instead.
