# Move alpacawork from WSL2 to Windows

Move an existing WSL2 alpacawork installation (0.1.15) to native Windows (requires alpacawork 0.2.0 or later on npm). Your WSL2 server stops during the move after running work finishes. Tasks, history, and files move to Windows; past AI conversations start fresh on Windows. Nothing on WSL2 is removed until Windows is verified working and you approve each item.

## Before you start

- Install Node.js 24.16 or later on Windows (not only in WSL2) and have at least one supported AI CLI ready on Windows (PowerShell or Windows Terminal).
- Ensure a local, non-synced NTFS drive (such as `C:`) has free space for at least twice your data folder size (check `du -sh ~/alpacawork` in WSL2, or your custom folder) for a backup copy and a working copy, plus any repositories moving out of WSL2.

## How to run it

Copy the block below unchanged into your current alpacawork chat, or directly into an AI CLI opened on Windows outside alpacawork. If you start in your current alpacawork chat, the AI saves what must survive and gives you a handoff summary (or file path); open an AI CLI on Windows outside alpacawork and paste this same block together with that summary.

```text
Move this user's alpacawork installation from WSL2 (0.1.15) to native Windows (0.2.0 or later). Follow every rule and phase in order. Do not skip checks.

## Rules

1. Language: Talk to the user in their language. Put technical choices into plain words when asking for input.
2. Never delete early: Do not delete anything on WSL2 (installation, npm package, data folder, moved repos, Tailscale rule, or distribution) until Windows is verified working and the user explicitly approves each item. Never run `wsl --unregister` unless the user explicitly asks to delete the entire distribution and confirms it erases all other files inside it too.
3. Separate backup and untouched source: Never modify, rename, or move files inside the WSL2 data folder `<wsl-workspace>`. Copy it to a new, empty backup folder first, then to a new, empty Windows working folder. Never edit the backup.
4. No bulk find-and-replace: Never run bulk find-and-replace on SQLite databases or JSON records. Update only active configuration and project `cwd` values through the steps below.
5. Protect secrets: Never print secrets from `env`, `run-credential.key`, `push.json`, `config.yaml`, or AI/MCP configs (`~/.claude.json`, `.mcp.json`, Codex `config.toml`, etc.) into chat, handoff summaries, or the state note. Never copy OpenCode's `opencode.db` raw into an unprotected folder (it stores API keys and OAuth tokens); export text only, or store a copy only in a user-approved private-DACL folder.
6. Gate every phase: Pass every check of a phase before recording it done or advancing. If a check fails, stop, explain what failed and what is preserved, and ask the user (or roll back as in Phase 5).
7. Shell and permissions: Ask the user before running commands outside a harness sandbox. On Windows, run as the ordinary target user (not elevated) for copying and `alpacawork setup`. In PowerShell, use `alpacawork.cmd` if `alpacawork.ps1` is blocked by execution policy. Effective Windows config dir is `$env:XDG_CONFIG_HOME\alpacawork` if `XDG_CONFIG_HOME` is set, else `$env:USERPROFILE\.config\alpacawork` (`<win-config>` below).
8. WSL2 command hygiene: Run WSL2 commands via `wsl.exe -d <distro> -u <user> -- bash -lc '...'`. Detect actual Windows drive mounts from `/proc/mounts` (`drvfs`/`9p`) or `wslpath` rather than assuming `/mnt/`. Confirm `command -v node npm alpacawork` and `npm root -g` resolve to Linux paths (not on a Windows mount) before running WSL2 `alpacawork` or `npm`.

## Where to start or resume

Check your environment and whether `$env:USERPROFILE\.alpacawork-migration-state.txt` already exists on Windows:
- If the state note exists and `completed_phase` is not `6`: read it, confirm with the user, re-verify its paths/status on disk, and resume from the first incomplete step (if `phase5_restart_pending=true`, resume Phase 5's post-logon checks; never treat a phase as done unless its completion mark is set).
- Inside an alpacawork Run/coordinator chat (`ALPACAWORK_RUN` or `ALPACAWORK_RUN_CLI` is set, or chatting inside WSL2 alpacawork) or a WSL2 terminal: run Phase 1 only, then hand off to a native Windows AI CLI outside alpacawork (a Run cannot stop alpacawork, and Windows `setup` needs the target user's native Windows shell, `PATH`, SID, and logon session).
- Inside a native Windows AI CLI (outside alpacawork): if given a Phase 1 handoff summary/file, verify its key facts against WSL2 via `wsl.exe`; otherwise run Phase 1 from Windows via `wsl.exe`, then continue through Phases 2-6.

---

## Phase 1: Inventory WSL2 and save what must survive

1. Locate the WSL2 installation and `<wsl-workspace>` first:
   - On Windows, decode UTF-16 output from `wsl.exe -l -q` (e.g. `[Console]::OutputEncoding = [Text.Encoding]::Unicode; wsl.exe -l -q`). Check non-system Linux users (`/etc/passwd` UID >= 1000 or `/home/*`) for `${XDG_CONFIG_HOME:-~/.config}/alpacawork/installation.json` or running `alpacawork` processes. If multiple exist, ask the user which to move.
   - Determine real `<wsl-workspace>`: from `installation.json` if present; else from the running server's command line/cwd (`ps -ef` / `/proc/<pid>/cmdline`); else ask the user if stopped with no record.
2. Pin and verify the WSL2 server if running:
   - Record whether WSL2 alpacawork is currently running or already stopped.
   - If running: read `<wsl-workspace>/.alpacawork/connection.json` (or `installation.json` `service.port`) for `<wsl-url>`, call `GET <wsl-url>/api/identity` (run `curl` inside WSL2 if Windows loopback cannot reach it), and confirm `root` = real `<wsl-workspace>`. Pass `--server <wsl-url>` on all WSL2 HTTP CLI commands (`task`, `run`, `snippet`, `workspace url`).
3. Record these facts (read-only):
   - WSL distro, Linux user, `$HOME`, real Linux paths of `node`, `npm`, `alpacawork`, `npm root -g`, and `alpacawork --version`.
   - From `installation.json` (`service` and `releases` may be `null`; if the file is absent, UUID will be read from `alpacawork.sqlite` in Phase 3): `workspace`, `releases`, `workspaceIdentity`, `service.name`/`port`/`publicHost`/`mcp`, effective `XDG_CONFIG_HOME` and `XDG_STATE_HOME`.
   - Exact WSL2 start mode for stop and rollback: systemd user session available (`systemctl --user show-environment`) and unit enabled state (`systemctl --user is-enabled <service-name>`), OR manual (`service: null` / non-systemd: record exact command line and PID), OR already stopped.
   - Size (`du -sh <wsl-workspace>`), and whether WSL2 config dir has `env` (names only), `client.json`, or `telemetry.json`.
   - Projects and `cwd`: read `projects` in `<wsl-workspace>/config.yaml` and (if running) paginate `alpacawork --server <wsl-url> task list --kind project --state all --all` (following `--cursor`). Classify each `cwd` via real WSL mounts (`wslpath -w` / `/proc/mounts`) as already on Windows, Linux-only (record branch, `HEAD`, `git status`, untracked files, `git worktree list`), `""`, or omitted (inherited).
   - `<wsl-workspace>/config.yaml`: `agents.*` (`command`, `options.start`, `options.resume`, `params`, `env` variable names), `aiStack`, `coordinatorAiStack`, `limits`, `voice`/`jev`.
   - Active Runs and updates (check even if server is stopped): if running, `alpacawork --server <wsl-url> run list` and `GET <wsl-url>/api/runtime/preflight`; always check `pgrep -af alpacawork`, `<releases>/.updates/state.json`, and `<releases>/switch.json` (also check `<wsl-workspace>/.alpacawork/release-location.json` if `releases` is unknown).
   - Skills (`~/.agents/skills` and `~/.claude/skills`), AI CLIs, MCP configs, Tailscale Serve (`tailscale serve status --json` on Windows and WSL2), `push.json`, clients (`alpacawork server show`, `ALPACAWORK_SERVER`), and snippets/active policies referencing WSL paths.
4. Help the user save what must survive:
   - Conversations: save summaries of active tasks or coordinator chat to a new markdown file inside `<wsl-workspace>` (do not edit other tasks from inside a Run). If the user wants raw past AI transcripts kept for reading, note their WSL2 paths (obey Rule 5 for OpenCode).
   - Browser drafts: stored in `sessionStorage`; ask the user to save unsent drafts in their original browser tab before closing it.
   - Linux-only repositories: agree with the user how each Linux-only repo will move to Windows (clone + transfer uncommitted/untracked files and needed worktrees, or full copy).
5. Phase 1 check and handoff:
   - If `switch.json` has a non-terminal `phase` (not `committed`, `aborted`, or `recovered`) or `.updates/state.json` has `operation.phase` in `fetching`/`staged`, stop and finish or cancel it in WSL2 first.
   - Confirm all facts above are recorded and the user confirms drafts, summaries, and repo transfer plans are ready.
   - If inside alpacawork or WSL2: write a secret-free handoff summary to a file if reachable (e.g. a Windows path or `~/alpacawork-migration-handoff.txt`) and print a concise summary in chat. Ask the user to open an AI CLI on native Windows (outside alpacawork) and paste this block with the summary/file path. Stop so this Run finishes cleanly.
   - If already on native Windows: continue to Phase 2.

---

## Phase 2: Prepare native Windows, move Linux repos, and back up skills

1. Windows Node.js, alpacawork 0.2.0, and AI CLIs:
   - Confirm native Windows Node.js >= 24.16.0 (`node -v`, Windows path) and no conflicting `<win-config>\installation.json` (if one exists, stop and ask).
   - Install `npm install -g alpacawork@0.2.0` (or latest `0.2.x` if published) and verify `alpacawork --version` >= 0.2.0.
   - Verify needed Windows AI CLIs (`Get-Command claude, codex, gh, grok, agy, pi, opencode` or explicit `C:\...`; Copilot is bundled and uses `gh auth login`), have the user sign in on Windows (AI CLIs and Git/SSH), and confirm the shell `PATH` for `setup`.
2. Choose folders, verify separation, and set private DACLs:
   - Confirm with the user `<working-folder>` (default `$env:USERPROFILE\alpacawork`) and `<backup-folder>` (e.g. `$env:USERPROFILE\alpacawork-wsl2-backup-<YYYYMMDD>`): BOTH must be new or empty, on local non-synced NTFS (no UNC, network drive, OneDrive/cloud sync, symlink, or junction), with non-nested real paths across `<wsl-workspace>`, `<backup-folder>`, and `<working-folder>`, and free space > 2x `<wsl-workspace>` plus moved repos.
   - Create both as real directories owned by the current user, read `<SID>` via `whoami /user`, run:
     icacls "<folder>" /inheritance:r /grant:r "*<SID>:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
     Verify via `Get-Acl -LiteralPath "<folder>"` and `icacls "<folder>"` that owner is `<SID>` and ONLY `<SID>` and `S-1-5-18` (`SYSTEM`) have ACEs (remove any unexpected explicit SIDs with `icacls ... /remove`).
3. Move and verify Linux-only project repositories:
   - For each Linux-only repo from Phase 1, move code, uncommitted changes, untracked files, and needed worktrees to its agreed Windows folder (outside `<working-folder>`) using the agreed method, and verify branch, `HEAD`, working tree/untracked files, and worktrees match WSL2.
   - For projects already on a Windows drive, verify the Windows path points to the exact same files as the real WSL mount.
4. Back up skills whole (BOTH WSL2 and Windows) before `setup` or `uninstall`:
   - Copy WSL2 `~/.agents/skills` and `~/.claude/skills` whole (following links, if they exist) AND any existing Windows `$env:USERPROFILE\.agents\skills` and `$env:USERPROFILE\.claude\skills` into separate private-DACL backup folders on Windows (e.g. `$env:USERPROFILE\alpacawork-skills-backup-<YYYYMMDD>\wsl2\` and `\windows\`) so neither Windows `setup --yes` / `skills update` nor WSL2 `uninstall` can overwrite or lose local edits or custom skills.
5. Phase 2 check, then save state note:
   - Verify steps 1-4 all passed. ONLY AFTER all pass, write `$env:USERPROFILE\.alpacawork-migration-state.txt` (no secrets) with: distro, Linux user, `<wsl-workspace>`, WSL service name, original WSL start mode (systemd enabled/disabled, manual command, or already stopped), `workspaceIdentity` (or `pending_from_db`), `<working-folder>`, `<backup-folder>`, skills backup paths, moved repo map, and `completed_phase=2`.

---

## Phase 3: Stop WSL2 cleanly, copy, verify, and prepare working copy

1. Drain and stop WSL2 alpacawork:
   - Ask the user not to send new requests or start updates in WSL2 until cutover finishes.
   - If running: re-verify `GET <wsl-url>/api/runtime/preflight` (`unfinishedRuns`, `contractUsers`, `runtimeUsers` empty; `unpublishedStops` = `0`), `.updates/state.json` (no `fetching`/`staged`), and `switch.json` (terminal if present). Stop according to Phase 1:
     - Systemd: `alpacawork stop` then `systemctl --user disable --now <service-name>` (prevents WSL restarting it during copy; if `wsl.exe` cannot reach the user bus, set `XDG_RUNTIME_DIR=/run/user/$(id -u)` or have the user run it in their WSL terminal).
     - Manual: right before stopping, re-verify the PID still belongs to the exact `alpacawork` server process for `<wsl-workspace>`, then `kill -TERM <pid>` and wait for exit.
   - Even if already stopped: confirm no `alpacawork` or Run process is alive (`pgrep -af alpacawork`, plus `fuser`/`lsof` on SQLite DBs), and verify `.updates/state.json` / `switch.json` show no unfinished update/recovery. Preserve any `-wal`/`-shm`/`-journal` files with their DB.
2. Pre-copy scan in `<wsl-workspace>` (read-only; NEVER modify `<wsl-workspace>`):
   - Check for case-only collisions, Windows reserved base names with or without extensions (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`, superscripts `¹²³`, `CONIN$`, `CONOUT$`), forbidden characters `< > : " / \ | ? *` or `\x00-\x1f`, trailing spaces/dots, and symlinks.
   - If any are found, stop and list them. Do NOT rename or move files inside `<wsl-workspace>` (mutating the original breaks relative DB/attachment references on rollback); ask the user whether to abort migration or keep `<wsl-workspace>` intact while deciding how to handle those paths in the copied tree / external archive.
3. Copy to `<backup-folder>` first, then to `<working-folder>` (no POSIX ACLs):
   - If `\\wsl$` reads cleanly as `<user>`, run:
     robocopy "\\wsl$\<distro><wsl-workspace>" "<backup-folder>" /E /COPY:DAT /DCOPY:DAT /XJ /R:2 /W:2
   - If `\\wsl$` cannot read private files (non-default WSL user), copy from inside WSL2 as `<user>` to `wslpath -u "<backup-folder>"` with `pipefail`:
     wsl.exe -d <distro> -u <user> -- bash -lc 'set -euo pipefail; tar -C "<wsl-workspace>" -cf - . | tar -C "<win-backup-in-wsl>" --no-same-owner --no-same-permissions -xf -'
   - Copy `<backup-folder>` to `<working-folder>`:
     robocopy "<backup-folder>" "<working-folder>" /E /COPY:DAT /DCOPY:DAT /XJ /R:2 /W:2
   - Check `robocopy` exit code strictly: only `0` or `1` passes (`>= 2` stops). Export/copy any user-requested raw transcripts per Rule 5.
4. Verify full copy integrity and SQLite state:
   - Compare the complete relative-path + SHA-256 manifest of every file (including hidden files and SQLite `-wal`/`-shm`/`-journal`) across `<wsl-workspace>`, `<backup-folder>`, and `<working-folder>` (if `\\wsl$` cannot read `<wsl-workspace>`, compute its manifest inside WSL2 as `<user>`). Every path and hash must match.
   - Copy `.alpacawork\alpacawork.sqlite` (with companions) and `host.sqlite` (if present, with companions) to a temp throwaway dir, run Node 24's `node:sqlite` (`DatabaseSync`) on the throwaway copy ONLY (never open `<backup-folder>` or `<working-folder>` directly), then delete the temp dir:
     - `alpacawork.sqlite`: `PRAGMA integrity_check` = `ok`; `PRAGMA foreign_key_check` = 0 rows; `SELECT id FROM workspace_identity WHERE singleton = 1` matches Phase 1's `workspaceIdentity` (or records it now if `installation.json` was absent); `SELECT id, source_path, destination_path, state FROM file_operations WHERE state <> 'published'` = 0 rows; `SELECT id, state FROM runs WHERE state IS NULL OR state NOT IN ('succeeded','failed','cancelled','joined')` = 0 rows.
     - `host.sqlite` (if present): `PRAGMA integrity_check` = `ok`.
   - Verify owner `<SID>` and exact ACEs (`<SID>` + `S-1-5-18` only) on `<working-folder>`, `<backup-folder>`, `<working-folder>\.alpacawork\alpacawork.sqlite`, and `run-credential.key` (if present).
5. Prepare `<working-folder>` ONLY (never edit `<backup-folder>` or WSL2):
   - Remove `<working-folder>\.alpacawork\release-location.json`, `connection.json`, and stale workspace locks (`writer.lock`, `lock`, `alpacawork.sqlite.lock` — NOT per-Run `manager.lock` under `.alpacawork\runs\`) if present.
   - In `<working-folder>\config.yaml`: remove any Linux `agents.<name>.command` (`/...`) to resolve from Windows `PATH`, or set it to the verified absolute Windows executable path (`C:\...`); review `options.start`, `options.resume`, `params`, `voice`, `jev` for Linux paths. Save UTF-8 without BOM.
   - If WSL2 had `env` and those variables are needed on Windows, recreate `<win-config>\env` (user writes secrets directly), apply private DACL (`icacls "<win-config>\env" /inheritance:r /grant:r "*<SID>:F" "*S-1-5-18:F"`), and verify owner + exact ACEs (if edited after `setup`, run `alpacawork restart`).
6. Phase 3 check: verify steps 1-5 passed (and `release-location.json`/`connection.json` remain in `<backup-folder>` if they existed in WSL2), then update the state note with `workspaceIdentity` and `completed_phase=3`.

---

## Phase 4: Set up alpacawork 0.2.0 on Windows and configure

1. Run Windows `setup` against `<working-folder>`:
   - Check flags from Phase 1 (`--port <port>` if keeping prior port and it is free; `--public-host <host>` if used).
   - Funnel privacy check (use here for `--mcp on` AND again after any Tailscale Serve change): inspect `tailscale serve status --json` across top-level AND `Foreground` sessions, match every enabled `AllowFunnel` `host:port` key to its `Web` (`Handlers.*.Proxy`) and `TCP` (`TCPForward`) target ports, and confirm none forwards to local `<port>`. If `status --json` fails, cannot be parsed, or has an unrecognized target, treat exposure as unknown (NOT private) and do NOT pass `--confirm-private-tailnet` until the user verifies privacy on the host.
   - Run: `alpacawork setup --workspace "<working-folder>" --no-open --yes` (plus applicable flags).
   - Verify `setup` accepted `<working-folder>` as existing and printed `<win-url>` (`http://127.0.0.1:<port>`). Check `alpacawork server show` and `$env:ALPACAWORK_SERVER` (run `alpacawork server unset` if `client.json` points elsewhere; ask the user before clearing a stale `ALPACAWORK_SERVER`). Pass `--server <win-url>` ONLY on HTTP CLI commands (`task`, `run`, `config`, `snippet`, `workspace url`), NOT on local commands (`setup`, `status`, `start`, `stop`, `restart`, `skills update`, `telemetry`, `uninstall`, `server`).
   - Confirm `alpacawork status` reports running, `alpacawork --server <win-url> workspace url` returns `"status":"serving"`, `<win-config>\installation.json` has `workspace` = `<working-folder>` and `workspaceIdentity` = UUID, and `GET <win-url>/api/identity` `root` = `<working-folder>`. On failure, read the setup log and `<win-config>\services\` logs; do not touch `<backup-folder>` or WSL2.
2. Restore skills on Windows:
   - Run `alpacawork skills update` if the user had `alpacawork-betterquality` (installs `alpacawork` and `alpacawork-betterquality`; opt-in `alpacawork-modelpickoptimizer` is turned on in Settings on Windows).
   - Restore user-created skills (and help reconcile any backed-up managed-skill edits or pre-existing Windows skills) from the Phase 2 skills backup to `$env:USERPROFILE\.agents\skills\` (and `$env:USERPROFILE\.claude\skills\` for Claude Code). For Antigravity (`agy`), add an object `{"path": "<absolute-path-to-USERPROFILE-.agents-skills>"}` to the `entries` array in `$env:USERPROFILE\.gemini\config\skills.json`.
3. Verify AI agents and MCP:
   - Run `alpacawork --server <win-url> config inspect`: `claude`/`codex`/`copilot` require `status` = `ready` (`copilot` is bundled and returns `command: null`); `grok`/`agy`/`pi`/`opencode` have no sign-in check and return `status` = `unknown` with `issue: null` when working.
   - To check an explicit Windows executable path (`C:\...`), run `alpacawork --server <win-url> config inspect --adapter <adapter> --command "<C:\...\exe>"` (availability and version only). To save agent edits while serving, check `alpacawork config set -h`, read `alpacawork --server <win-url> config get`, and run `alpacawork --server <win-url> config set --config ... --agents ... --expected-config-hash ...`.
   - Review Windows MCP configs (`$env:USERPROFILE\.claude.json`, `.mcp.json`, Codex `config.toml`) for WSL paths or missing auth.
4. Update active project `cwd` values:
   - For each active project with a path `cwd`, confirm its moved/shared Windows repo from Phase 2 step 3 is in place (outside `<working-folder>`), read `task.hash` via `alpacawork --server <win-url> task get --task <project-ID>`, and run:
     alpacawork --server <win-url> task update --task <project-ID> --cwd "<C:\path\to\repo>" --expected-task-hash <hash>
     (Archived projects reject `task update`; note their old `cwd` for the user. Preserve intentional `""` and inherited entries.)
   - Verify saved `cwd` values in `<working-folder>\config.yaml` `projects` (or the UI; `task get` does not return `cwd`).
5. Remote access, notifications, telemetry, and targeted path review:
   - Tailscale Serve: inspect `tailscale serve status --json` first; ask explicit user approval before adding or changing any rule, matching the chosen public port/path rather than overwriting 443 (`--public-host` is separate from local `--port`), then re-run step 1's Funnel privacy check. Update remote clients/MCP URLs if changed.
   - Re-enable push notifications in Settings -> Notifications if the URL changed; check `alpacawork telemetry status` (no `--server`); review snippets (`alpacawork --server <win-url> snippet list`/`get`) and active policies/notes for WSL paths.
6. Phase 4 check: verify steps 1-5 all passed, then update the state note with `<win-url>` and `completed_phase=4`.

---

## Phase 5: Verify native Windows before deleting anything on WSL2

Keep WSL2 alpacawork stopped throughout.

1. Data and UI check: confirm `GET <win-url>/api/identity` `root` = `<working-folder>`, `installation.json` `workspaceIdentity` = UUID, and spot-check tasks, history, attachments, snippets, moved repos, and browser UI with the user.
2. Live AI check (new conversation):
   - Task Runs: never send a test request to an existing work task (it records a request and can invalidate an active review). Create or use a dedicated test task agreed with the user (with a placement):
     - Completion/log/result check: run `alpacawork --server <win-url> task request --task <test-task-ID> --instruction-file <abs-path-or-minus> --new-conversation` with a short read-only prompt and confirm logs and result arrive.
     - Stop check: separately start a short Run on that test task and verify `alpacawork --server <win-url> run stop --run <run-ID>` stops it cleanly.
   - Coordinator-only: have the user reset the coordinator conversation in the UI, send a short read-only question, and verify the reply.
3. Service, connectivity, and post-logon auto-start check:
   - Run `alpacawork restart`; verify `alpacawork status` reports running and `alpacawork --server <win-url> workspace url` returns `"status":"serving"`.
   - Verify Tailscale / phone / remote MCP / notifications if used (while WSL2 is stopped).
   - Save `phase5_restart_pending=true` and the passed check flags in the state note (do NOT write `completed_phase=5` yet). Ask the user to sign out and back in (or reboot) to verify auto-start, then resume in a new AI session.
   - After resuming and verifying auto-start (and every Phase 5 check above passed): clear `phase5_restart_pending` and save `completed_phase=5` in the state note. If the user defers the reboot test, keep WSL2 and backups intact and stop before Phase 6.
4. Rollback (if verification fails and cannot be fixed cleanly):
   - Stop Windows server (`alpacawork stop`), find its exact scheduled task name via `schtasks /Query` (e.g. `<service-name>-<SID>`), and disable it (`schtasks /Change /TN "<actual-task-name>" /DISABLE`). Do NOT run Windows `alpacawork uninstall` automatically (it removes managed skills and state; only run it if the user explicitly approves removing Windows completely). Note: a disabled task causes a conflict in alpacawork — re-enable it (`schtasks /Change /TN "<actual-task-name>" /ENABLE`) if resuming Windows later.
   - Never copy the migrated Windows SQLite DB back to WSL2 (0.1.15 rejects newer migration history).
   - Restore WSL2 to its exact Phase 1 state: systemd originally enabled -> `systemctl --user enable --now <service-name>`; systemd originally disabled -> `systemctl --user start <service-name>`; manual -> original Phase 1 command; originally stopped -> leave stopped.
   - Restore Tailscale Serve and client URLs if changed. Keep `<working-folder>` separately if any writes happened on Windows. Report and stop.

---

## Phase 6: Remove WSL2 installation and clean up (only after explicit confirmation)

1. Confirm `completed_phase=5` (every Phase 5 check passed), then present each item and wait for explicit approval on each:
   a. WSL2 alpacawork installation: interactive `alpacawork uninstall` prints its actual remove/keep list (service, releases, effective XDG config/state, managed skills) and waits for Enter (any other key cancels), followed by `npm uninstall -g alpacawork` in WSL2.
   b. WSL2 old data folder `<wsl-workspace>` (after re-verifying path, UUID, mount safety, and zero post-copy changes below).
   c. Any WSL2 Linux-only project repos that were moved and verified on Windows.
   d. Any old WSL2 Tailscale Serve rule (only if Windows Serve is verified).
   e. Optional: Windows `<backup-folder>`, skills backups, and `$env:USERPROFILE\.alpacawork-migration-state.txt` (recommend keeping backups for a few days).
   f. ONLY if explicitly requested by the user: `wsl --unregister <distro>` (erases everything else in `<distro>`).
2. Execute only approved items, in order:
   - (a) Ask the user to run `alpacawork uninstall` interactively in WSL2 so they review the actual remove/keep list before pressing Enter (only run `--yes` if they explicitly ask you after you have shown every exact path it removes). If `uninstall` refuses, STOP and do NOT run `npm uninstall -g alpacawork`. Run `npm uninstall -g alpacawork` with Linux `npm` only after `uninstall` succeeds (or approved manual cleanup completes) and verify no Linux `alpacawork` remains.
   - (b) Only if approved: re-verify `<wsl-workspace>` real path is not on a Windows mount, has no sub-mounts or unrelated user files, is not `$HOME`, matches the migrated `workspace_identity` UUID (on a throwaway DB copy), and has no files added or modified since the Phase 3 copy (manifest matches `<backup-folder>`), then run `rm -rf -- "<wsl-workspace>"` and verify it is gone.
   - (c)-(f) Execute only approved items (for `wsl --unregister <distro>`, confirm afterward with `wsl -l -q`).
3. Final check: confirm Windows `alpacawork status` reports running and `alpacawork --server <win-url> workspace url` returns `"status":"serving"`. Mark `completed_phase=6` in the state note (or remove it if approved). Give a concise final summary: Windows URL, `<working-folder>`, backup status, what was removed, and any remaining reminders.
```
