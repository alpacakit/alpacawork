# Move alpacawork from WSL2 to Windows

This guide is for people using alpacawork 0.1.x in WSL2 who want to move to native Windows (0.2.0 or later). Nothing in WSL2 is deleted until you choose to remove it later, so your WSL2 installation stays untouched as your backup. If Windows does not work for you, start WSL2 again by running `alpacawork start` inside WSL2.

## 1. Install on Windows

Install alpacawork 0.2.0 (or later) fresh on native Windows (not inside WSL2), the same way as a first install: follow [1. Install](getting-started.md#1-install).

## 2. Bring data from WSL2 (optional)

If you want to start fresh on Windows, skip this step. Otherwise, you can bring over any combination of:

- **Tasks, history, and files** — your whole WSL2 data folder (there is no per-task export).
- **Settings** — your agent settings and limits from WSL2, when you are not moving tasks.
- **Skills you made** — your own skill folders from WSL2.
- **Project repositories** — guidance on moving WSL2-only repositories and pointing Windows projects to them.

Open an AI CLI on native Windows (outside alpacawork, such as Claude Code or Codex in PowerShell or Windows Terminal) and paste the prompt below. The AI will ask which kinds of data you want and move only those, one kind at a time.

```text
Help me move selected data from my WSL2 alpacawork installation to my native Windows alpacawork installation.

Rules:
- Talk to me in my language.
- If running inside an alpacawork Run (`ALPACAWORK_RUN` is set), stop and tell me to run this from an AI CLI on Windows outside alpacawork instead.
- Do not delete anything in WSL2.
- Never print secrets or API keys.
- First ask which of the four kinds of data below I want to bring over (I can pick any subset), then handle them one kind at a time.

1. Tasks, history, and files (the whole WSL2 data folder)
   - Explain that tasks, history, and files live in one SQLite database plus files with no per-task export, so the whole data folder moves together.
   - Find the WSL2 data folder (`workspace` in `${XDG_CONFIG_HOME:-~/.config}/alpacawork/installation.json` inside WSL2, or `~/alpacawork` by default).
   - Stop the WSL2 server inside WSL2 with `alpacawork stop` so the copy is consistent (this deletes nothing; wait for any active Runs to finish first).
   - Copy the folder from `\\wsl$\<distro>\...` to a new, empty local folder on Windows (non-synced NTFS drive, separate from the fresh Windows data folder). Skip symlinks during the copy (do not stop on them, as real data folders often contain many under `node_modules`) and list any skipped symlinks for me.
   - Clean up the copied folder only (never edit WSL2):
     - Remove `.alpacawork/release-location.json`, `.alpacawork/connection.json`, and stale workspace locks (`.alpacawork/writer.lock`, `.alpacawork/lock`, `.alpacawork/alpacawork.sqlite.lock`, `.alpacawork/host.sqlite.lock`) if present. Leave `.alpacawork/runs/` untouched.
     - In `config.yaml`, remove any Linux absolute `agents.<name>.command` (`/...`) values (or replace them with the Windows executable path), or Windows will refuse the entire agents setting.
   - Switch Windows to the copied folder (an existing installation cannot change its data folder in place):
     - If Windows already has an installation registered, confirm with me and run `alpacawork uninstall` on Windows (add `--yes` if non-interactive). This removes the fresh registration, config directory, and managed skills while keeping data folders, user-made skills, and the `alpacawork` command.
     - Run `alpacawork setup --workspace "<copied-folder>"` (add `--yes` if non-interactive). Setup itself refuses unfinished Runs and unsupported database shapes; if it stops, report the reason instead of working around it.
     - Run `alpacawork skills update` if bundled add-on skills are needed.

2. Settings (when tasks are not moved)
   - Read `agents`, `limits`, `aiStack`, and `coordinatorAiStack` from the WSL2 `config.yaml`.
   - Remove or replace any Linux absolute `agents.<name>.command` (`/...`) values.
   - Apply them to the Windows installation with `alpacawork config get` and `alpacawork config set` (check `alpacawork config set -h` for the required hash and flags).

3. Skills I made
   - Find user-made skill folders under `~/.agents/skills` and `~/.claude/skills` in WSL2 (exclude `.alpacawork/` and managed skills listed in `~/.agents/skills/.alpacawork/installed.json` and their links).
   - Copy them to `%USERPROFILE%\.agents\skills` and `%USERPROFILE%\.claude\skills` on Windows. Ask before overwriting any existing folder.

4. Project repositories that live only in WSL2
   - Advise me to push them from WSL2 and clone them on Windows, or copy them to a local Windows folder myself.
   - Once each repository is on Windows, list projects with `alpacawork task list --kind project`, read `task.hash` with `alpacawork task get --task <project>`, and update the folder with `alpacawork task update --task <project> --cwd "<windows-path>" --expected-task-hash <hash>`.
```

## 3. Remove the WSL2 installation (later)

Leave WSL2 as it is until you have used alpacawork on Windows for a while and everything looks right.

When you are ready to remove the old installation, run these two commands inside WSL2 in order (wait for the first to finish before running the second):

```sh
alpacawork uninstall
npm uninstall -g alpacawork
```

Once you are sure Windows has everything you need, delete the old WSL2 data folder (by default `~/alpacawork`).

Deleting any repositories still in WSL2, or removing the WSL2 distribution itself with `wsl --unregister <distro>` (which erases everything else in that distribution), is up to you.
