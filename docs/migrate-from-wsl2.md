# Move alpacawork from WSL2 to Windows

Move an existing WSL2 alpacawork installation (0.1.15) to native Windows (requires alpacawork 0.2.0 or later on npm). Your WSL2 server stops during the move after running work finishes. Tasks, history, and files move to Windows; past AI conversations do not resume and start fresh on Windows.

## Before you start

- Install Node.js 24.16 or later on Windows (not only in WSL2) and have at least one supported AI CLI ready on Windows (PowerShell or Windows Terminal).
- Ensure a local, non-synced NTFS drive (such as `C:`) has free space for at least twice your data folder size (check `du -sh ~/alpacawork` in WSL2, or your custom folder) for a backup copy and a working copy, plus any repositories moving out of WSL2.

## How to run it

Copy the block below unchanged into your current alpacawork chat, or directly into an AI CLI opened on Windows outside alpacawork. If you start in your current alpacawork chat, the AI saves what must survive and gives you a handoff summary (or file path); open an AI CLI on Windows outside alpacawork and paste this same block together with that summary.

```text
Move this user's alpacawork installation from WSL2 (0.1.15) to native Windows (0.2.0 or later). Follow every rule and phase in order. Do not skip checks.

## Rules

1. Language: Talk to the user in their language. Put technical choices into plain words when asking for input.
2. Never delete early: Do not delete anything on WSL2 (installation, npm package, data folder, Tailscale rule, or distribution) until Windows is verified working and the user explicitly confirms each item at that moment. Never run `wsl --unregister` unless the user explicitly asks to delete the entire distribution and confirms it erases all other files inside it too.
3. Separate backup: Copy the stopped WSL2 data folder to a new, empty backup folder first, then to a new, empty Windows working folder. Never edit the backup; keep it until the user confirms Windows works and approves removing it.
4. No bulk find-and-replace: Never run bulk find-and-replace on SQLite databases or JSON records. Update only active configuration and project `cwd` values through the steps below.
5. Protect secrets: Never print secrets from `env`, `run-credential.key`, `push.json`, `config.yaml`, or AI/MCP configs (`~/.claude.json`, `.mcp.json`, Codex `config.toml`, etc.) into chat, handoff summaries, or the state note. Never copy OpenCode's `opencode.db` raw into an unprotected folder (it stores API keys and OAuth tokens); export conversation text only, or store a copy only in a user-approved private-DACL folder.
6. Gate every phase: Pass each phase's checks before advancing. If a check fails, stop, explain what failed and what is preserved, and ask the user (or roll back as in Phase 5).
7. Shell and permissions: Ask the user before running commands outside a harness sandbox. On Windows, run as the ordinary target user (not elevated) for copying and `alpacawork setup`. In PowerShell, use `alpacawork.cmd` if `alpacawork.ps1` is blocked by execution policy. Effective Windows config directory is `$env:XDG_CONFIG_HOME\alpacawork` if `XDG_CONFIG_HOME` is set, else `$env:USERPROFILE\.config\alpacawork` (`<win-config>` below).
8. WSL2 command hygiene: Run WSL2 commands via `wsl.exe -d <distro> -u <user> -- bash -lc '...'`. Detect actual Windows drive mount prefixes inside WSL2 from `/proc/mounts` (`drvfs`/`9p`) or `wslpath` instead of assuming `/mnt/`. Confirm `command -v node npm alpacawork` and `npm root -g` resolve to Linux paths (not on a Windows mount) before running WSL2 `alpacawork` or `npm`.

## Where to start or resume

Check your environment and whether a secret-free migration state note (`$env:USERPROFILE\.alpacawork-migration-state.txt`) already exists on Windows:
- If the state note exists: read it, confirm with the user, re-verify its paths and state on disk, and resume from the next incomplete phase (this handles restarts, sign-ins, or closed AI sessions).
- Inside an alpacawork Run or coordinator chat (`ALPACAWORK_RUN` or `ALPACAWORK_RUN_CLI` is set, or chatting inside WSL2 alpacawork), or inside a WSL2 terminal: run Phase 1 only, then hand off to a native Windows AI CLI outside alpacawork (a Run cannot stop alpacawork, and Windows `setup` must run under the target Windows user's native shell, `PATH`, SID, and logon session).
- Inside a native Windows AI CLI (outside alpacawork): if given a Phase 1 handoff summary/file, verify its key facts against WSL2 via `wsl.exe`; otherwise run Phase 1 from Windows via `wsl.exe`, then continue through Phases 2-6.

---

## Phase 1: Inventory WSL2 and save what must survive

1. Discover the WSL2 installation:
   - On Windows, list distros with UTF-16 decoding (e.g. `[Console]::OutputEncoding = [Text.Encoding]::Unicode; wsl.exe -l -q`). For candidate distros, check non-system Linux users (from `/etc/passwd` UID >= 1000 or `/home/*`) for `${XDG_CONFIG_HOME:-~/.config}/alpacawork/installation.json` (or running `alpacawork` processes if no installation record exists). If multiple installations exist, ask the user which to move.
2. Pin and verify the WSL2 server before reading through CLI:
   - Read `installation.json` (if present) and `<wsl-workspace>/.alpacawork/connection.json` (if running) to get the real `<wsl-workspace>` path and `<wsl-url>` (`http://127.0.0.1:<port>`).
   - If the WSL2 server is running, call `GET <wsl-url>/api/identity` (run `curl` inside WSL2 via `wsl.exe` if Windows loopback cannot reach it) and confirm `root` matches the real path of `<wsl-workspace>`. Pass `--server <wsl-url>` on every WSL2 CLI read command below so CLI selection never talks to another server.
3. Record these facts (read-only):
   - WSL distro, Linux user, `$HOME`, real paths of Linux `node`, `npm`, `alpacawork`, `npm root -g`, and installed version (`alpacawork --version`).
   - From `installation.json` (note `service` and `releases` may be `null`): `workspace` (real path), `releases`, `workspaceIdentity` (UUID), `service.name`, `service.port`, `service.publicHost`, `service.mcp`, plus effective `XDG_CONFIG_HOME` and `XDG_STATE_HOME`.
   - How WSL2 alpacawork actually starts and runs: whether systemd user session is available (`systemctl --user show-environment`), whether `<service-name>` is enabled (`systemctl --user is-enabled <service-name>` — record exact state for rollback), or if manual/non-systemd (`service: null`), the exact running command line and PID.
   - Data folder size (`du -sh <wsl-workspace>`), and whether `env` (variable names only, never values), `client.json`, or `telemetry.json` exist in WSL2's config dir.
   - All projects and `cwd` values: read `projects` in `<wsl-workspace>/config.yaml` and (if server is running) paginate `alpacawork --server <wsl-url> task list --kind project --state all --all` (following `cursor`) to capture active, completed, and archived projects. Classify each `cwd` using real WSL mounts (`wslpath -w` / `/proc/mounts`) as already on Windows, Linux-only (check `git status` and `git worktree list`), empty `""`, or omitted (inherited).
   - `<wsl-workspace>/config.yaml`: inspect `agents.*` (`command`, `options.start`, `options.resume`, `params`, and `env` variable names), `aiStack`, `coordinatorAiStack`, `limits`, and any `voice`/`jev` blocks.
   - Active work and pending maintenance (if running): `alpacawork --server <wsl-url> run list` and `GET <wsl-url>/api/runtime/preflight` (`unfinishedRuns`, `contractUsers`, `runtimeUsers`, `unpublishedStops`). Also check `<releases>/switch.json` (if `<wsl-workspace>/.alpacawork/release-location.json` exists) and `<releases>/.updates/state.json` (if `<releases>` exists).
   - Skills: read `~/.agents/skills/.alpacawork/installed.json`, list all user-created skills in BOTH `~/.agents/skills/` and `~/.claude/skills/`, and check whether any managed skill has local edits.
   - AI CLIs, MCP configs, Tailscale Serve (`tailscale serve status --json` on Windows and in WSL2), `<wsl-workspace>/.alpacawork/push.json`, remote clients (`alpacawork server show`, `ALPACAWORK_SERVER`), and snippets/active policies referencing WSL paths.
4. Help the user save what must survive:
   - Conversations: ask if any active tasks or coordinator chat have context to carry forward; save summaries to a new markdown file inside the workspace (do not edit other tasks' records from inside a Run). If the user wants raw past AI transcripts for reading, note their WSL2 CLI session paths (remember Rule 5 for OpenCode).
   - Browser drafts: drafts live in browser `sessionStorage`; ask the user to save any unsent drafts in their original browser tab before closing it.
   - Uncommitted work: for Linux-only repos with uncommitted/untracked changes or worktrees, ask how to handle them (commit/push or copy working tree).
   - Custom and locally edited skills: list every user-created skill (`~/.agents/skills/` and `~/.claude/skills/`) and every locally edited managed skill so Phase 2 saves them before Windows `setup`/`skills update` or WSL2 `uninstall` can overwrite or delete them.
5. Phase 1 check and handoff:
   - If `<releases>/switch.json` has a non-terminal `phase` (not `committed`, `aborted`, or `recovered`) or `<releases>/.updates/state.json` has `operation.phase` in `fetching`/`staged`, stop and finish or cancel the update/recovery in WSL2 first.
   - Verify all facts above are recorded and the user confirms drafts, summaries, and uncommitted work are handled.
   - If inside alpacawork or WSL2: write a secret-free handoff summary to a file if reachable (e.g. a user-chosen Windows path or `~/alpacawork-migration-handoff.txt`) and print a concise summary in chat. Tell the user to open an AI CLI directly on native Windows (outside alpacawork) and paste this instruction block with the handoff summary/file path. Stop here so this Run finishes cleanly.
   - If already on native Windows: continue to Phase 2.

---

## Phase 2: Prepare native Windows

1. Check Windows Node.js and alpacawork 0.2.0:
   - Verify native Windows Node.js >= 24.16.0 (`node -v`, `(Get-Command node).Source` is a Windows path).
   - Check `<win-config>\installation.json`. If a Windows installation already exists, stop and ask the user (`setup --workspace` refuses to switch an existing installation to another workspace).
   - Install `npm install -g alpacawork@0.2.0` (or latest `0.2.x` if published) and verify `alpacawork --version` prints `0.2.0` or later.
2. Check Windows AI CLIs and auth:
   - Verify each needed AI CLI is installed on Windows (`Get-Command claude, codex, gh, grok, agy, pi, opencode` or explicit `C:\...` path; Copilot is bundled and uses `gh auth login`).
   - Have the user complete interactive sign-ins on Windows (AI CLIs and Git/SSH) and ensure the shell where `setup` will run has the desired `PATH`.
3. Choose destinations, verify separation, and lock down folders:
   - Confirm with the user:
     - `<working-folder>` (default `$env:USERPROFILE\alpacawork`) and `<backup-folder>` (e.g. `$env:USERPROFILE\alpacawork-wsl2-backup-<YYYYMMDD>`): BOTH must be new or empty, on local non-synced NTFS (no UNC, network drive, OneDrive/cloud sync, symlink, or junction). Verify by real paths that none of `<wsl-workspace>`, `<backup-folder>`, and `<working-folder>` contains another.
     - Target Windows folder for each active project `cwd` (must exist and not be inside `<working-folder>`).
   - Verify free NTFS space comfortably exceeds 2x `<wsl-workspace>` size plus any repos moving out of WSL2.
   - Create `<working-folder>` and `<backup-folder>` as real directories owned by the current Windows user, get the user's SID via `whoami /user`, and apply private DACLs:
     icacls "<folder>" /inheritance:r /grant:r "*<SID>:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
   - Verify with `Get-Acl -LiteralPath "<folder>"` and `icacls "<folder>"` that owner is `<SID>` and NO principal other than `<SID>` and `S-1-5-18` (`SYSTEM`) has any ACE (remove any unexpected explicit SIDs with `icacls ... /remove` if present).
4. Back up skills before Windows `setup` or WSL2 `uninstall`:
   - If Phase 1 found any user-created skills (`~/.agents/skills/` or `~/.claude/skills/`) or locally edited managed skills, copy them now to a separate safe folder on Windows (e.g. `$env:USERPROFILE\alpacawork-wsl2-skills-backup-<YYYYMMDD>`, private DACL) so neither Windows `setup --yes` / `skills update` nor WSL2 `uninstall` can lose them.
5. Write the secret-free state note (`$env:USERPROFILE\.alpacawork-migration-state.txt`, outside both data folders) recording distro, Linux user, `<wsl-workspace>`, WSL service mode and originally-enabled state, `workspaceIdentity`, `<working-folder>`, `<backup-folder>`, skills backup path, and `completed_phase=2`.
6. Phase 2 check: Windows Node >= 24.16.0, Windows `alpacawork` >= 0.2.0, required AI CLIs ready, both folders empty on non-synced NTFS with verified owner-only+`SYSTEM` DACLs and non-nested real paths, skills backed up, and state note written. If any check fails, stop.

---

## Phase 3: Stop WSL2 cleanly, copy, verify, and prepare working copy

1. Drain and stop WSL2 alpacawork:
   - Ask the user not to send new requests or start updates in WSL2 until cutover finishes.
   - If the WSL2 server is running, re-verify `GET <wsl-url>/api/runtime/preflight` (`unfinishedRuns`, `contractUsers`, `runtimeUsers` all empty; `unpublishedStops` is `0`), `<releases>/.updates/state.json` (no `fetching`/`staged` operation), and `<releases>/switch.json` (terminal phase if present). If any work or update is active, wait or ask the user to stop/cancel it first.
   - Stop according to Phase 1's recorded mode:
     - Systemd-managed service: run `alpacawork stop` then `systemctl --user disable --now <service-name>` (disabling prevents WSL from restarting it when reading files, while leaving the unit file for rollback). If `wsl.exe` cannot reach the systemd user bus, set `XDG_RUNTIME_DIR=/run/user/$(id -u)` (or ask the user to run those two commands in their WSL terminal).
     - Manual / non-systemd (`service: null` or no systemd): terminate the recorded server process cleanly (`kill -TERM <pid>`) and wait for exit.
   - Confirm stopped: service is `inactive` (if systemd) and no process holds `<wsl-workspace>/.alpacawork/alpacawork.sqlite` or `host.sqlite` open (`pgrep -af alpacawork`, plus `fuser`/`lsof` if available).
   - Check for `-wal`, `-shm`, or `-journal` files next to `alpacawork.sqlite` and `host.sqlite`. Keep every existing companion file together with its DB as one point-in-time set.
2. Pre-copy check in `<wsl-workspace>` (inside WSL2):
   - Scan for: case-only path collisions; Windows reserved base names with or without extensions (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`, superscripts `¹²³`, `CONIN$`, `CONOUT$`); forbidden characters `< > : " / \ | ? *` or control chars `\x00-\x1f`; trailing spaces or dots; symlinks.
   - If any are found, stop, list the exact paths, and ask the user whether to rename them in WSL2, move them out of the workspace before copying, or abort migration.
3. Copy to `<backup-folder>` first, then to `<working-folder>` (without POSIX ACLs):
   - Note: `\\wsl$` reads as the distro's default user; if `<user>` is not the default user and `\\wsl$` cannot read private files, copy from inside WSL2 as `<user>` to the Windows backup path (resolved via `wslpath -u "<backup-folder>"`, e.g. `tar -C "<wsl-workspace>" -cf - . | tar -C "<win-backup-in-wsl>" --no-same-owner --no-same-permissions -xf -`). Otherwise run `robocopy`:
     robocopy "\\wsl$\<distro><wsl-workspace>" "<backup-folder>" /E /COPY:DAT /DCOPY:DAT /XJ /R:2 /W:2
   - Copy `<backup-folder>` to `<working-folder>`:
     robocopy "<backup-folder>" "<working-folder>" /E /COPY:DAT /DCOPY:DAT /XJ /R:2 /W:2
   - Check `robocopy` exit code strictly: only `0` or `1` is a clean copy (`>= 2` means extra files, mismatches, or errors — stop and inspect).
   - If the user requested raw past AI transcripts in Phase 1, export/copy them now per Rule 5.
4. Verify full copy integrity and DB state:
   - Compare the complete set of relative file paths AND SHA-256 hashes of every file (including hidden files and any SQLite `-wal`/`-shm`/`-journal` files) across `<wsl-workspace>`, `<backup-folder>`, and `<working-folder>`. Every path and hash must match.
   - Copy `.alpacawork\alpacawork.sqlite` (with any companion `-wal`/`-shm`/`-journal`) and `host.sqlite` (if present, with companions) to a temporary throwaway directory, and run Node 24's built-in `node:sqlite` (`DatabaseSync`) on the throwaway copy ONLY (never open `<backup-folder>` or `<working-folder>` directly):
     - `PRAGMA integrity_check` returns `ok` (both DBs if `host.sqlite` exists)
     - `PRAGMA foreign_key_check` returns 0 rows
     - `SELECT id FROM workspace_identity WHERE singleton = 1` matches Phase 1's `workspaceIdentity`
     - `SELECT id, target_path, state FROM file_operations WHERE state <> 'published'` returns 0 rows (if any `prepared` or `needs_review` row exists, stop — resolve it in WSL2 before migrating).
     Delete the throwaway directory afterward.
   - Verify owner and exact ACEs (`<SID>` and `S-1-5-18` only) on `<working-folder>`, `<backup-folder>`, `<working-folder>\.alpacawork\alpacawork.sqlite`, and `<working-folder>\.alpacawork\run-credential.key` (if present).
5. Prepare `<working-folder>` ONLY (never modify `<backup-folder>` or WSL2):
   - Remove `<working-folder>\.alpacawork\release-location.json` and `connection.json` if present (leaving them blocks or confuses initial Windows `setup`).
   - Remove stale workspace-level lock files (`writer.lock`, `lock`, `alpacawork.sqlite.lock`) directly under `<working-folder>\.alpacawork\` if present; do NOT remove per-Run `manager.lock` files under `.alpacawork\runs\`.
   - Inspect `<working-folder>\config.yaml`: for any `agents.<name>.command` with a Linux path (`/...`), either remove `command` (so alpacawork resolves the CLI from Windows `PATH`) or replace it with the verified absolute Windows executable path (`C:\...`); review `options.start`, `options.resume`, `params`, `voice`, and `jev` for Linux paths. Save in UTF-8 without BOM.
   - If WSL2 had `env` and those variables are needed on Windows, recreate `<win-config>\env` (user writes any secrets directly into the file), apply private DACL (`icacls "<win-config>\env" /inheritance:r /grant:r "*<SID>:F" "*S-1-5-18:F"`), and verify owner + exact ACEs (alpacawork refuses a non-private `env` file; if edited after `setup`, run `alpacawork restart`).
6. Phase 3 check: `release-location.json` and `connection.json` are absent from `<working-folder>\.alpacawork\` (and still present in `<backup-folder>` if they existed in WSL2), `<working-folder>\config.yaml` has no stale Linux `agents.<name>.command` paths, and `completed_phase=3` is saved in the state note.

---

## Phase 4: Set up alpacawork 0.2.0 on Windows and configure

1. Run Windows `setup` against `<working-folder>`:
   - Check flags from Phase 1: if keeping the prior port (e.g. for an existing Windows Tailscale Serve rule), verify it is free on Windows and pass `--port <port>`. Pass `--public-host <host>` if used. If passing `--mcp on`, first verify via `tailscale serve status --json` that `AllowFunnel` is absent or `false` for that port; only pass `--confirm-private-tailnet` after confirming private-only access with the user.
   - Run:
     alpacawork setup --workspace "<working-folder>" --no-open --yes
     (plus any `--port`, `--public-host`, `--mcp` flags).
   - Pin and verify the Windows server immediately:
     - Confirm `setup` reports `<working-folder>` was accepted as an existing workspace and prints `<win-url>` (`http://127.0.0.1:<port>`).
     - Check `alpacawork server show` and `$env:ALPACAWORK_SERVER`. If `client.json` points elsewhere, run `alpacawork server unset`; if `ALPACAWORK_SERVER` is set in the shell or user environment to an old URL, clear it. Pass `--server <win-url>` on all Windows CLI commands below.
     - Confirm `alpacawork status` reports running, `alpacawork --server <win-url> workspace url` returns JSON with `"status":"serving"`, `<win-config>\installation.json` has `workspace` = `<working-folder>` and `workspaceIdentity` = Phase 1's UUID, and `GET <win-url>/api/identity` returns `root` = `<working-folder>`.
     - On failure: check the printed setup log and `<win-config>\services\` logs; do not touch `<backup-folder>` or WSL2.
2. Restore skills on Windows:
   - Run `alpacawork skills update` if the user had `alpacawork-betterquality` (this installs `alpacawork` and `alpacawork-betterquality`; opt-in skills like `alpacawork-modelpickoptimizer` are not added by `skills update` until enabled in Settings on Windows).
   - Copy user-created skills from the Phase 2 skills backup to `$env:USERPROFILE\.agents\skills\` (and link/copy into `$env:USERPROFILE\.claude\skills\` for Claude Code). If Phase 1 found locally edited managed skills, keep their backup copy in a non-managed folder or help the user reconcile edits into project policy/custom skills without losing them. For Antigravity (`agy`), add the absolute path of `$env:USERPROFILE\.agents\skills` to the `entries` array in `$env:USERPROFILE\.gemini\config\skills.json`.
3. Verify AI agents and MCP on Windows:
   - Run `alpacawork --server <win-url> config inspect`:
     - For `claude`, `codex`, `copilot`: require `status` = `ready` (`copilot` is bundled and returns `command: null`, which is expected).
     - For `grok`, `agy`, `pi`, `opencode`: alpacawork has no sign-in check, so a working install returns `status` = `unknown` with `issue: null`; accept `issue: null` and verify sign-in/provider config with the user if needed.
   - To check an explicit Windows executable path (`C:\...`), run `alpacawork --server <win-url> config inspect --adapter <adapter> --command "<C:\...\exe>"` (checks availability and version only). To save agent changes while the server is running, inspect `alpacawork config set -h`, read current values with `alpacawork --server <win-url> config get`, and save with `alpacawork --server <win-url> config set --config ... --agents ... --expected-config-hash ...` (never hand-edit `config.yaml` while serving).
   - Review Windows MCP configs (`$env:USERPROFILE\.claude.json`, `.mcp.json`, Codex `config.toml`, etc.) for WSL paths or missing auth.
4. Update active project `cwd` values:
   - For each active project from Phase 1 that had a path `cwd`: verify the Windows folder exists (and is not inside `<working-folder>`), read `task.hash` via `alpacawork --server <win-url> task get --task <project-ID>`, and run:
     alpacawork --server <win-url> task update --task <project-ID> --cwd "<C:\path\to\repo>" --expected-task-hash <hash>
     (Archived projects reject `task update`; note any archived project's old `cwd` for the user in case they restore it later. Preserve projects that intentionally used `""` or inherited `cwd`.)
   - Check: `task get` does not return `cwd`; verify saved `cwd` values in `<working-folder>\config.yaml`'s `projects` section (or the project settings UI), accepting intentional `""` or omitted entries.
5. Remote access, notifications, telemetry, and targeted path review:
   - Tailscale Serve: if used, inspect `tailscale serve status --json` on Windows first (note existing public ports, paths, and proxy targets). Ask the user for explicit approval before adding or changing any Serve rule; match their chosen public port/path rather than overwriting port 443 blindly (remember `--public-host` is separate from local `--port`). Update other devices' `alpacawork server set` or MCP client URLs if changed.
   - Push notifications: if the browser/phone URL changed, tell the user to re-enable notifications in Settings -> Notifications.
   - Telemetry: confirm preference (`alpacawork telemetry status` / `off` or UI).
   - Targeted review: inspect snippets (`alpacawork --server <win-url> snippet list` / `get`) and active policies/notes for WSL paths; update only active items the user wants updated.
6. Phase 4 check: `GET <win-url>/api/identity` matches `<working-folder>`, required agents pass `config inspect` per step 3, active project `cwd`s in `config.yaml` match Windows paths (or intentional `""`/inherited), and `completed_phase=4` is saved in the state note (with `<win-url>`).

---

## Phase 5: Verify native Windows before deleting anything on WSL2

Keep WSL2 alpacawork stopped throughout these checks.

1. Data and UI check: confirm `GET <win-url>/api/identity` `root` = `<working-folder>`, `installation.json` `workspaceIdentity` = Phase 1's UUID, and spot-check tasks, history, attachments, snippets, and UI in the user's browser.
2. Live AI check (new conversation):
   - If the user uses task Runs (an active task with a placement exists, or they allow a small temporary test task): send a read-only `alpacawork --server <win-url> task request --new-conversation` and verify logs, result delivery, and Run stop.
   - If the user uses coordinator-only (no task placements): have the user reset the coordinator conversation in the UI, send a short read-only question in the new conversation, and verify the reply.
3. Service and connectivity check:
   - Run `alpacawork restart`; verify `alpacawork status` reports running and `alpacawork --server <win-url> workspace url` returns `"status":"serving"`.
   - Save `completed_phase=5` in the state note so the user can test sign-out/sign-in (or reboot) auto-start and resume Phase 6 in a new AI session. If they choose to defer the reboot test, keep WSL2 and `<backup-folder>` until they test it.
   - Verify Tailscale / phone / remote MCP / notifications if used.
4. Rollback (if verification fails and cannot be fixed cleanly):
   - Stop Windows alpacawork AND disable its Windows auto-start so it cannot restart on next logon: run `alpacawork stop` and either `alpacawork uninstall` on Windows (removes Task Scheduler task, releases, and Windows config while keeping `<working-folder>` intact) or `schtasks /Change /TN "<service-name>-<SID>" /DISABLE` if troubleshooting later.
   - Never copy the migrated Windows SQLite DB back into WSL2 (0.1.15 rejects newer migration history).
   - Restore WSL2 to its exact Phase 1 mode:
     - Systemd originally enabled: `systemctl --user enable --now <service-name>`
     - Systemd originally disabled: `systemctl --user start <service-name>` (do not enable)
     - Manual / non-systemd: start it with the exact Phase 1 command.
   - Restore Tailscale Serve and client URLs to WSL2 if changed. Keep `<working-folder>` separately if any writes happened on Windows so the user can reconcile diffs. Report and stop.

---

## Phase 6: Remove WSL2 installation and clean up (only after explicit confirmation)

1. Present the exact removal list and wait for explicit approval on each item:
   - Summarize Phase 5 results and ask the user to confirm each scope before running any deletion:
     a. WSL2 alpacawork installation: show the exact WSL2 service, releases, effective `XDG_CONFIG_HOME`/`XDG_STATE_HOME` alpacawork dirs, and managed skills (noting local edits were backed up in Phase 2) removed by `alpacawork uninstall`, followed by `npm uninstall -g alpacawork` in WSL2.
     b. WSL2 old data folder at exact Linux path `<wsl-workspace>` (confirm via `/proc/mounts` it is not on a Windows mount, contains no sub-mounts or unrelated user files, and is not `$HOME`).
     c. Any old WSL2 Tailscale Serve rule (only if one existed in WSL2 and Windows Serve is verified).
     d. Optional: Windows `<backup-folder>`, skills backup folder, and `$env:USERPROFILE\.alpacawork-migration-state.txt` (recommend keeping backups for a few days unless the user wants them removed now).
     e. ONLY if the user explicitly asks to delete the entire WSL2 distribution: `wsl --unregister <distro>` (confirm it permanently deletes everything else in `<distro>`).
2. Execute only approved items, in order:
   - WSL2 installation (a):
     - If systemd/managed: ask the user to run `alpacawork uninstall` interactively in WSL2 so they review its exact remove/keep list before pressing Enter (only run `alpacawork uninstall --yes` if they explicitly ask you to run it after seeing all exact paths). If `alpacawork uninstall` refuses (e.g. no systemd or unrecorded service), STOP and do NOT run `npm uninstall -g alpacawork` until resolved or the user explicitly approves manual removal.
     - Only after `alpacawork uninstall` succeeds (or manual cleanup is completed for non-systemd), run `npm uninstall -g alpacawork` in WSL2 using the Linux `npm` from Phase 1 and verify no Linux `alpacawork` remains.
   - WSL2 data folder (b): only if approved, re-verify `<wsl-workspace>` is not a Windows mount, has no sub-mounts or unrelated files, and is not `$HOME`, then run `rm -rf -- "<wsl-workspace>"` and verify it is gone.
   - WSL2 Tailscale rule (c): remove only if approved.
   - Windows cleanup (d)/(e): remove approved backup/state files; run `wsl --unregister <distro>` only if explicitly requested and confirmed, then verify with `wsl -l -q`.
3. Final check: confirm Windows `alpacawork status` reports running and `alpacawork --server <win-url> workspace url` returns `"status":"serving"`. Give the user a short final summary: Windows URL, `<working-folder>`, backup status, what was removed on WSL2, and any remaining reminders (bookmarks/app shortcut, coordinator chat reset).
```
