# Desktop installer protocol

On macOS arm64 and Linux x64, Electron runs `/bin/sh unix.sh <language> <log-path> <installation-path>` as the current user. The shared `installationPath` supplies the third argument. The main process allows one setup at a time and runs the script in its own process group so Cancel can stop it and its children.

The script writes progress to stdout as `step download`, `step install`, or `step setup`. It can report `fail network`, `fail disk`, or `fail unsupported`. Otherwise the exit status reports success or failure. Command output goes to the private installer log.

The script downloads and checks Node, installs the alpacawork npm package, and calls `alpacawork setup`. If an installation is already recorded, the script proceeds only when its own package marker is present and the record names its Node executable. The setup checkpoint distinguishes resuming setup from restarting a stopped service with `alpacawork start`. For other installations, the script exits successfully and the app waits for the existing server. Windows uses existing native server discovery and has no local installer.

The installer returns no URL. At startup and after setup, the app reads the recorded workspace, calls the shared `readConnection`, and checks the live workspace and generation at `/api/identity` before opening it.

For local setup tests, set `ALPACAWORK_DESKTOP_PACKAGE` to the absolute path of a fake npm tarball. Use independent HOME, XDG config and data directories, and point `ALPACAWORK_SERVER` at the test endpoint. Real setup registers a service.
