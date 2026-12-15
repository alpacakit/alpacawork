# alpacawork desktop

The app opens one alpacawork server. It discovers a running local installation or remembers the address entered in connection settings. On macOS arm64 and Linux x64 it can also run the local installer. On Windows x64 it can find an existing native server or connect to another PC.

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build:packages
pnpm --filter @alpacawork/desktop start
pnpm --filter @alpacawork/desktop test
```

If Linux development startup reports a `chrome-sandbox` ownership error, use `pnpm --filter @alpacawork/desktop start --no-sandbox` with an isolated profile and a synthetic server for local testing.

Run `pnpm --filter @alpacawork/desktop package` to build for the current OS. Packages go to `apps/desktop/dist-packages/`. Use the Linux x64 `.deb` to install the Chromium sandbox support and desktop launcher. On Apple silicon the ZIP contains `alpacawork.app` with a local ad-hoc signature.

The **Build desktop packages** workflow builds both as downloadable artifacts. Add the `build-desktop` label to a pull request from this repository to build its head commit. Once the workflow is on the default branch, you can also run it from the Actions tab.

Use **Settings → General → Connection**, or **Connection Settings** in the app menu (`Cmd/Ctrl+Shift+,`), to switch servers. `Cmd/Ctrl+R` reloads the workspace. For voice input, use a secure origin such as HTTPS or loopback.

For tests, use separate HOME, XDG config and data directories. The app uses the OS application-data directory's `alpacawork-desktop` folder for its profile and installer log. See [the installer protocol](installers/README.md) for testing local setup.
