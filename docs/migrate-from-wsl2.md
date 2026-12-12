# Move alpacawork from WSL2 to Windows

Use the instruction text below to have an AI move your existing WSL2 alpacawork installation to native Windows (version 0.2.0 or later). It copies your data to Windows with a separate backup, sets up and verifies the Windows server, and removes the WSL2 installation only after Windows is verified and you confirm.

## Before you start

- Install Node.js 24.16 or later directly on Windows (not only inside WSL2).
- Have at least one supported AI CLI (such as Claude Code or Codex) installed on Windows and ready to run in PowerShell or Windows Terminal.
- Make sure a local, non-synced NTFS drive on Windows (such as `C:`) has free space for at least twice the size of your alpacawork data folder (one backup copy and one working copy), plus any code repositories you plan to move out of WSL2.

## How to run it

Copy the entire block below unchanged and paste it into your current alpacawork chat, or directly into an AI CLI opened on Windows outside alpacawork. If you start in your current alpacawork chat, the AI will inventory your setup and help save anything that must survive, then hand off to an AI CLI on Windows to complete the move (an AI running inside alpacawork cannot stop the server it runs on).

```text
Move this user's alpacawork installation from WSL2 to native Windows (alpacawork 0.2.0 or later). Follow every rule and phase below in order. Do not skip checks.

## Rules

1. Language: Talk to the user in the language they use. Explain technical choices in plain words when asking for input.
2. Never delete early: Do not delete anything on WSL2 (installation, npm package, data folder, or distribution) until native Windows alpacawork is verified working and the user explicitly says yes at that moment. Never run `wsl --unregister` unless the user explicitly asks to delete the entire Linux distribution and confirms they understand it erases everything else in that distribution too.
3. Keep a separate backup: Make a backup copy of the stopped WSL2 data folder before creating or modifying the Windows working copy. Never edit the backup copy, and keep it until the user confirms Windows works and explicitly approves removing it.
4. No bulk find-and-replace: Never run bulk find-and-replace on SQLite databases (`.alpacawork/alpacawork.sqlite`, `.alpacawork/host.sqlite`) or JSON records. Historical Runs, logs, and receipts keep their original paths as records; update only active settings and project `cwd` values through the steps below.
5. Protect secrets: Never print API keys, tokens, or file contents of `env`, `run-credential.key`, or `push.json` into the conversation or handoff summary.
6. Gate every phase: Confirm each phase's check passes before starting the next phase. If a check fails, stop, tell the user what failed and what is preserved, and ask how to proceed (or roll back to WSL2 as described in Phase 5).
7. Shell context: If your harness runs commands inside a sandbox that restricts Windows files, `wsl.exe`, network access, or Task Scheduler, run those commands outside the sandbox. On Windows, run as the ordinary target user (not an elevated Administrator shell) for copying data and running `alpacawork setup`. On PowerShell, if `alpacawork` fails because of script execution policy (`alpacawork.ps1`), use `alpacawork.cmd` instead.

## Where this procedure runs

Check where you are running first:
- Inside an alpacawork Run or coordinator session on WSL2 (`ALPACAWORK_RUN` or `ALPACAWORK_RUN_CLI` is set, or you are chatting inside WSL2 alpacawork): complete Phase 1 only, then hand off to an AI CLI opened directly on native Windows (outside alpacawork). A Run inside alpacawork cannot stop alpacawork (`alpacawork stop` is refused inside a Run), and `alpacawork setup` must run under the target Windows user's native shell, `PATH`, SID, and logon session.
- Inside a WSL2 terminal outside alpacawork (`WSL_DISTRO_NAME` is set or `/proc/version` indicates WSL): complete Phase 1, then hand off to an AI CLI on native Windows for Phases 2 through 6 so Windows `setup` captures the native Windows environment cleanly.
- Inside an AI CLI on native Windows (outside alpacawork): if the user provided a Phase 1 handoff summary, verify its key facts against WSL2 via `wsl.exe`; otherwise run Phase 1 from Windows via `wsl.exe`, then continue through Phases 2 through 6.

When running WSL2 commands from Windows via `wsl.exe -d <distro> -u <user> -- bash -lc '...'`, remember WSL2 appends the Windows `PATH` under `/mnt/...`. Always verify `command -v node npm alpacawork` resolves to Linux paths (not starting with `/mnt/`) before running WSL2 `alpacawork` or `npm` commands.

---

## Phase 1: Inventory WSL2 and save what must survive

1. Discover the WSL2 installation (if running on Windows, list distributions with `wsl.exe -l -q` and find which distro/user has `${XDG_CONFIG_HOME:-~/.config}/alpacawork/installation.json`; if more than one distro has one, ask the user which to move).
2. Record these facts (read-only):
   - WSL distribution name (`$WSL_DISTRO_NAME`), Linux username (`whoami`), Linux `$HOME`, and the exact Linux paths of `node`, `npm`, and `alpacawork` (confirm none starts with `/mnt/`).
   - From `${XDG_CONFIG_HOME:-~/.config}/alpacawork/installation.json`: `workspace` (real path), `releases`, `workspaceIdentity` (UUID), `service.name` (default `alpacawork.service`), `service.port`, `service.publicHost`, `service.mcp`, and installed alpacawork version (`alpacawork --version`).
   - Size of the WSL2 data folder (`du -sh <workspace>`).
   - Whether `env`, `client.json`, or `telemetry.json` exist in `${XDG_CONFIG_HOME:-~/.config}/alpacawork/` (record variable names only from `env`, never values).
   - All projects and their `cwd` values (`alpacawork task list --kind project --all` and the `projects` section of `<workspace>/config.yaml`). Classify each `cwd` as:
     - Already on Windows (`/mnt/<drive>/...`, which maps to `<DRIVE>:\...`)
     - Inside the Linux filesystem (e.g. `/home/...`): check `git status` and `git worktree list` for uncommitted changes, untracked files, or extra worktrees.
     - Empty (`""`) or unset (inherited).
   - `<workspace>/config.yaml`: inspect `agents.*` (especially `command`, `options.start`, `options.resume`, `params`, and `env` variable names), `aiStack`, `coordinatorAiStack`, `limits`, and any `voice` or `jev` blocks.
   - Unfinished Runs and server status: `alpacawork run list` and `GET <wsl-url>/api/runtime/preflight` (get `<wsl-url>` from `alpacawork workspace url`). Note `unfinishedRuns`, `contractUsers`, `runtimeUsers`, and `unpublishedStops`.
   - Release switch / recovery status: if `<workspace>/.alpacawork/release-location.json` exists, read `<releases>/switch.json` and check its `phase`. Note if `<workspace>/.alpacawork/restore-identity.json` exists (its old backup paths belong to WSL2).
   - Skills: check `~/.agents/skills/.alpacawork/installed.json`, any user-created skills in `~/.agents/skills/` or `~/.claude/skills/`, and whether any managed skill has local edits.
   - AI CLIs, MCP, remote access, notifications, and snippets: which agents are enabled, user/project MCP configs (`~/.claude.json`, `.mcp.json`, Codex `config.toml`, etc.), whether Tailscale Serve is running on Windows (`tailscale serve status`) or inside WSL2, whether `<workspace>/.alpacawork/push.json` exists, whether external clients use `alpacawork server show` or `ALPACAWORK_SERVER`, and whether snippets (`alpacawork snippet list`) or active project policies/task notes contain WSL paths to review later.
3. Help the user save anything that must survive before cutover:
   - Conversations: AI conversations cannot resume across WSL2 to Windows because previous Runs keep WSL `cwd` paths and WSL CLI session stores. Ask the user if any active tasks or the coordinator chat have context to carry forward, and save summaries in the relevant task notes/values or a markdown file in the workspace. If the user wants raw past AI transcripts kept for reading, record their WSL paths (`~/.claude/projects/`, `~/.codex-alpacawork/sessions` or `~/.codex/sessions`, `~/.local/share/opencode/opencode.db` via `opencode debug paths db`, `~/.gemini/antigravity/brain/`, `~/.copilot/session-state/`, `~/.pi/agent/sessions/`, `~/.grok/sessions/`, plus any `CLAUDE_CONFIG_DIR` or `CODEX_HOME` overrides) so they can be copied to a reference folder on Windows.
   - Browser-only drafts: Ask the user to finish or save any unsent drafts in the alpacawork web UI (drafts live only in browser local storage).
   - Uncommitted work: If any Linux-only project repository has uncommitted changes, untracked files, or worktrees, ask the user how they want them handled (commit/push, or copy the working tree to Windows).
   - Custom or locally edited skills: Note exact paths to copy to Windows later.
4. Check and handoff:
   - Verify every item above is recorded and the user confirms drafts, summaries, and uncommitted work are handled. If `switch.json` exists and its `phase` is not terminal (`committed`, `aborted`, or `recovered`), stop and tell the user to finish or resolve the in-progress update/recovery in WSL2 before migrating.
   - If you are running inside alpacawork or inside WSL2: print a clear, secret-free handoff summary containing all recorded facts above. Tell the user to open an AI CLI directly on native Windows (outside alpacawork, in a non-elevated Windows Terminal / PowerShell) and paste this same instruction text together with the handoff summary. Stop here so this Run finishes cleanly.
   - If you are already running in an AI CLI on native Windows: continue to Phase 2.

---

## Phase 2: Prepare native Windows

1. Check Windows Node.js and alpacawork 0.2.0:
   - Verify native Windows Node.js is 24.16.0 or later (`node -v`, and `(Get-Command node).Source` is a Windows path like `C:\...`). If missing or older, install it or ask the user to install it, then re-verify.
   - Check `%USERPROFILE%\.config\alpacawork\installation.json` (or `$env:XDG_CONFIG_HOME\alpacawork\installation.json`). If a Windows installation already exists, stop and ask the user before proceeding (`setup --workspace` refuses to change an existing installation's workspace).
   - Install alpacawork on Windows: `npm install -g alpacawork@0.2.0` (or the latest `0.2.x` if already published as `latest`). Verify `alpacawork --version` (or `alpacawork.cmd --version`) prints `0.2.0` or later.
2. Check Windows AI CLIs and authentication:
   - For each AI agent enabled in Phase 1, check whether it is installed on Windows (`Get-Command claude, codex, gh, grok, agy, pi, opencode` or its explicit Windows path `C:\...`). GitHub Copilot is bundled with alpacawork and uses `gh auth login`.
   - Ask the user to sign in on Windows to each AI CLI they use (for example `claude auth login`, `codex login`, `gh auth login`, interactive `agy`, or OpenCode provider setup) and configure Git/SSH on Windows if needed.
   - Confirm the shell where `alpacawork setup` will run has those Windows AI CLIs on `PATH` (or note any explicit Windows executable path `C:\...` to set in `agents.<name>.command`).
3. Choose Windows locations and check disk space:
   - Confirm with the user:
     - Working data folder (default: `%USERPROFILE%\alpacawork`). Must be on a local NTFS drive, NOT a UNC path (`\\...`), NOT a mapped network drive, NOT inside OneDrive or any cloud-synced folder, NOT a symlink or junction, and currently absent or empty.
     - Backup data folder (separate from the working copy, e.g. `%USERPROFILE%\alpacawork-wsl2-backup-<YYYYMMDD>`, also on a local non-synced NTFS drive).
     - Windows path for each project `cwd` from Phase 1. For `/mnt/<drive>/...`, verify `<DRIVE>:\...` exists. For Linux-only repos (`/home/...`), prepare the target Windows directory (clone or copy) and verify it is NOT inside the alpacawork working data folder.
   - Verify free disk space on the target NTFS drive is comfortably larger than 2x the WSL2 data folder size plus any repos being copied out of WSL2.
4. Create and lock down the Windows data directories before copying:
   - Create both the working data folder and the backup folder as real directories owned by the current Windows user (not junctions or symlinks).
   - Get the current user's SID with `whoami /user`.
   - Restrict both folders to the current user and `SYSTEM` (`S-1-5-18`, which works on all Windows display languages) with inheritance removed:
     icacls "<working-folder>" /inheritance:r /grant:r "*<SID>:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
     icacls "<backup-folder>" /inheritance:r /grant:r "*<SID>:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
5. Phase 2 check:
   - Windows `node -v` >= 24.16.0 and Windows `alpacawork --version` >= 0.2.0.
   - Required AI CLIs are installed on Windows and signed in (or ready to verify after setup).
   - Both folders exist on local non-synced NTFS, have no `ReparsePoint` attribute, and `Get-Acl -LiteralPath "<folder>"` / `icacls "<folder>"` confirms owner is the current user and only the current user and `SYSTEM` have access (no `Users`, `Everyone`, or `Authenticated Users`).
   - If any check fails, stop and fix it before touching WSL2.

---

## Phase 3: Stop WSL2 cleanly and copy data

Run WSL2 commands via `wsl.exe -d <distro> -u <user> -- bash -lc '...'` using the Linux `alpacawork` binary verified in Phase 1 (never `/mnt/...`).

1. Freeze and stop WSL2 alpacawork:
   - Ask the user not to send new requests to the old WSL2 server until migration finishes.
   - Check `alpacawork run list` and `GET <wsl-url>/api/runtime/preflight` in WSL2. Confirm `unfinishedRuns`, `contractUsers`, and `runtimeUsers` are all empty and `unpublishedStops` is `0`. If anything is still active or unimported, wait for it to finish or ask the user whether to stop it before continuing.
   - Re-check `<releases>/switch.json` (if `<workspace>/.alpacawork/release-location.json` exists): confirm `phase` is terminal (`committed`, `aborted`, or `recovered`). If not, stop.
   - Stop the server and disable its systemd user unit before accessing `\\wsl$` (disabling it prevents WSL from auto-starting the server again during copy, while leaving the unit file intact for rollback):
     alpacawork stop
     systemctl --user disable --now <service-name>
   - Confirm stopped: `alpacawork status` reports stopped, `systemctl --user is-active <service-name>` is `inactive`, and no process holds `<workspace>/.alpacawork/alpacawork.sqlite` or `<workspace>/.alpacawork/host.sqlite` open (`pgrep -af alpacawork`, plus `fuser` or `lsof` if installed).
   - Check for `-wal`, `-shm`, or `-journal` files next to `.alpacawork/alpacawork.sqlite` and `.alpacawork/host.sqlite`. If any remain after clean shutdown, keep each DB together with its companion files as one point-in-time set when copying (do not drop `-wal`).
2. Scan WSL2 data folder for Windows path issues before copying:
   - Check `<workspace>` in WSL2 for:
     - Case-only filename collisions (paths that differ only in letter case)
     - Windows reserved names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`), trailing spaces/dots, or characters `< > : " | ? *`
     - Symlinks (especially links pointing to Linux paths or outside `<workspace>`)
   - If any are found, stop and report them to the user before copying.
3. Copy to Backup first, then to Working copy (without transferring POSIX ACLs):
   - Copy from `\\wsl$\<distro><wsl-workspace-path>` (or `\\wsl.localhost\<distro><wsl-workspace-path>`) into `<backup-folder>` with `robocopy`:
     robocopy "\\wsl$\<distro><wsl-workspace-path>" "<backup-folder>" /E /COPY:DAT /DCOPY:DAT /XJ /R:2 /W:2
     (Remember: `robocopy` exit codes 0 through 7 indicate success; 8 or higher indicates failure.)
   - Copy from `<backup-folder>` into `<working-folder>` with the same flags so `<backup-folder>` stays untouched:
     robocopy "<backup-folder>" "<working-folder>" /E /COPY:DAT /DCOPY:DAT /XJ /R:2 /W:2
   - If the user asked in Phase 1 to keep raw AI transcripts for reading, copy them now to a separate reference folder on Windows.
4. Verify the copy:
   - Compare total file counts across WSL2 source, `<backup-folder>`, and `<working-folder>`.
   - Compare SHA-256 hashes of `config.yaml`, `.alpacawork/alpacawork.sqlite`, `.alpacawork/host.sqlite` (if present), and any copied `-wal` files across all three locations.
   - Check SQLite integrity on a temporary throwaway copy (or read-only on `<working-folder>`, never modifying `<backup-folder>`):
     - `PRAGMA integrity_check;` returns `ok`
     - `PRAGMA foreign_key_check;` returns no rows
     - `SELECT id FROM workspace_identity WHERE singleton = 1;` matches the Phase 1 `workspaceIdentity` UUID.
   - Verify NTFS DACLs on `<working-folder>`, `<working-folder>\.alpacawork\alpacawork.sqlite`, and `<working-folder>\.alpacawork\run-credential.key` (if present): owner is current user and no `Users`, `Everyone`, or `Authenticated Users` entries exist.
   - If any verification fails, stop (WSL2 original is intact and untouched).
5. Prepare `<working-folder>` ONLY (never edit `<backup-folder>` or WSL2):
   - Remove the two WSL2-specific installation pointers from `<working-folder>\.alpacawork\`:
     - Delete `release-location.json` (if present; leaving it blocks initial `setup` on Windows).
     - Delete `connection.json` (if present; leaving it makes `setup` probe the old URL).
   - If stale workspace-level lock files (`writer.lock`, `lock`, or legacy `alpacawork.sqlite.lock`) exist directly under `<working-folder>\.alpacawork\`, remove only those after confirming no process is using the folder. Do NOT remove per-Run `manager.lock` files under `.alpacawork\runs\`.
   - Keep `execution-identity.json`, `restore-identity.json` (if present), `local-stops/`, `runs/`, `coordinator/`, `file-stage-*`, `file-tomb-*`, `personal-settings.json`, `coordinator-read.json`, `first-run.json`, `notice-state.json`, and `snippets.json`.
   - Inspect `<working-folder>\config.yaml` before first startup:
     - Confirm no pending `file_operations` exist for `config.yaml`.
     - For every `agents.<name>.command` that holds a Linux path (starts with `/`): leaving it blocks fallback to `PATH` and can fail Windows config validation. Either remove that `command` line (recommended when the Windows CLI is on `PATH`) or replace it with the verified absolute Windows executable path (`C:\...`).
     - Check `options.start`, `options.resume`, `params`, `voice`, and `jev` for Linux-specific paths or shell scripts; update for Windows or ask the user. Save `config.yaml` in UTF-8 without BOM.
   - If the user had `${XDG_CONFIG_HOME:-~/.config}/alpacawork/env` on WSL2 and needs variables on Windows, recreate `%USERPROFILE%\.config\alpacawork\env` (or `%XDG_CONFIG_HOME%\alpacawork\env` if `XDG_CONFIG_HOME` is set) with Windows-appropriate values (have the user write any API keys or secrets directly into that file instead of pasting them in chat), and apply the same private DACL (`icacls "<env-file>" /inheritance:r /grant:r "*<SID>:F" "*S-1-5-18:F"`), because alpacawork refuses to read a non-private `env` file. If you create or edit `env` after `setup` starts the server, run `alpacawork restart` so the server loads it.
   - Phase 3 check: `release-location.json` and `connection.json` are absent from `<working-folder>\.alpacawork\`, still present in `<backup-folder>`, and `<working-folder>\config.yaml` has no stale Linux `agents.<name>.command` paths.

---

## Phase 4: Set up alpacawork 0.2.0 on Windows and configure

1. Run Windows `setup` against the working copy:
   - Decide flags from Phase 1:
     - If keeping the previous port (for example, to match an existing Windows Tailscale Serve target), verify the port is free on Windows and pass `--port <port>`.
     - Pass `--public-host <host>` if `publicHost` was configured, and `--mcp on` if remote MCP was enabled (never use Tailscale Funnel; add `--confirm-private-tailnet` only after verifying the port is private on the tailnet).
   - Run:
     alpacawork setup --workspace "<working-folder>" --no-open --yes
     (adding `--port`, `--public-host`, or `--mcp` if applicable).
   - Check:
     - `setup` completes without error, shows `<working-folder>` was accepted as an existing workspace (not newly initialized), and prints the local URL (`http://127.0.0.1:<port>`).
     - `alpacawork status` reports running, and `alpacawork workspace url` returns `"status":"serving"`.
     - `%USERPROFILE%\.config\alpacawork\installation.json` has `workspace` equal to `<working-folder>` and `workspaceIdentity` equal to the exact UUID from Phase 1.
     - `GET http://127.0.0.1:<port>/api/identity` returns `root` matching `<working-folder>`.
     - If `setup` fails, do not delete `<backup-folder>` or WSL2 data; read the setup log path printed in the error and the Task Scheduler service log under `%USERPROFILE%\.config\alpacawork\services\`, diagnose, or roll back (Phase 5).
2. Restore skills on Windows:
   - If the user had bundled add-on skills (such as `alpacawork-betterquality` or `alpacawork-modelpickoptimizer`) in WSL2, run `alpacawork skills update` (and install any optional add-on skills as needed).
   - Copy any user-created skills from WSL2 `~/.agents/skills/` to `%USERPROFILE%\.agents\skills\`, and create matching links in `%USERPROFILE%\.claude\skills\` if Claude Code is used. If Antigravity (`agy`) is used, add `%USERPROFILE%\.agents\skills` to `%USERPROFILE%\.gemini\config\skills.json` (alpacawork does not create links there).
3. Verify AI agents, executables, and MCP on Windows:
   - Run `alpacawork config inspect`. Confirm every enabled agent shows a valid Windows executable, version, and ready/signed-in status.
   - To set or verify a specific Windows executable path (`C:\...`), test with `alpacawork config inspect --adapter <adapter> --command "<C:\...\exe>"`, then save via `alpacawork config get` and `alpacawork config set --agents ... --config ... --expected-config-hash ...` (do not hand-edit `config.yaml` while the server is running).
   - Check MCP configs on Windows (`%USERPROFILE%\.claude.json`, project `.mcp.json`, Codex `config.toml`, etc.) for any WSL paths or missing credentials. Note that org-managed settings live in `%ProgramFiles%\ClaudeCode` (Claude) and `%ProgramData%\OpenAI\Codex\requirements.toml` (Codex).
4. Update project `cwd` values on Windows:
   - For each active project from Phase 1 that had a `cwd` (and any archived project the user wants ready to restore):
     - Confirm the target Windows directory exists and is not inside `<working-folder>`.
     - Read its current hash with `alpacawork task get --task <project-ID>` and run:
       alpacawork task update --task <project-ID> --cwd "<C:\path\to\repo>" --expected-task-hash <hash>
     - Preserve projects that intentionally had `""` (inheritance disabled) or no `cwd` (inherited from parent).
   - Check: re-read each updated project with `alpacawork task get --task <project-ID>` and verify `cwd` is the Windows path.
5. Update clients, remote access, notifications, telemetry, and targeted references:
   - Run `alpacawork server show` on Windows; ensure no stale `ALPACAWORK_SERVER` env var or `client.json` points to the old WSL2 URL (`alpacawork server unset` or `alpacawork server set <url>` if needed).
   - Tailscale Serve: if used, run `tailscale serve status` on Windows. Confirm it forwards HTTPS to the Windows server's `http://127.0.0.1:<port>` (update with `tailscale serve --bg --https=443 http://127.0.0.1:<port>` and `alpacawork setup --yes --public-host <host>` if port or host changed, or set it up on Windows if it previously ran only inside WSL2). Update any other PCs' `alpacawork server set` or MCP client URLs if the URL changed.
   - Push notifications: if the browser/phone URL changed, tell the user to re-enable notifications in Settings -> Notifications on each device.
   - Telemetry: confirm the user's preference on Windows (`alpacawork telemetry status` / `off` or Settings).
   - Targeted path review (no bulk replace): inspect snippets (`alpacawork snippet list` / `snippet get`) and active project policies or active task notes for old WSL paths or URLs; update only the active items the user wants updated (`snippet set`, `task update`).
   - Phase 4 check: `alpacawork config inspect` shows required agents ready, all active projects point to real Windows `cwd` paths, and `alpacawork server show` points to the Windows server.

---

## Phase 5: Verify native Windows before deleting anything on WSL2

Do NOT delete anything on WSL2 until all applicable checks below pass while WSL2 alpacawork remains stopped.

1. Data and UI check:
   - Confirm `GET /api/identity` `root` is `<working-folder>` and `installation.json` `workspaceIdentity` matches WSL2's original UUID.
   - Spot-check tasks, history, attachments, snippets, and project `cwd` values, and have the user open the Windows URL in their browser to confirm the UI looks right.
2. Live Run check (new conversation):
   - Start a fresh conversation on Windows (never try to resume a WSL2 conversation): run a small read-only verification Run using a new task or `alpacawork task request --new-conversation`, and verify logs, result delivery, and Run stop all work cleanly. Remind the user to use the UI reset button to start a fresh coordinator conversation when they next use the coordinator chat.
3. Service and connectivity check:
   - Restart the Windows server (`alpacawork restart`) and verify `alpacawork status` and `alpacawork workspace url` return `serving`.
   - Ask the user to verify auto-start after signing out and back in (or rebooting Windows) before deleting WSL2 — if they prefer to test reboot later, keep WSL2 and `<backup-folder>` intact until they do.
   - If using Tailscale / phone access / remote MCP / notifications, verify they reach the Windows server while WSL2 alpacawork is stopped.
4. Rollback (if verification fails and cannot be fixed cleanly):
   - Stop the Windows server (`alpacawork stop`).
   - Never copy the migrated Windows SQLite database back to WSL2 (0.1.15 rejects newer migration history).
   - In WSL2, re-enable and start the original service:
     systemctl --user enable --now <service-name>
     Verify `alpacawork status` in WSL2 reports running.
   - Restore Tailscale Serve and any client URLs to the WSL2 server if changed.
   - If any new writes were made on Windows before rolling back, keep `<working-folder>` preserved separately so the user can reconcile the diff. Report the failure and stop.

---

## Phase 6: Remove WSL2 installation and clean up (only after explicit user confirmation)

1. Ask for explicit confirmation:
   - Summarize what passed in Phase 5.
   - List each removal candidate with its exact path/command and ask the user to confirm each one explicitly (do not run any removal until they reply yes):
     a. WSL2 alpacawork installation (`alpacawork uninstall` inside WSL2 — removes systemd auto-start, releases, `~/.config/alpacawork`, state dir, managed skills including any local edits, and skill links; keeps the WSL2 data folder), followed by `npm uninstall -g alpacawork` inside WSL2.
     b. WSL2 old data folder at exact Linux path `<wsl-workspace-path>` (confirm explicitly it is inside the Linux filesystem, NOT under `/mnt/`, NOT `$HOME` itself, and does not contain shared Windows files).
     c. Optional: Windows backup folder `<backup-folder>` (recommend keeping it for a few days unless the user explicitly wants it deleted now).
     d. ONLY if the user explicitly asks to remove the entire WSL2 Linux distribution: `wsl --unregister <distro>` (clearly state this permanently deletes every file, repository, and tool in `<distro>`, not just alpacawork).
2. Run only what the user confirmed, in order:
   - In WSL2 (`wsl.exe -d <distro> -u <user> -- bash -lc '...'`, verifying `command -v alpacawork` is the Linux binary, not `/mnt/...`):
     1. Run `alpacawork uninstall --yes` (after user confirmation; review the printed list to verify it kept the data folder and removed the service, releases, config, state, and managed skills).
     2. Only after step 1 succeeds, run `npm uninstall -g alpacawork` in WSL2. Verify no Linux `alpacawork` binary remains (ignoring any Windows binary on `/mnt/...`).
     3. Only if the user confirmed (b): re-verify `<wsl-workspace-path>` is not `/mnt/...`, not `$HOME`, and not a symlink to Windows, then run `rm -rf -- "<wsl-workspace-path>"` and confirm it is gone.
     4. If WSL2 had its own Tailscale Serve rule that is no longer needed, remove it inside WSL2 only after confirming Windows Tailscale Serve works.
   - On Windows:
     - Only if the user explicitly confirmed (c), remove `<backup-folder>`.
     - Only if the user explicitly asked for and confirmed (d), run `wsl --unregister <distro>` and confirm with `wsl -l -q`.
3. Final check and report:
   - Run `alpacawork status` and `alpacawork workspace url` on Windows and confirm `"status":"serving"`.
   - Give the user a concise final summary: Windows URL, Windows data folder path, whether `<backup-folder>` is kept or removed, what was removed on WSL2, and any follow-up reminders (such as updating browser bookmarks/app shortcut or resetting the coordinator chat on first use).
```
