# Desktop installer protocol

On Apple silicon macOS and x64 Linux, run `/bin/sh unix.sh <language> <log-path>` as the current user. Pass a BCP 47 language tag such as `en` or `ja` and an absolute path to a writable, private log. Create its parent directory before starting. Allow one install at a time. Run the installer in its own process group so Cancel can stop its children as well as the shell.

Read stdout one line at a time:

| Line | Meaning |
| --- | --- |
| `step download`, `step install`, `step setup` | The stage starting now. Completed stages can be skipped. |
| `restart` | A reboot is needed. Reserved for a future adapter. |
| `fail network`, `fail disk`, `fail unsupported` | A known failure. |

A terminal line (`restart` or `fail <key>`) ends the protocol and takes precedence over the exit code. With no terminal line, exit 0 means complete and any other exit means `other`. Treat explicit cancellation separately. Append stderr and unexpected stdout to the log. The Unix script already appends command output to that file.

`ALPACAWORK_DESKTOP_PACKAGE` is the npm package spec. It defaults to `alpacawork`. For tests, use the absolute path to a fake package tarball and an isolated HOME and XDG configuration. Real setup registers the service.

## Find the server after installation

Use the same discovery at launch and after installation. The installer never returns a URL.

1. Read `workspace` from `${XDG_CONFIG_HOME:-$HOME/.config}/alpacawork/installation.json`. A missing installation record means `notInstalled`. The workspace must be an absolute POSIX path.
2. Read `url` and the UUID `generation` from `<workspace>/.alpacawork/connection.json`. Accept an HTTP origin at `127.0.0.1` only.
3. GET `/api/identity` at that origin with a short timeout, without a proxy or redirects. The server is `serving` only if it responds with HTTP 200 and JSON containing the exact recorded `generation` and a `root` equal to `workspace`. Read the records again before accepting the response so a port change during the probe cannot open a stale URL. If an installation record exists but verification fails, report `stopped` and retry discovery while waiting.
