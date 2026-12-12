# Move alpacawork from WSL2 to Windows

Move an existing WSL2 alpacawork installation (0.1.15; if on an older 0.1.x, back up your WSL2 skill folders first and update in your WSL2 terminal with `alpacawork deploy npm:alpacawork@0.1.15`, not Settings) to native Windows x64 (requires alpacawork 0.2.0 or later on npm). Your WSL2 server stops during the move after running work finishes. Tasks, history, and files move to Windows; past AI conversations start fresh on Windows. Verifying auto-start involves one Windows sign-out or reboot. Nothing on WSL2 is removed until Windows is verified working and you approve each item.

## Before you start

- Install Node.js 24.16 or later (x64) on Windows (not only in WSL2) and have at least one supported AI CLI ready on Windows (PowerShell or Windows Terminal).
- Ensure a local, non-synced NTFS drive (such as `C:`) has free space for at least twice your data folder size (check `du -sh ~/alpacawork` in WSL2, or your custom folder) for a backup copy and a working copy, plus any repositories moving out of WSL2.

## How to run it

Paste the block below unchanged directly into an AI CLI opened on Windows outside alpacawork (fastest — avoids a handoff), or into your current alpacawork chat. If you start in your current alpacawork chat, the AI saves what must survive and gives you a handoff summary (or Windows file path); open an AI CLI on Windows outside alpacawork and paste this same block together with that summary. If the AI stops partway, open a native Windows AI CLI outside alpacawork and paste this same block again; it resumes from the saved state note.

```text
Move this user's alpacawork installation from WSL2 (0.1.15) to native Windows x64 (0.2.0 or later). Follow every rule and phase in order. Do not skip checks.

## Rules

1. Language: Talk to the user in their language. Put technical choices into plain words when asking for input.
2. Never delete early: Do not delete anything on WSL2 (installation, npm package, data folder, moved repos, Tailscale rule, or distribution) until Windows is verified working and the user explicitly approves each item. Never run `wsl --unregister` unless the user explicitly asks to delete the entire distribution and confirms it erases all other files inside it too.
3. Separate backup and untouched source: Never modify, add, rename, or move files inside `<wsl-workspace>` (except Phase 3's clean stop and Phase 6's approved `uninstall`/deletion). Copy it to a new, empty backup folder first, then to a new, empty Windows working folder. Never edit the backup.
4. No bulk find-and-replace: Never run bulk find-and-replace on SQLite databases or JSON records. Update only active configuration and project `cwd` values through the steps below.
5. Protect secrets: Never print secrets from `env`, `run-credential.key`, `push.json`, `config.yaml`, or AI/MCP configs (`~/.claude.json`, `.mcp.json`, Codex `config.toml`, etc.) into chat, handoff summaries, or the state note. Never copy OpenCode's `opencode.db` raw into an unprotected folder (it stores API keys and OAuth tokens); export text only, or store a copy only in a user-approved private-DACL folder.
6. Gate every phase and record progress: Pass every check before advancing, and update `$env:USERPROFILE\.alpacawork-migration-state.txt` (no secrets) after every completed step and every user approval. If a check fails and can be fixed in place (e.g. an AI CLI not signed in), fix it and re-check that same step. Otherwise stop, explain what failed and what is preserved, and ask the user whether to keep fixing or roll back to WSL2 per Phase 5 step 4.
7. Shell and permissions: Ask the user before running commands outside a harness sandbox. On Windows, run as the ordinary target user (not elevated) for copying and `alpacawork setup`. In PowerShell, use `alpacawork.cmd` if `alpacawork.ps1` is blocked by execution policy. Effective Windows config dir is `$env:XDG_CONFIG_HOME\alpacawork` if `XDG_CONFIG_HOME` is set, else `$env:USERPROFILE\.config\alpacawork` (`<win-config>` below).
8. WSL2 command hygiene: Run WSL2 commands via `wsl.exe -d <distro> -u <user> -- bash -lc '...'`. Detect actual Windows drive mounts from `/proc/mounts` (`drvfs`/`9p`) or `wslpath` rather than assuming `/mnt/`. Confirm `command -v node npm alpacawork` and `npm root -g` resolve to Linux paths (not on a Windows mount) before running WSL2 `alpacawork` or `npm`.

## Where to start or resume

Check your environment and `$env:USERPROFILE\.alpacawork-migration-state.txt`:
- Inside an alpacawork Run/coordinator chat (`ALPACAWORK_RUN` or `ALPACAWORK_RUN_CLI` is set, or chatting inside WSL2 alpacawork) or a WSL2 terminal: if the Windows state note already exists, tell the user to resume in their native Windows AI CLI instead. Otherwise run Phase 1 only, then hand off to a native Windows AI CLI outside alpacawork (a Run cannot stop alpacawork, and Windows `setup` needs the target user's native Windows shell, `PATH`, SID, and logon session).
- Inside a native Windows AI CLI (outside alpacawork):
  - If the state note exists: if `completed_phase=6`, report that the migration is already finished and stop. Otherwise treat the note as a hint and re-verify real disk/service state first (`<win-config>\installation.json`, scheduled task via `schtasks /Query`, `<backup-folder>`, `<working-folder>`, repo destination folders, and WSL2 service/process state); if disk and note disagree, stop and ask. If `rolled_back=...` is set, or the Windows scheduled task is disabled, or `setup_started=true` / `<win-config>\installation.json` / a Windows scheduled task exists without `setup_done=true`, follow Phase 5 step 4's recovery paths before continuing. If any target folder (`<backup-folder>`, `<working-folder>`, or a repo destination) is partly filled from an interrupted step, never reuse it silently — ask approval to empty it or pick a fresh empty folder (running Phase 2 step 2's creation + DACL check for any new path and saving the new path in the state note before copying) and redo the copy cleanly. Otherwise resume from the first incomplete step (if `phase5_restart_pending=true`, resume Phase 5 step 3's post-logon checks).
  - If no state note exists: if given a Phase 1 handoff summary/file, verify its key facts against WSL2 via `wsl.exe` and write `$env:USERPROFILE\.alpacawork-migration-state.txt` (no secrets) with all Phase 1 facts and `completed_phase=1`; otherwise run Phase 1 from Windows via `wsl.exe`, then continue through Phases 2-6.

---

## Phase 1: Inventory WSL2, scan filenames, and save what must survive (read-only on `<wsl-workspace>`)

1. Locate the WSL2 installation and `<wsl-workspace>` first:
   - On Windows, decode UTF-16 output from `wsl.exe -l -q` (e.g. `[Console]::OutputEncoding = [Text.Encoding]::Unicode; wsl.exe -l -q`). Check non-system Linux users (`/etc/passwd` UID >= 1000 or `/home/*`) for `${XDG_CONFIG_HOME:-~/.config}/alpacawork/installation.json` or running `alpacawork` processes. If multiple exist, ask the user which to move.
   - Determine real `<wsl-workspace>`: from `installation.json` if present; else from the running server's command line/cwd (`ps -ef` / `/proc/<pid>/cmdline`); else ask the user if stopped with no record. If `<wsl-workspace>` is already on a Windows mount (e.g. `/mnt/c`), this guide does not cover that layout — stop and ask the user.
2. Pin and verify the WSL2 server if running:
   - Record WSL2 **running state** (`running` or `stopped`) separately from **autostart state** below.
   - If running: read `<wsl-workspace>/.alpacawork/connection.json` (or `installation.json` `service.port`) for `<wsl-url>`, call `GET <wsl-url>/api/identity` (run `curl` inside WSL2 if Windows loopback cannot reach it), and confirm `root` = real `<wsl-workspace>`. Pass `--server <wsl-url>` on all WSL2 HTTP CLI commands (`task`, `run`, `snippet`, `workspace url`).
3. Record these facts (read-only):
   - WSL distro, Linux user, `$HOME`, real Linux paths of `node`, `npm`, `alpacawork`, `npm root -g`, and `alpacawork --version`. If version is older than `0.1.15`, STOP: back up WSL2 `~/.agents/skills` and `~/.claude/skills` first so local edits are not overwritten, then ask the user to update in their WSL2 terminal with `alpacawork deploy npm:alpacawork@0.1.15` (do NOT use Settings, which offers `latest`), confirm `0.1.15`, and restart Phase 1.
   - From `installation.json` (`service` and `releases` may be `null`; if absent, UUID is read from `alpacawork.sqlite` in Phase 3): `workspace`, `releases`, `workspaceIdentity`, `service.name`/`port`/`publicHost`/`mcp`, effective WSL `XDG_CONFIG_HOME` and `XDG_STATE_HOME` (read from the user's real WSL environment).
   - WSL2 **autostart state** (independent of running state): systemd user session available (`systemctl --user show-environment`) and unit enabled state (`systemctl --user is-enabled <service-name>`), OR manual (`service: null` / non-systemd: exact command line and PID if running), OR none.
   - Size (`du -sh <wsl-workspace>`), and whether WSL2 config dir has `env` (names only), `client.json`, or `telemetry.json`.
   - Projects and `cwd`: read `projects` in `<wsl-workspace>/config.yaml` and (if running) paginate `alpacawork --server <wsl-url> task list --kind project --state all --all` (following `--cursor`). Classify each `cwd` via real WSL mounts (`wslpath -w` / `/proc/mounts`) as already on Windows, Linux-only (record all local branches, `HEAD`, `git status`, untracked files, unpushed commits, `git stash list`, submodules, local hooks/config, and every path in `git worktree list`), `""`, or omitted (inherited).
   - `<wsl-workspace>/config.yaml`: `agents.*` (`command`, `options.start`, `options.resume`, `params`, `env` variable names), `aiStack`, `coordinatorAiStack`, `limits`, `voice`/`jev`.
   - Active Runs and updates (check even if stopped): if running, `alpacawork --server <wsl-url> run list` and `GET <wsl-url>/api/runtime/preflight`; always check `pgrep -af alpacawork`, `<releases>/.updates/state.json`, and `<releases>/switch.json` (also check `<wsl-workspace>/.alpacawork/release-location.json` if `releases` is unknown).
   - Skills (`~/.agents/skills` and `~/.claude/skills`), AI CLIs, MCP configs, Tailscale Serve (`tailscale serve status --json` on Windows and WSL2), `push.json`, clients (`alpacawork server show`, `ALPACAWORK_SERVER`), and snippets/active policies referencing WSL paths.
4. Read-only filename and symlink scan of `<wsl-workspace>` AND every Linux-only repo (including its linked worktrees):
   - Check for case-only collisions, Windows reserved base names with or without extensions (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`, superscripts `¹²³`, `CONIN$`, `CONOUT$`), forbidden characters `< > : " / \ | ? *` or `\x00-\x1f`, trailing spaces/dots, and symlinks.
   - If any are found, stop right here (WSL2 is untouched and still in its original state), list them, and ask whether to abort migration or keep WSL2 intact while agreeing how to handle those paths in the copied trees / an external archive.
5. Help the user save what must survive:
   - Conversations: save summaries of active tasks or coordinator chat to a markdown file **outside** `<wsl-workspace>` (and outside `<backup-folder>`/`<working-folder>`, e.g. `$env:USERPROFILE\alpacawork-migration-notes\` via `wslpath -u`, or a user-only folder outside `<wsl-workspace>`). If the user wants raw past AI transcripts kept for reading, note their WSL2 paths and agree on a dedicated Windows archive folder outside both data folders (private user-only DACL; obey Rule 5 for OpenCode).
   - Browser drafts: stored in `sessionStorage`; ask the user to save unsent drafts in their original browser tab before closing it.
   - Linux-only repositories: agree on each repo's Windows destination folder (plus a destination folder for each linked worktree, all outside `<working-folder>`/`<backup-folder>`) and transfer method (full copy preserves branches, stashes, unpushed commits, submodules, and hooks; linked worktrees also need each worktree folder copied plus `git worktree repair` from the Windows main repo). Actual transfer and verification happen in Phase 3 after stopping WSL2 Runs.
6. Phase 1 check and handoff:
   - If `switch.json` has a non-terminal `phase` (not `committed`, `aborted`, or `recovered`) or `.updates/state.json` has `operation.phase` in `fetching`/`staged`, stop and finish or cancel it in WSL2 first.
   - Confirm all facts above are recorded and the user confirms drafts, summaries, and repo transfer plans are ready.
   - If inside alpacawork or WSL2: prefer writing a secret-free handoff summary (containing all Phase 1 facts) to `$env:USERPROFILE\alpacawork-migration-handoff.txt` via `wslpath -u` (if Windows mounts are unreachable, print it in chat or give the `\\wsl$\<distro>\...` path). Ask the user to open an AI CLI on native Windows (outside alpacawork) and paste this block with the summary/file path. Stop so this Run finishes cleanly.
   - If already on native Windows: write `$env:USERPROFILE\.alpacawork-migration-state.txt` (no secrets) with all Phase 1 facts (distro, Linux user, `<wsl-workspace>`, WSL service name, `port`, `publicHost`, `mcp`, effective WSL `XDG_CONFIG_HOME`/`XDG_STATE_HOME`, running state, autostart state, `workspaceIdentity` or `pending_from_db`, notes/transcript paths, per-project old `cwd` -> planned Windows/worktree destinations) and `completed_phase=1`, then continue to Phase 2.

---

## Phase 2: Prepare native Windows and back up skills

1. Windows platform, Node.js, alpacawork 0.2.0, and AI CLIs:
   - Confirm native Windows x64 Node.js >= 24.16.0 (`node -v` and `node -p "process.platform + '-' + process.arch"` must be `win32-x64`; Windows ARM64 is unsupported — stop and tell the user). Confirm no existing `<win-config>\installation.json` (if one exists, stop and ask the user how to handle it).
   - Install `npm install -g alpacawork@0.2.0` (or latest `0.2.x` if published) and verify `alpacawork --version` >= 0.2.0. If `0.2.0` or later is not yet on npm (or install resolves an older version), STOP and tell the user — do not proceed.
   - Verify needed Windows AI CLIs (`Get-Command claude, codex, gh, grok, agy, pi, opencode` or explicit `C:\...`; Copilot is bundled and uses `gh auth login`), have the user sign in on Windows (AI CLIs and Git/SSH), and confirm the shell `PATH` for `setup`. Update `last_step=2.1` in the state note.
2. Choose folders, verify separation, and set private DACLs:
   - Confirm with the user `<working-folder>` (default `$env:USERPROFILE\alpacawork`), `<backup-folder>` (e.g. `$env:USERPROFILE\alpacawork-wsl2-backup-<YYYYMMDD>`), and repo destination folders: ALL must be new or empty (if partly filled, ask approval to empty or pick fresh empty folders), on local non-synced NTFS (no UNC, network drive, OneDrive/cloud sync, symlink, or junction), with non-nested real paths across `<wsl-workspace>`, `<backup-folder>`, and `<working-folder>`, and free space > 2x `<wsl-workspace>` plus moved repos.
   - Create `<working-folder>`, `<backup-folder>`, and any agreed raw-transcript archive folder as real directories owned by the current user, read `<SID>` via `whoami /user`, run:
     icacls "<folder>" /inheritance:r /grant:r "*<SID>:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
     Verify via `Get-Acl -LiteralPath "<folder>"` and `icacls "<folder>"` that owner is `<SID>` and ONLY `<SID>` and `S-1-5-18` (`SYSTEM`) have ACEs (remove any unexpected explicit SIDs with `icacls ... /remove`). Save folder paths and `last_step=2.2` in the state note.
3. Back up skills whole (BOTH WSL2 and Windows) before `setup` or `uninstall`:
   - Copy WSL2 `~/.agents/skills` and `~/.claude/skills` whole (following links, if they exist) AND any existing Windows `$env:USERPROFILE\.agents\skills` and `$env:USERPROFILE\.claude\skills` into separate private-DACL backup folders on Windows (e.g. `$env:USERPROFILE\alpacawork-skills-backup-<YYYYMMDD>\wsl2\` and `\windows\`).
   - Verify steps 1-3 all passed, then save skills backup paths and `completed_phase=2` in the state note.

---

## Phase 3: Stop WSL2 cleanly, copy data and repos, verify, and prepare working copy

1. Drain, stop, and prevent WSL2 auto-restart:
   - Ask the user not to send new requests, start updates, or edit Linux-only project repos in WSL2 until cutover finishes.
   - If running: check `GET <wsl-url>/api/runtime/preflight` (`unfinishedRuns`, `contractUsers`, `runtimeUsers` empty; `unpublishedStops` = `0`), `.updates/state.json` (no `fetching`/`staged`), and `switch.json` (terminal if present). If Runs are active, wait for them to finish or ask the user (do NOT force-stop running work). Once idle, stop according to Phase 1:
     - Systemd: run `alpacawork stop`; if the unit was enabled, also run `systemctl --user disable --now <service-name>` (if `wsl.exe` cannot reach the user bus, set `XDG_RUNTIME_DIR=/run/user/$(id -u)` or have the user run it in their WSL terminal).
     - Manual: right before stopping, re-verify the PID still belongs to the exact `alpacawork` server process for `<wsl-workspace>`, then `kill -TERM <pid>` and wait for exit.
   - Even if already stopped: if a systemd unit exists and is enabled, disable it (`systemctl --user disable <service-name>`). Always confirm no `alpacawork` or Run process is alive (`pgrep -af alpacawork`, `fuser`/`lsof` on SQLite DBs), and verify `.updates/state.json` / `switch.json` show no unfinished update/recovery. Preserve `-wal`/`-shm`/`-journal` files with their DB.
   - Quick delta check: confirm no new incompatible filenames/symlinks appeared in `<wsl-workspace>` or Linux-only repos since Phase 1's scan (if any appeared, stop and ask or roll back per Phase 5 step 4). Update `last_step=3.1` in the state note.
2. Copy data folder to `<backup-folder>` first, then to `<working-folder>` (no POSIX ACLs):
   - If `\\wsl$` reads cleanly as `<user>`, run:
     robocopy "\\wsl$\<distro><wsl-workspace>" "<backup-folder>" /E /COPY:DAT /DCOPY:DAT /XJ /R:2 /W:2
   - If `\\wsl$` cannot read private files (non-default WSL user), set `<backup-in-wsl>` = `wslpath -u "<backup-folder>"` and copy from inside WSL2 as `<user>` with `pipefail`:
     wsl.exe -d <distro> -u <user> -- bash -lc 'set -euo pipefail; tar -C "<wsl-workspace>" -cf - . | tar -C "<backup-in-wsl>" --no-same-owner --no-same-permissions -xf -'
   - Copy `<backup-folder>` to `<working-folder>`:
     robocopy "<backup-folder>" "<working-folder>" /E /COPY:DAT /DCOPY:DAT /XJ /R:2 /W:2
   - Check `robocopy` exit code strictly: only `0` or `1` passes (`>= 2` stops; follow Phase 5 step 4 or ask approval to empty partial copies and retry).
   - If the user requested raw past transcripts, export/copy them ONLY to the dedicated private-DACL Windows archive folder created in Phase 2 (never into `<backup-folder>` or `<working-folder>`, obeying Rule 5 for OpenCode). Update `last_step=3.2` in the state note.
3. Move and verify Linux-only project repositories and linked worktrees (now that WSL2 Runs and writes are stopped):
   - For each Linux-only repo, transfer the main repo AND every linked worktree folder (from `git worktree list`) — including all local branches, unpushed commits, stashes, uncommitted changes, untracked files, submodules, and local hooks/config — to their agreed empty Windows folders (outside `<working-folder>`/`<backup-folder>`).
   - From the **Windows copy of the main repo**, run `git worktree repair "<win-worktree-1>" ...` passing every copied linked worktree path as an argument, and verify Git works (`git status`, `git worktree list`) in the main repo and every linked worktree.
   - Handle Windows line endings and long paths explicitly: set `git config core.longpaths true` if needed, and agree on `core.autocrlf` (keep `core.autocrlf=false` during copy/comparison or normalize line endings when comparing). Verify every WSL2 branch, `HEAD`, unpushed commit, stash, working tree/untracked file, submodule, local hook, and linked worktree matches on Windows. For projects already on a Windows drive, verify the Windows path points to the exact same files as the real WSL mount. Save final repo/worktree map and `last_step=3.3` in the state note.
4. Verify full data-folder copy integrity and SQLite state:
   - Compare the complete relative-path + SHA-256 manifest of every file (including hidden files and SQLite `-wal`/`-shm`/`-journal`) across `<wsl-workspace>`, `<backup-folder>`, and `<working-folder>` (if `\\wsl$` cannot read `<wsl-workspace>`, compute its manifest inside WSL2 as `<user>`). Every path and hash must match.
   - Copy `.alpacawork\alpacawork.sqlite` (with companions) and `host.sqlite` (if present, with companions) to a temp throwaway dir, run Node 24's `node:sqlite` (`DatabaseSync`) on the throwaway copy ONLY (never open `<backup-folder>` or `<working-folder>` directly), then delete the temp dir:
     - `alpacawork.sqlite`: `PRAGMA integrity_check` = `ok`; `PRAGMA foreign_key_check` = 0 rows; `SELECT id FROM workspace_identity WHERE singleton = 1` matches Phase 1's `workspaceIdentity` (or records it now if `installation.json` was absent); `SELECT id, source_path, destination_path, state FROM file_operations WHERE state <> 'published'` = 0 rows; `SELECT id, state FROM runs WHERE state IS NULL OR state NOT IN ('succeeded','failed','cancelled','joined')` = 0 rows.
     - `host.sqlite` (if present): `PRAGMA integrity_check` = `ok`.
   - Verify owner `<SID>` and exact ACEs (`<SID>` + `S-1-5-18` only) on `<working-folder>`, `<backup-folder>`, `<working-folder>\.alpacawork\alpacawork.sqlite`, and `run-credential.key` (if present). Save `workspaceIdentity` and `last_step=3.4` in the state note.
5. Prepare `<working-folder>` ONLY (never edit `<backup-folder>` or WSL2):
   - Remove `<working-folder>\.alpacawork\release-location.json`, `connection.json`, and stale workspace locks (`writer.lock`, `lock`, `alpacawork.sqlite.lock` — NOT per-Run `manager.lock` under `.alpacawork\runs\`) if present.
   - In `<working-folder>\config.yaml`: remove any Linux `agents.<name>.command` (`/...`) to resolve from Windows `PATH`, or set it to the verified absolute Windows executable path (`C:\...`); review `options.start`, `options.resume`, `params`, `voice`, `jev` for Linux paths. Save UTF-8 without BOM.
   - Verify steps 1-5 passed (and `release-location.json`/`connection.json` remain in `<backup-folder>` if they existed in WSL2), then save `completed_phase=3` in the state note.

---

## Phase 4: Set up alpacawork 0.2.0 on Windows and configure

1. Run Windows `setup` against `<working-folder>`:
   - Build flags from the state note: `--workspace "<working-folder>" --no-open --yes`, plus `--port <port>` (if keeping prior port and free), `--public-host <host>` (if WSL2 had `publicHost` from a separate WSL2 Tailscale node, that hostname will not route to Windows — ask the user which Windows public host to use or omit it), and `--mcp on` (if `mcp` was true / manual `--mcp`).
   - Funnel privacy check (required before `--mcp on` AND again after any Tailscale Serve change): inspect `tailscale serve status --json` across top-level AND `Foreground` sessions, match every enabled `AllowFunnel` `host:port` key to its `Web` (`Handlers.*.Proxy`) and `TCP` (`TCPForward`) target ports, and confirm none forwards to local `<port>`. If `status --json` fails, cannot be parsed, or has an unrecognized target, treat exposure as unknown (NOT private): `setup --mcp on` refuses unless `--confirm-private-tailnet` is added — pass `--confirm-private-tailnet` ONLY after the user manually verifies on the host that `/mcp` is reachable solely inside their private tailnet.
   - **Write `setup_started=true` to the state note BEFORE running `setup`**, then run `alpacawork setup ...`. On failure, read the setup log and `<win-config>\services\` logs and follow Phase 5 step 4.
   - Verify `setup` accepted `<working-folder>` as existing and printed `<win-url>` (`http://127.0.0.1:<port>`). Check `alpacawork server show` and `$env:ALPACAWORK_SERVER` (run `alpacawork server unset` if `client.json` points elsewhere; ask before clearing a stale `ALPACAWORK_SERVER`). Pass `--server <win-url>` ONLY on HTTP CLI commands (`task`, `agent`, `run`, `config`, `snippet`, `workspace url`), NOT on local commands (`setup`, `status`, `start`, `stop`, `restart`, `skills update`, `telemetry`, `uninstall`, `server`).
   - Confirm `alpacawork status` reports running, `alpacawork --server <win-url> workspace url` returns `"status":"serving"`, `<win-config>\installation.json` has `workspace` = `<working-folder>` and `workspaceIdentity` = UUID, and `GET <win-url>/api/identity` `root` = `<working-folder>`. If WSL2 had `env` and those variables are needed on Windows, recreate `<win-config>\env` now (user writes secrets directly), apply private DACL (`icacls "<win-config>\env" /inheritance:r /grant:r "*<SID>:F" "*S-1-5-18:F"`), verify owner + ACEs, and run `alpacawork restart`. Save `setup_done=true`, `<win-url>`, and `last_step=4.1` in the state note.
2. Restore skills on Windows:
   - If the user used `alpacawork-betterquality` on WSL2 and it is not installed yet, run `alpacawork skills update` (places `alpacawork` and `alpacawork-betterquality`; opt-in `alpacawork-modelpickoptimizer` is enabled in Settings on Windows).
   - Restore user-created skills from the Phase 2 skills backup to `$env:USERPROFILE\.agents\skills\` (and `$env:USERPROFILE\.claude\skills\` for Claude Code); if the user had custom edits in managed skills or pre-existing Windows skills, diff them against the fresh copies and ask which edits to re-apply. For Antigravity (`agy`), add `{"path": "<absolute-path-to-USERPROFILE-.agents-skills>"}` to `entries` in `$env:USERPROFILE\.gemini\config\skills.json`. Save `last_step=4.2`.
3. Verify AI agents and MCP:
   - Run `alpacawork --server <win-url> config inspect`: `claude`/`codex`/`copilot` require `status` = `ready` (`copilot` is bundled and returns `command: null`); `grok`/`agy`/`pi`/`opencode` have no sign-in check and return `status` = `unknown` with `issue: null` when working.
   - To check an explicit Windows executable path (`C:\...`), run `alpacawork --server <win-url> config inspect --adapter <adapter> --command "<C:\...\exe>"`. To save agent edits while serving, read `alpacawork config set -h` and `alpacawork --server <win-url> config get`, then run `alpacawork --server <win-url> config set` with the required hash and payload flags. Review Windows MCP configs (`$env:USERPROFILE\.claude.json`, `.mcp.json`, Codex `config.toml`) for WSL paths or missing auth. Save `last_step=4.3`.
4. Update active project `cwd` values:
   - For each active project with a path `cwd`, confirm its moved/shared Windows repo from Phase 3 is in place (outside `<working-folder>`), read `task.hash` via `alpacawork --server <win-url> task get --task <project-ID>`, and run:
     alpacawork --server <win-url> task update --task <project-ID> --cwd "<C:\path\to\repo>" --expected-task-hash <hash>
     (Archived projects reject `task update`; note their old `cwd` for the user. Preserve intentional `""` and inherited entries.)
   - Verify saved `cwd` values in `<working-folder>\config.yaml` `projects` (or the UI; `task get` does not return `cwd`). Save `last_step=4.4`.
5. Remote access, notifications, telemetry, and targeted path review:
   - Tailscale Serve: inspect `tailscale serve status --json` first; ask explicit user approval before adding or changing any rule, matching the chosen public port/path rather than overwriting 443 (`--public-host` is separate from local `--port`), then re-run step 1's Funnel privacy check. Update remote clients/MCP URLs if changed.
   - Re-enable push notifications in Settings -> Notifications if the URL changed; check `alpacawork telemetry status` (no `--server`); review snippets (`alpacawork --server <win-url> snippet list`/`get`) and active policies/notes for WSL paths. Verify steps 1-5 passed, then save `completed_phase=4` in the state note.

---

## Phase 5: Verify native Windows before deleting anything on WSL2

Keep WSL2 alpacawork stopped throughout.

1. Data and UI check: confirm `GET <win-url>/api/identity` `root` = `<working-folder>`, `installation.json` `workspaceIdentity` = UUID, and spot-check tasks, history, attachments, snippets, moved repos/worktrees, and browser UI with the user. Save `last_step=5.1`.
2. Live AI check (new conversation):
   - Note on existing conversations: the first request to an old task starts a new conversation automatically; reset the coordinator conversation on the screen.
   - Task Runs: never send a test request to an existing work task (it records a request and can invalidate an active review). Create or use a dedicated test task agreed with the user that has a responsible (owner) placement (`--agent` is omitted; check `alpacawork task new -h` and `alpacawork agent assign -h` if creating one):
     - Read `task.hash` and the owner placement's `agents[].revision` via `alpacawork --server <win-url> task get --task <test-task-ID>`.
     - Completion/log/result check: run `alpacawork --server <win-url> task request --task <test-task-ID> --instruction-file <abs-path-or-minus> --new-conversation --expected-task-hash <hash> --expected-placement-revision <rev>` with a short read-only prompt and confirm logs and result arrive.
     - Stop check: re-read `task.hash` and `revision` via `task get`, start a separate short Run on that test task, and verify `alpacawork --server <win-url> run stop --run <run-ID>` stops it cleanly.
     - After verification, ask whether to archive or delete the test task if created solely for this test.
   - Coordinator-only: have the user reset the coordinator conversation in the UI, send a short read-only question, and verify the reply. Save `last_step=5.2`.
3. Service, connectivity, and post-logon auto-start check:
   - Run `alpacawork restart`; verify `alpacawork status` reports running and `alpacawork --server <win-url> workspace url` returns `"status":"serving"`. Verify Tailscale / phone / remote MCP / notifications if used (while WSL2 is stopped).
   - Save `phase5_restart_pending=true` and passed check flags in the state note (do NOT write `completed_phase=5` yet). Ask the user to sign out and back in (or reboot) to verify auto-start, then paste this block again in a native Windows AI CLI.
   - After resuming: verify `alpacawork status` reports running and `alpacawork --server <win-url> workspace url` returns `"status":"serving"` (along with every Phase 5 check above), clear `phase5_restart_pending`, and save `completed_phase=5`. If the user defers the reboot test, keep WSL2 and backups intact and stop before Phase 6.
4. Rollback and recovery (when a failure in Phase 3, 4, or 5 cannot be fixed in place — ask the user whether to roll back to WSL2 or fix/retry Windows):
   - **Before `setup_started=true`** (no `<win-config>\installation.json` or Windows task exists): if the user chooses rollback, restore WSL2 using its original running + autostart states below, write `rolled_back=<reason>` in the state note (resetting `completed_phase=2`), and stop. To retry later, empty or pick fresh empty folders with approval (run Phase 2 step 2's creation + DACL check for any new path and save the new path in the state note before copying) and restart from Phase 3.
   - **Once `setup_started=true`** (or `<win-config>\installation.json` / Windows scheduled task exists):
     - **Option A — Roll back to WSL2 (separate user choice)**: before rolling back, tell the user that tasks, history, and edits created or changed on Windows after the Phase 3 copy will NOT move back to WSL2 (0.1.15 rejects newer migration history), let them export/save anything they want to keep, and get their explicit approval. Then stop Windows (`alpacawork stop`, if running), find its exact scheduled task via `schtasks /Query` (e.g. `<service-name>-<SID>`), and disable it if present (`schtasks /Change /TN "<actual-task-name>" /DISABLE`). Restore WSL2 from its Phase 1 running + autostart states (`systemd` running & enabled -> `systemctl --user enable --now <service-name>`; stopped & enabled -> `systemctl --user enable <service-name>` without `--now`; running & disabled -> `systemctl --user start <service-name>`; manual running -> original Phase 1 command; stopped & disabled / none -> leave stopped/disabled) and restore any changed Tailscale/client URLs. Write `rolled_back=<reason>` (clearing `phase5_restart_pending` and `setup_done`, keeping `setup_started=true`), and stop.
     - **Option B — Fix and resume or retry Windows (either directly after a failure, or later after Option A)**: if the scheduled task exists and was disabled, re-enable it first (`schtasks /Change /TN "<actual-task-name>" /ENABLE` — a disabled task reports a registration `conflict` that blocks both `setup` and `uninstall`), then choose ONE path:
       1. **Fix cause & resume `setup` in place** (only if WSL2 was NOT resumed/written to since Phase 3): fix the logged cause and re-run the same `alpacawork setup ...` command on the SAME `<working-folder>` (resumes saved `installation.json`/setup progress; a different `--workspace` conflicts with `installation.json`).
       2. **Start again from a fresh Phase 3 copy** (required after rolling back to WSL2, or to abandon a broken Windows attempt): with explicit user approval, have the user run interactive `alpacawork uninstall` on Windows (reviewing its remove/keep list; if `uninstall` refuses due to an unfinished `switch.json`, resolve via path 1 first or stop and ask). Once `uninstall` removes `<win-config>\installation.json`, releases, and the scheduled task, empty or pick fresh `<backup-folder>`/`<working-folder>`/repo destinations with approval (run Phase 2 step 2's creation + DACL check for any new destination path and save the new paths in the state note before copying), clear `setup_started`/`setup_done`/`rolled_back`, set `completed_phase=2`, and restart from Phase 3.

---

## Phase 6: Remove WSL2 installation and clean up (fixed order, only after explicit confirmation)

1. Confirm `completed_phase=5` (every Phase 5 check passed), then show ONE list of every item below, get explicit per-item approval, and write `phase6_approved=...` to the state note:
   (a) WSL2 `alpacawork uninstall` (interactive; prints its remove/keep list and waits for Enter),
   (b) WSL2 old data folder `<wsl-workspace>`,
   (c) moved WSL2 Linux-only repos (linked worktrees first, then main),
   (d) WSL2 `npm uninstall -g alpacawork`,
   (e) old WSL2 Tailscale Serve rule (only if Windows Serve is verified),
   (f) ONLY if explicitly requested by the user: `wsl --unregister <distro>` (erases everything else in `<distro>`),
   (g) Optional (executed LAST; recommend keeping backups a few days): Windows `<backup-folder>`, skills backups, and `$env:USERPROFILE\.alpacawork-migration-state.txt`.
2. Execute ONLY approved items in this exact order, recording each finished step in `phase6_done=...` in the state note immediately after it finishes (never delete `<backup-folder>` or the state note until all approved WSL2 steps finish):
   - **Step 1 — Pre-uninstall full compare & WSL2 `uninstall`**: whenever `(b)` or `(f)` is approved, FIRST verify `<wsl-workspace>` real path (not on a Windows mount, no sub-mounts/unrelated user files, not `$HOME`), `workspace_identity` UUID (throwaway DB copy), and a **100% full manifest match** against `<backup-folder>` **before** running `uninstall` (stop if anything differs). Then, if `(a)` is approved, have the user run interactive `alpacawork uninstall` in WSL2 (or `--yes` only if explicitly asked after showing every exact path it removes); if it refuses, STOP (do not run `npm uninstall`). Record `phase6_done` plus the exact disappeared items allowed inside `<wsl-workspace>` (`allowed_workspace_diffs`): `.alpacawork/release-location.json`, alpacawork-owned entries removed inside `releases` (never unrelated files), and any `<XDG_CONFIG_HOME>/alpacawork` or `<XDG_STATE_HOME>/alpacawork` directory inside `<wsl-workspace>` (never whole `releases` or `XDG_*` trees).
   - **Step 2 — Post-uninstall `<wsl-workspace>` re-check** (required whenever `(b)` or `(f)` is approved): re-verify `<wsl-workspace>` real path, UUID, and full manifest vs `<backup-folder>`, allowing ONLY the disappearance of `allowed_workspace_diffs` if Step 1 ran (zero additions/modifications; zero diffs if Step 1 did not run). Anything else differs: STOP and report.
   - **Step 3 — Delete `<wsl-workspace>`** (if `(b)` approved): run `rm -rf -- "<wsl-workspace>"` and verify it is gone.
   - **Step 4 — Moved WSL2 repos** (check required whenever `(c)` or `(f)` is approved): verify every WSL2 branch, commit (including unpushed), stash, uncommitted/untracked change, submodule, local hook/config, and linked worktree is **contained on Windows** (Windows may have moved ahead; use Phase 3's `core.autocrlf`/`core.longpaths` handling) and Git works in each copied Windows linked worktree. Anything missing: STOP and report. If `(c)` is approved, delete **linked worktree folders first, then the main repo**.
   - **Step 5 — WSL2 npm package & Tailscale rule**: if `(d)` approved, run Linux `npm uninstall -g alpacawork` (only if Step 1 or approved manual cleanup succeeded; verify no Linux `alpacawork` remains); if `(e)` approved, remove the old WSL2 Tailscale Serve rule (only if Windows Serve is verified).
   - **Step 6 — `wsl --unregister <distro>`** (ONLY if `(f)` explicitly requested): **even if earlier steps are marked done**, right before unregistering re-run the Step 2 check on `<wsl-workspace>` (if it still exists in `<distro>`) AND the Step 4 containment check on every moved repo still present in `<distro>`; only if zero unexpected differences remain, run `wsl --unregister <distro>` and confirm with `wsl -l -q`.
   - **Step 7 — LAST: Windows backups & state note** (if `(g)` approved): only after Steps 1-6 and the final Windows health check below pass, remove approved backups and state note.
3. Final check: confirm Windows `alpacawork status` reports running and `alpacawork --server <win-url> workspace url` returns `"status":"serving"`. Write `completed_phase=6` in the state note (or remove it in Step 7 if approved). Give a concise final summary: Windows URL, `<working-folder>`, backup status, what was removed, and any remaining reminders.
```
