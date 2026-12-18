# alpacawork desktop

The alpacawork desktop app is an Electron app that opens the alpacawork web UI in a dedicated window. It connects to an alpacawork server on your PC or on another PC. This guide is for developers who have this repository checked out. Use it to run the app from source, run its unit tests, try the first-run screen without changing your own alpacawork, or build and open packages. Packages built from this repository are not distributed yet. They are for testing only.

## Supported platforms

- Supported targets: Linux x64 and Apple silicon Mac (macOS arm64).
- Unsupported targets: Windows x64, Intel Macs (macOS x64), and Linux arm64 are not supported. Windows has packaging configuration only.

## Prerequisites

- Node.js `24.16.0` (listed in [`.nvmrc`](../../.nvmrc); with nvm, run `nvm use`).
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

Running from source has been verified on Ubuntu 24.04 x64. Running from source on Apple silicon Mac is not verified; the same commands apply without `--no-sandbox`.

On macOS, the menu bar app name and the icon shown by the Dock and the About panel come from the Electron app bundle used to run the app. Running from source therefore shows `Electron` for these; to check `alpacawork` and its icon, open the built `alpacawork.app` as described in [Open a built package](#open-a-built-package). The About panel still shows the app's own version when running from source.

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
   - If the local server is stopped, the app stays on the **Starting alpacawork** waiting screen until the server starts:
     - If you installed alpacawork from a terminal (`alpacawork` is on your shell `PATH`), run `alpacawork start`.
     - If the desktop app installed alpacawork (`$XDG_DATA_HOME/alpacawork/desktop-node/` exists, default `~/.local/share/alpacawork/desktop-node/`), `alpacawork` is not on your shell `PATH`. Start the server with its full path, replacing `<platform>` with `linux-x64` on Linux x64 or `darwin-arm64` on Apple silicon Mac:
       ```sh
       "${XDG_DATA_HOME:-$HOME/.local/share}/alpacawork/desktop-node/node-v24.16.0-<platform>/bin/alpacawork" start
       ```
   - Once the local server starts, the desktop app opens the UI automatically.
3. **No remote server address is saved, and alpacawork is not installed for your user**: The app opens the **Welcome to alpacawork** window with two choices:
   - **Run AI on this PC** — Before selecting **Run AI on this PC**, read [Before clicking "Run AI on this PC"](#before-clicking-run-ai-on-this-pc).
   - **Connect to AI running on another PC** — Enter the URL of any running alpacawork server, including a server on the same PC (for example, `http://127.0.0.1:<port>` or `https://my-pc.example.ts.net`). You can omit `https://` or `http://`; without a prefix, the app tries `https://` and then `http://`. Include the port if the server is not on the default port. Usernames and passwords in the URL are rejected. When the server responds, the app opens its UI and saves the URL.

   If you close **Welcome to alpacawork** without choosing, the main window shows **Set up alpacawork** with **Start setup**, which reopens these choices.

### Switch connections or reload

- To reopen the **Welcome to alpacawork** connection choices after startup, use any of these paths:
  - Press `Ctrl+Shift+,` on Linux or `Cmd+Shift+,` on Mac, or open the **alpacawork** menu and choose **Connection Settings**. On Linux, press `Alt` first if the menu bar is hidden.
  - In a connected alpacawork UI, open **Settings → General → Connection** and click **Change**.
  - On the **Starting alpacawork** or **Connecting to alpacawork** waiting screen, click **Change connection**.
  - On the **Set up alpacawork** waiting screen, click **Start setup**.
- To reload the current window (or retry immediately on the waiting screen), press `Ctrl+R` on Linux or `Cmd+R` on Mac, or choose **View → Reload**.

### Before clicking "Run AI on this PC"

What clicking **Run AI on this PC** does depends on whether `$XDG_CONFIG_HOME/alpacawork/installation.json` (default `~/.config/alpacawork/installation.json`) exists:

- **If `installation.json` exists and the local server is running**: Nothing is installed. The app clears any saved remote server address and opens your local alpacawork UI.
- **If `installation.json` exists and the local server is stopped**: Nothing new is installed. If the desktop app installed alpacawork, the app starts that server and opens the UI. If you installed alpacawork from a terminal, the app leaves your installation untouched, clears any saved remote server address, and shows the **Starting alpacawork** waiting screen.
- **If `installation.json` does not exist** (because alpacawork is not installed for your user, or because a temporary `XDG_CONFIG_HOME` hides `installation.json`):
  - On any platform other than Linux x64 or Apple silicon Mac, nothing is installed and the window shows **Can’t run AI on this PC**.
  - On Linux x64 or Apple silicon Mac, the app runs [`installers/unix.sh`](installers/unix.sh), even when launched from source. Setup requires internet access and at least 512 MB of free disk space, and writes outside the desktop app's own folder:
    1. Downloads Node `24.16.0` from `nodejs.org` into `$XDG_DATA_HOME/alpacawork/desktop-node/node-v24.16.0-<platform>/` (default `~/.local/share/alpacawork/desktop-node/node-v24.16.0-<platform>/`, where `<platform>` is `linux-x64` or `darwin-arm64`).
    2. Installs the latest `alpacawork` package from npm (not your local repository build) into the `desktop-node` folder, without adding `alpacawork` to your shell `PATH`.
    3. Runs `alpacawork setup --yes --lang <lang> --no-open` (where `<lang>` is the desktop app's UI language—`en`, `ja`, `zh-CN`, `es`, or `pt-BR`), which makes four changes:
       - Initializes the data folder (default `~/alpacawork`).
       - Creates `~/.local/share/alpacawork/releases`.
       - Writes configuration under `$XDG_CONFIG_HOME/alpacawork/` (default `~/.config/alpacawork/`).
       - Registers a user login service (a systemd user service on Linux; a launchd agent in `~/Library/LaunchAgents` on macOS).

What to expect if the installer runs:

- While setup runs, the window shows **Getting things ready** and moves through **Downloading**, **Installing alpacawork**, and **Setting up alpacawork**. Setup takes a few minutes and opens the UI when finished.
- Clicking **Cancel** stops setup immediately and returns to **Welcome to alpacawork**. Already downloaded or installed files stay on disk, and clicking **Run AI on this PC** again resumes from where setup stopped.
- If setup fails, the window shows **Setup couldn’t finish**. Clicking **View log** opens `install.log` inside the `alpacawork-desktop` folder (see [Where the app stores files](#where-the-app-stores-files)).

Important limitations:

- **Real installation is not verified**: Running a real install through **Run AI on this PC** has not been verified on Linux x64 or Apple silicon Mac.
- **No verified removal procedure**: There is no verified way to remove what **Run AI on this PC** installs. When `installation.json` is absent, click **Run AI on this PC** only in a disposable environment such as a virtual machine or a test user account.
- To check installer behavior without changing your PC, run the unit tests in [Run the unit tests](#run-the-unit-tests). [`tests/installer.test.js`](tests/installer.test.js) tests [`installers/unix.sh`](installers/unix.sh) in a temporary directory with fake commands.

## Run the unit tests

Running the unit tests has been verified on Linux x64. Running the unit tests on Apple silicon Mac is not verified.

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

## Build a package

### Build locally (Linux x64)

Local packaging produces a `.deb` package and has been verified on Ubuntu 24.04 x64. Building a package locally on macOS is not verified; build Mac packages on GitHub instead.

1. If you have not already done so, complete [Prerequisites](#prerequisites) (step 2, `pnpm build:packages`, is optional because `package` runs it for you).
2. From the repository root, build the Linux `.deb` package:
   ```sh
   pnpm --filter @alpacawork/desktop package
   ```
   `pnpm --filter @alpacawork/desktop package` also builds the shared workspace packages and `@alpacawork/desktop`.
3. Find the built package at `apps/desktop/dist-packages/alpacawork-<version>-linux-amd64.deb` (relative to the repository root), where `<version>` is the `version` field in `apps/desktop/package.json`.

### Build on GitHub (Linux x64 and Apple silicon Mac)

The **Build desktop packages** workflow ([`.github/workflows/desktop-build.yml`](../../.github/workflows/desktop-build.yml)) builds both the Linux x64 `.deb` package and the Apple silicon Mac `.zip` package.

You need write access to `alpacakit/alpacawork` to run the workflow. The workflow does not run on pull requests from forks. Without write access, ask a maintainer to run the build.

#### From a pull request

Use these steps for a pull request opened from a branch in `alpacakit/alpacawork`:

1. Before adding the label, resolve any merge conflicts between the pull request and `main`. GitHub will not start the workflow while a pull request has merge conflicts.
2. Add the `build-desktop` label to the pull request. Pushing new commits does not rebuild the packages; to rebuild after pushing new commits, remove the `build-desktop` label and add `build-desktop` again.
3. Wait for the **Build desktop packages** run to pass on the pull request's **Checks** tab or the repository's **Actions** tab.
4. Open the completed run and download the artifact zip file from **Artifacts** (`<version>` is the `version` field in `apps/desktop/package.json`):
   - `alpacawork-desktop-linux-x64.zip` contains `alpacawork-<version>-linux-amd64.deb`.
   - `alpacawork-desktop-mac-arm64.zip` contains `alpacawork-<version>-mac-arm64.zip`.

#### Without a pull request

To build packages for a branch without opening a pull request:

1. Start the workflow with the GitHub CLI (or trigger **Build desktop packages** from the repository's **Actions** tab):
   ```sh
   gh workflow run desktop-build.yml --ref <branch>
   ```
2. Wait for the **Build desktop packages** run to finish on the **Actions** tab (or check status with `gh run list --workflow desktop-build.yml` and `gh run watch <run-id>`).
3. Open the completed run on the **Actions** tab and download `alpacawork-desktop-linux-x64.zip` or `alpacawork-desktop-mac-arm64.zip` from **Artifacts**.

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

Opening the built Mac package has not been verified on a real Mac yet. In this section, `<version>` is the `version` field in `apps/desktop/package.json`.

1. Unzip the GitHub artifact `alpacawork-desktop-mac-arm64.zip`:
   ```sh
   unzip alpacawork-desktop-mac-arm64.zip
   ```
2. Unzip the inner package archive to extract `alpacawork.app` into any folder (such as `~/Downloads` or a temporary folder; moving `alpacawork.app` to `/Applications` is not required for testing):
   ```sh
   unzip alpacawork-<version>-mac-arm64.zip
   ```
3. Open `alpacawork.app` by double-clicking `alpacawork.app` in Finder or by running `open alpacawork.app`. macOS blocks the first launch because the test package uses an ad-hoc signature. An ad-hoc signature is a local signature without an Apple Developer ID or notarization.
4. Open **System Settings → Privacy & Security**, click **Open Anyway**, and confirm opening `alpacawork.app`.
5. The desktop app opens and follows [What opens on startup](#what-opens-on-startup).

## Where the app stores files

During normal use (without running the installer from **Run AI on this PC**), the desktop app reads or writes only these locations:

| File or folder | Linux path | macOS path | App access |
|---|---|---|---|
| `installation.json` | `$XDG_CONFIG_HOME/alpacawork/installation.json` (default `~/.config/alpacawork/installation.json`) | `$XDG_CONFIG_HOME/alpacawork/installation.json` (default `~/.config/alpacawork/installation.json`) | Read only |
| `alpacawork-desktop` folder | `$XDG_CONFIG_HOME/alpacawork-desktop` (default `~/.config/alpacawork-desktop`) | `~/Library/Application Support/alpacawork-desktop` | Read and write |

The `alpacawork-desktop` folder stores the saved remote server URL (`server-url`), the installer log (`install.log`), and Chromium browser data for the opened UI. Deleting the `alpacawork-desktop` folder resets the desktop app without affecting your alpacawork installation.

Additional files created only when you click **Run AI on this PC** without an existing `installation.json` are listed in [Before clicking "Run AI on this PC"](#before-clicking-run-ai-on-this-pc).
