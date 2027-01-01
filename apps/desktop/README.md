# alpacawork desktop

The alpacawork desktop app is an Electron app that opens the alpacawork web UI in a dedicated window. It connects to an alpacawork server on your PC or on another PC. This guide is for developers who have this repository checked out. Use it to run the app from source, run its unit tests, try the first-run screen without changing your own alpacawork, or build and open packages. Packages you build yourself or download from a workflow run are for testing only.

## Supported platforms

- Supported targets: Linux x64, Apple silicon Mac (macOS arm64) and Windows x64. On Windows, the app and the server run without WSL.
- Unsupported targets: Intel Macs (macOS x64) and Linux arm64. The app does not start on them.

## Prerequisites

- Node.js `24.24.0` (listed in [`.nvmrc`](../../.nvmrc); with nvm, run `nvm use`).
- pnpm `11.6.0` (with Corepack, run `corepack enable`).
- See [Development environment](../../CONTRIBUTING.md#development-environment) for setup details.
- On Linux, a graphical desktop session (X11 or Wayland) is required to open the app window.
- Run all `pnpm` commands from the repository root.

1. Install dependencies:
   ```sh
   pnpm install --frozen-lockfile
   ```
2. Build the shared workspace packages that the desktop app and its unit tests import:
   ```sh
   pnpm build:packages
   ```

## Run from source

Running from source has been verified on Ubuntu 24.04 x64. Running from source on Apple silicon Mac and Windows is not verified; the same commands apply without `--no-sandbox`.

On macOS, the menu bar takes the app name from its bundle. To check the name shown to users, open the built `alpacawork.app` as described in [Open a built package](#open-a-built-package).

1. If you have not already done so, complete [Prerequisites](#prerequisites).
2. From the repository root, build and launch the desktop app:
   ```sh
   pnpm --filter @alpacawork/desktop start
   ```
   The command builds `@alpacawork/desktop` first, then opens the desktop window. The terminal stays busy until you close the app. If the **Welcome to alpacawork** window opens, read [Before clicking "Run AI on this PC"](#before-clicking-run-ai-on-this-pc) before clicking **Run AI on this PC**.
3. On Linux, if `pnpm --filter @alpacawork/desktop start` exits with a `chrome-sandbox` owner or permission error, pass `--no-sandbox` for local development only:
   ```sh
   pnpm --filter @alpacawork/desktop start --no-sandbox
   ```
   This `chrome-sandbox` error occurs when the Electron sandbox helper installed by `pnpm install` is not owned by `root`. `pnpm` forwards `--no-sandbox` to Electron.

### What opens on startup

On startup, the desktop app checks three conditions in order and opens the first match:

1. **A remote server address is already saved**: The app checks the saved server address.
   - If the server responds, the app opens its UI.
   - If the server cannot be reached, the app stays on the **Connecting to alpacawork** waiting screen, shows the server address, and retries automatically. Click **Change connection** to switch servers.
2. **No remote server address is saved, and alpacawork is installed for your user**: The app checks for the installation record (`$XDG_CONFIG_HOME/alpacawork/installation.json`, default `~/.config/alpacawork/installation.json`) and probes the local server recorded inside it.
   - If the local server is running, the app opens the local alpacawork UI.
   - If the local server is stopped, the app shows the **Starting alpacawork** waiting screen. After 10 seconds without a server, it shows **alpacawork couldn't start** with **Try again**, for example because an earlier setup failed partway:
     - If the desktop app installed alpacawork, **Try again** continues setup from where it stopped and starts the server.
     - If you installed alpacawork from a terminal, the app leaves your installation untouched and asks you to run `alpacawork start`.
   - Once the local server starts, the desktop app opens the UI automatically.
3. **No remote server address is saved, and alpacawork is not installed for your user**: The app opens the **Welcome to alpacawork** window with two choices:
   - **Run AI on this PC** — Before selecting **Run AI on this PC**, read [Before clicking "Run AI on this PC"](#before-clicking-run-ai-on-this-pc).
   - **Connect to AI running on another PC** — Enter the URL of any running alpacawork server, including a server on the same PC (for example, `http://127.0.0.1:<port>` or `https://my-pc.example.ts.net`). You can omit `https://` or `http://`; without a prefix, the app tries `https://` and then `http://`. Include the port if the server is not on the default port. Usernames and passwords in the URL are rejected. When the server responds, the app opens its UI and saves the URL.

   If you close **Welcome to alpacawork** without choosing, the main window shows **Set up alpacawork** with **Start setup**, which reopens these choices.

### Switch connections, reload, find text, or open developer tools

- To reopen the **Welcome to alpacawork** connection choices after startup, use any of these paths:
  - Press `Ctrl+Shift+,` on Linux and Windows or `Cmd+Shift+,` on Mac, or open the **alpacawork** menu and choose **Connection Settings**. On Linux and Windows, press `Alt` first if the menu bar is hidden.
  - In a connected alpacawork UI, open **Settings → General → Connection** and click **Change**.
  - On the **Starting alpacawork** or **Connecting to alpacawork** waiting screen, click **Change connection**.
  - On the **Set up alpacawork** waiting screen, click **Start setup**.
- To reload the current window (or retry immediately on the waiting screen), press `Ctrl+R` on Linux and Windows or `Cmd+R` on Mac, or choose **View → Reload**.
- To find text in the connected alpacawork UI, press `Ctrl+F` on Linux and Windows or `Cmd+F` on Mac, or choose **Edit → Find**. `Enter` and `Shift+Enter` move to the next and previous match, and `Esc` closes the search.
- To open or close Chromium's developer tools for the focused window, use a shortcut or the **View** menu:
  - **Developer Tools**: `Ctrl+Shift+I` on Linux and Windows or `Cmd+Option+I` on Mac. `F12` also works.
  - **JavaScript Console** (opens the tools on the Console panel): `Ctrl+Alt+J` on Linux and Windows or `Cmd+Option+J` on Mac. `Ctrl+Shift+J` makes the conversation taller.

### Before clicking "Run AI on this PC"

What clicking **Run AI on this PC** does depends on whether `$XDG_CONFIG_HOME/alpacawork/installation.json` (default `~/.config/alpacawork/installation.json`, where `~` is `%USERPROFILE%` on Windows) exists:

- **If `installation.json` exists and the local server is running**: Nothing is installed. The app clears any saved remote server address and opens your local alpacawork UI.
- **If `installation.json` exists and the local server is stopped**: If the desktop app installed alpacawork, the app finishes any setup steps that are left, starts the server and opens the UI. If you installed alpacawork from a terminal, the app leaves your installation untouched, clears any saved remote server address, and asks you to run `alpacawork start`.
- **If `installation.json` does not exist** (because alpacawork is not installed for your user, or because a temporary `XDG_CONFIG_HOME` hides `installation.json`):
  The app runs [`installers/unix.sh`](installers/unix.sh) on Linux and Mac or [`installers/windows.ps1`](installers/windows.ps1) on Windows, even when launched from source. Setup requires internet access and at least 512 MB of free disk space, and writes outside the desktop app's own folder:
  1. Downloads Node `24.24.0` from `nodejs.org` into `$XDG_DATA_HOME/alpacawork/desktop-node/node-v24.24.0-<platform>/` (default `~/.local/share/alpacawork/desktop-node/node-v24.24.0-<platform>/`, where `<platform>` is `linux-x64`, `darwin-arm64` or `win-x64`).
  2. Installs the latest `alpacawork` package from npm (not your local repository build) into that `node-v24.24.0-<platform>` folder, without adding `alpacawork` to your shell `PATH`. On Windows, this step fails with `alpacawork` 0.1.15 and earlier; see [Choose the alpacawork package on Windows](#choose-the-alpacawork-package-on-windows).
  3. Runs `alpacawork setup --yes --lang <lang> --no-open` (where `<lang>` is the desktop app's UI language—`en`, `ja`, `zh-CN`, `es`, or `pt-BR`), which makes five changes:
     - Initializes the data folder (default `~/alpacawork`).
     - Creates `~/.local/share/alpacawork/releases`.
     - Writes configuration under `$XDG_CONFIG_HOME/alpacawork/` (default `~/.config/alpacawork/`).
     - Adds the alpacawork skill for your AI agents in `~/.agents/skills/alpacawork`.
     - Registers a user login service (a systemd user service on Linux; a launchd agent in `~/Library/LaunchAgents` on macOS; a task in Task Scheduler on Windows).

What to expect if the installer runs:

- While setup runs, the window shows **Getting this PC ready** and checks off **Downloading required files**, **Installing alpacawork**, and **Configuring and starting** as each finishes. Steps an earlier run completed are already checked. Setup can take a few minutes and opens the UI when finished.
- Clicking **Cancel** stops setup immediately and returns to **Welcome to alpacawork**. Already downloaded or installed files stay on disk, and clicking **Run AI on this PC** again resumes from where setup stopped.
- If setup fails, the window shows **Setup couldn't finish**. **Try again** resumes from the step that failed. **View log** opens `install.log` inside the `alpacawork-desktop` folder (see [Where the app stores files](#where-the-app-stores-files)).

Important limitations:

- **What is verified**: A real install through **Run AI on this PC** has been verified on an Apple silicon Mac. On Linux x64, the installer has been verified only with a stand-in for `systemctl`, not from the app with a real systemd user service. On Windows x64, a packaged app on a GitHub runner installed a package built from this repository and opened the UI. On a real Windows 11 PC, the same installer script has been verified, but not from the app's button.
- **Removal**: To remove the app, its settings and everything **Run AI on this PC** installs, follow [Uninstall](../../docs/manage.md#uninstall). Its commands have been verified on Linux x64, also with a stand-in for `systemctl`; they are not verified on a Mac. For Windows, see [Remove everything on Windows](#remove-everything-on-windows).
- To check installer behavior without changing your PC, run the unit tests in [Run the unit tests](#run-the-unit-tests). [`tests/installer.test.js`](tests/installer.test.js) tests [`installers/unix.sh`](installers/unix.sh) in a temporary directory with fake commands. [`desktop-installer.test.mjs`](../../scripts/testing/windows/desktop-installer.test.mjs) tests [`installers/windows.ps1`](installers/windows.ps1) with a real installation, so run it only on GitHub: the **Windows host** workflow runs it on a pull request that changes `windows.ps1`, `installer.js` or `installer-hosts.js`, or by hand with `gh workflow run windows.yml --ref <branch>` (needs write access).

### Choose the alpacawork package on Windows

`alpacawork` 0.1.15 and earlier on npm do not run on Windows without WSL. Until a later version is published, have the app install a package built from this repository:

1. On the **Actions** tab, open the latest successful [**Windows host**](https://github.com/alpacakit/alpacawork/actions/workflows/windows.yml) run of the branch you want to try, and download and unzip `windows-host-packages` from **Artifacts**. Use the `.tgz` file whose name contains `0.0.1`.
2. Quit the app if it is open, then start it from PowerShell with the full path of that file. These commands start the app [installed from the `.exe`](#windows-x64-exe); if you run from source, replace the second line with `pnpm --filter @alpacawork/desktop start`. The setting lasts until you close PowerShell and does not reach an app opened from the Start menu.
   ```powershell
   $env:ALPACAWORK_DESKTOP_PACKAGE = "<full path of the .tgz file>"
   & "$env:LOCALAPPDATA\Programs\@alpacaworkdesktop\alpacawork.exe"
   ```
3. Click **Run AI on this PC**.

### Remove everything on Windows

If you set `XDG_DATA_HOME`, use it in place of `$env:USERPROFILE\.local\share`.

1. Quit the app.
2. Run this in PowerShell, and press Enter when the list of what will be removed appears. If no folder in `desktop-node` contains `alpacawork.cmd`, setup stopped before installing alpacawork; go to step 3. If the command fails, fix the cause and run it again before step 3.
   ```powershell
   & (Get-Item "$env:USERPROFILE\.local\share\alpacawork\desktop-node\node-*\alpacawork.cmd" | Select-Object -Last 1).FullName uninstall
   ```
   It removes the Task Scheduler task, the releases, the configuration and the alpacawork skill, and keeps the data folder.
3. When you see "alpacawork was removed from this PC", or if there was no `alpacawork.cmd` in step 2, delete the Node.js the app installed. Deleting it earlier can leave you unable to run step 2 again.
   ```powershell
   Remove-Item -Recurse "$env:USERPROFILE\.local\share\alpacawork\desktop-node"
   ```
4. Delete `%APPDATA%\alpacawork-desktop`. If you installed the app with the `.exe`, also uninstall **alpacawork** in **Settings → Apps → Installed apps**.
5. If you don't need your tasks and files, delete the data folder (default `%USERPROFILE%\alpacawork`). Deleting it can't be undone.

## Run the unit tests

The **Build desktop packages** workflow runs the unit tests on Linux x64 and Apple silicon Mac. Running them on Windows is not verified, and the tests of `unix.sh` are skipped there. The tests of `windows.ps1` run only on GitHub; see the end of [Before clicking "Run AI on this PC"](#before-clicking-run-ai-on-this-pc).

1. If you have not already done so, complete [Prerequisites](#prerequisites) (`pnpm install --frozen-lockfile` and `pnpm build:packages`). Building `@alpacawork/desktop` itself is not required for unit tests.
2. From the repository root (in a separate terminal if the desktop app is still running), run:
   ```sh
   pnpm --filter @alpacawork/desktop test
   ```
3. Confirm the summary at the end reports `fail 0`.

## Try the first-run screen without changing your alpacawork

Launching the desktop app does not change your alpacawork installation or server configuration. Connecting to a server also leaves your installation unchanged. Unless you run the installer from **Run AI on this PC**, the app writes only to its own `alpacawork-desktop` folder. Actions inside a connected alpacawork UI still affect that server, just like actions in a browser.

### Linux x64

Clean-state testing on Linux has been verified on Ubuntu 24.04 x64. On Linux, both `installation.json` and the `alpacawork-desktop` folder live under `XDG_CONFIG_HOME` (default `~/.config`). Setting `XDG_CONFIG_HOME` to a temporary directory opens **Welcome to alpacawork** without touching your real alpacawork installation or `alpacawork-desktop` folder.

1. If you have not already done so, complete [Prerequisites](#prerequisites) (`pnpm install --frozen-lockfile` and `pnpm build:packages`).
2. From the repository root, create a temporary directory and launch the desktop app with `XDG_CONFIG_HOME` set to that directory:
   ```sh
   d=$(mktemp -d)
   XDG_CONFIG_HOME="$d" pnpm --filter @alpacawork/desktop start
   ```
   If your Linux PC hits a `chrome-sandbox` error, append `--no-sandbox` to `XDG_CONFIG_HOME="$d" pnpm --filter @alpacawork/desktop start`. The **Welcome to alpacawork** window opens.
3. Do not click **Run AI on this PC** in the temporary session. Because the temporary `XDG_CONFIG_HOME` hides `installation.json`, clicking **Run AI on this PC** runs a real installation even if alpacawork is already installed on your PC. How a second installation interacts with an existing installation and login service is not verified.
4. To test connecting to a server, click **Connect to AI running on another PC** and enter the URL of a running alpacawork server (for example, the URL you open in your browser, or a separate test server started with [Running from source](../../CONTRIBUTING.md#running-from-source)). The app opens that server and saves the URL in `$d/alpacawork-desktop/server-url`.
5. Close the desktop app, then delete the temporary directory in the terminal where you set `d`:
   ```sh
   rm -r "$d"
   ```

### Apple silicon Mac (macOS arm64)

Clean-state testing on macOS is not verified on a real Mac. Setting `XDG_CONFIG_HOME` hides `installation.json`, but macOS still reads and writes your real `~/Library/Application Support/alpacawork-desktop` folder (including any saved `server-url`). To test from a clean state without touching your own alpacawork or `alpacawork-desktop` folder, use a separate macOS user account:

1. Create or sign in to a separate macOS user account that does not have alpacawork installed (in macOS **System Settings → Users & Groups**, add a user if needed, then sign in as that user).
2. In that account, launch the desktop app using [Run from source](#run-from-source) or [Apple silicon Mac (`.zip`)](#apple-silicon-mac-zip) under [Open a built package](#open-a-built-package). The **Welcome to alpacawork** window opens.
3. Do not click **Run AI on this PC** unless you want to run a real installation in that account (see [Before clicking "Run AI on this PC"](#before-clicking-run-ai-on-this-pc)).
4. To test connecting to a server, click **Connect to AI running on another PC** and enter the URL of a running alpacawork server.
5. Close the desktop app, then clean up by removing that macOS user account or deleting `~/Library/Application Support/alpacawork-desktop` in that account.

### Windows x64

Clean-state testing on Windows is not verified. Use a separate Windows user account, as on a Mac.

## Build a package

### Build locally (Linux x64)

Local packaging produces a `.deb` package and has been verified on Ubuntu 24.04 x64. Building a package locally on macOS or Windows is not verified; build those packages on GitHub instead.

1. If you have not already done so, complete [Prerequisites](#prerequisites) (step 2, `pnpm build:packages`, is optional because `package` runs it for you).
2. From the repository root, build the Linux `.deb` package:
   ```sh
   pnpm --filter @alpacawork/desktop package
   ```
   `pnpm --filter @alpacawork/desktop package` also builds the shared workspace packages and `@alpacawork/desktop`.
3. Find the built package at `apps/desktop/dist-packages/alpacawork-<version>-linux-amd64.deb` (relative to the repository root), where `<version>` is the `version` field in `apps/desktop/package.json`.

### Build on GitHub (Linux x64, Apple silicon Mac and Windows x64)

The **Build desktop packages** workflow ([`.github/workflows/desktop-build.yml`](../../.github/workflows/desktop-build.yml)) builds the Linux x64 `.deb` package, the Apple silicon Mac `.zip` package and the Windows x64 `.exe` installer. It runs in three cases:

- **On a release**: the **Release** workflow builds the packages from the version's tag before it publishes anything. It attaches them to the GitHub Release when `version` in `apps/desktop/package.json` is the release's version.
- **On a pull request** that changes the version (the root `package.json`), the installer or how the app is packaged. The workflow file lists the paths.
- **By hand**, on any branch. You need write access to `alpacakit/alpacawork`; without it, ask a maintainer to run the build.

To build by hand and download the packages:

1. Start the workflow with the GitHub CLI (or trigger **Build desktop packages** from the repository's **Actions** tab):
   ```sh
   gh workflow run desktop-build.yml --ref <branch>
   ```
2. Wait for the **Build desktop packages** run to finish on the **Actions** tab (or check status with `gh run list --workflow desktop-build.yml` and `gh run watch <run-id>`).
3. Open the completed run on the **Actions** tab and download the zip file you need from **Artifacts** within 7 days (`<version>` is the `version` field in `apps/desktop/package.json`):
   - `alpacawork-desktop-linux-x64.zip` contains `alpacawork-<version>-linux-amd64.deb`.
   - `alpacawork-desktop-mac-arm64.zip` contains `alpacawork-<version>-mac-arm64.zip`.
   - `alpacawork-desktop-win-x64.zip` contains `alpacawork-<version>-win-x64.exe`.

   Each also contains the update files (`latest*.yml`, and `.blockmap` on Mac and Windows) that an installed app uses to update.

## Open a built package

### Linux x64 (`.deb`)

Extract and run the `.deb` without installing it using `dpkg-deb` (included on Debian and Ubuntu; verified on Ubuntu 24.04 x64). Installing the `.deb` with `apt` is not verified and is not covered in this guide. In this section, `<version>` is the `version` field in `apps/desktop/package.json`.

1. If you downloaded `alpacawork-desktop-linux-x64.zip` from GitHub, unzip it to extract `alpacawork-<version>-linux-amd64.deb`:
   ```sh
   unzip alpacawork-desktop-linux-x64.zip
   ```
2. Extract the `.deb` into `/tmp/alpacawork-desktop`:
   - For a local build (from the repository root), replace `<deb-path>` with `apps/desktop/dist-packages/alpacawork-<version>-linux-amd64.deb`.
   - For a GitHub build, replace `<deb-path>` with the path to `alpacawork-<version>-linux-amd64.deb` extracted in step 1.
   ```sh
   dpkg-deb -x <deb-path> /tmp/alpacawork-desktop
   ```
3. Launch the extracted desktop app with `--no-sandbox`. Extracting and launching installs nothing on your PC. The `--no-sandbox` flag is required because the extracted `chrome-sandbox` file is not owned by `root`:
   - To launch with your normal config (following [What opens on startup](#what-opens-on-startup)):
     ```sh
     /tmp/alpacawork-desktop/opt/alpacawork/alpacawork-desktop --no-sandbox
     ```
   - To launch with a clean state, start with a temporary `XDG_CONFIG_HOME`. The **Welcome to alpacawork** window opens without reading your existing alpacawork. Do not click **Run AI on this PC** in that session:
     ```sh
     d=$(mktemp -d)
     XDG_CONFIG_HOME="$d" /tmp/alpacawork-desktop/opt/alpacawork/alpacawork-desktop --no-sandbox
     ```
4. After closing the desktop app, remove the extracted package directory:
   ```sh
   rm -r /tmp/alpacawork-desktop
   ```
   If you launched with a temporary `XDG_CONFIG_HOME`, also run `rm -r "$d"` in the terminal where you set `d`.

### Apple silicon Mac (`.zip`)

In this section, `<version>` is the `version` field in `apps/desktop/package.json`.

1. Unzip the GitHub artifact `alpacawork-desktop-mac-arm64.zip`:
   ```sh
   unzip alpacawork-desktop-mac-arm64.zip
   ```
2. Unzip the inner package archive to extract `alpacawork.app` into any folder (such as `~/Downloads` or a temporary folder; moving `alpacawork.app` to `/Applications` is not required for testing):
   ```sh
   unzip alpacawork-<version>-mac-arm64.zip
   ```
3. Open `alpacawork.app` by double-clicking `alpacawork.app` in Finder or by running `open alpacawork.app`. A package from a release or from a run started by hand is signed with an Apple Developer ID and notarized. A package from a pull request or a local build has only an ad-hoc signature, a local signature without an Apple Developer ID or notarization, so macOS blocks its first launch if it was downloaded.
4. If macOS blocks the launch, open **System Settings → Privacy & Security**, click **Open Anyway**, and confirm opening `alpacawork.app`.
5. The desktop app opens and follows [What opens on startup](#what-opens-on-startup).

### Windows x64 (`.exe`)

In this section, `<version>` is the `version` field in `apps/desktop/package.json`.

1. Unzip the GitHub artifact `alpacawork-desktop-win-x64.zip`.
2. Run `alpacawork-<version>-win-x64.exe`. It installs the app for your user in `%LOCALAPPDATA%\Programs`. The installer is not signed, so if Windows shows **Windows protected your PC**, click **More info** and then **Run anyway**.
3. To use **Run AI on this PC**, start the app as described in [Choose the alpacawork package on Windows](#choose-the-alpacawork-package-on-windows). Otherwise, open **alpacawork** from the Start menu. The desktop app follows [What opens on startup](#what-opens-on-startup).

## Where the app stores files

Unless you run the installer from **Run AI on this PC**, the desktop app reads or writes only these locations:

| File or folder | Linux path | macOS path | Windows path | App access |
|---|---|---|---|---|
| `installation.json` | `$XDG_CONFIG_HOME/alpacawork/installation.json` (default `~/.config/alpacawork/installation.json`) | `$XDG_CONFIG_HOME/alpacawork/installation.json` (default `~/.config/alpacawork/installation.json`) | `%XDG_CONFIG_HOME%\alpacawork\installation.json` (default `%USERPROFILE%\.config\alpacawork\installation.json`) | Read only |
| `alpacawork-desktop` folder | `$XDG_CONFIG_HOME/alpacawork-desktop` (default `~/.config/alpacawork-desktop`) | `~/Library/Application Support/alpacawork-desktop` | `%APPDATA%\alpacawork-desktop` | Read and write |

The `alpacawork-desktop` folder stores the saved remote server URL (`server-url`), the log of **Run AI on this PC** (`install.log`), and Chromium browser data for the opened UI, including text you have not sent yet. The folder stays when you delete the app, so a reinstalled app connects to the saved URL. Deleting the `alpacawork-desktop` folder resets the desktop app without affecting your alpacawork installation.

Additional files created only when you click **Run AI on this PC** without an existing `installation.json` are listed in [Before clicking "Run AI on this PC"](#before-clicking-run-ai-on-this-pc).
