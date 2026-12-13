# Move alpacawork from WSL2 to Windows

This guide is for people using alpacawork 0.1.x in WSL2 who want to move to native Windows (0.2.0 or later).
The alpacawork server in WSL2 is stopped during the move. If your data folder is large, copying it takes longer.
Nothing in WSL2 is deleted until you choose to remove it in section 3, so your WSL2 copy stays as a backup until then.

If Windows does not work for you, first run `alpacawork stop` on Windows, then run `alpacawork start` inside WSL2 (the two servers must not run at the same time: they keep separate data and would both run your automations).
The WSL2 `alpacawork uninstall` in section 3 also removes `~/.config/alpacawork` (including the `env` file with your API keys), so bring those over first if you need them.

## 1. Install on Windows

Install alpacawork 0.2.0 (or later) fresh on native Windows (not inside WSL2), the same way as a first install: follow [1. Install](getting-started.md#1-install).

## 2. Bring data from WSL2 (optional)

If you want to start fresh on Windows, skip this step. Otherwise, you can bring over any combination of:

- **Tasks, history, and files** — your whole WSL2 data folder (there is no per-task export). Moving tasks removes the Windows installation from step 1 and sets it up again on the copied folder, so nothing made in step 1 is used.
- **Settings** — your agent settings and limits from WSL2, when you are not moving tasks.
- **Environment file** — API keys and other variables from `~/.config/alpacawork/env` in WSL2.
- **Skills you made** — your own skill folders from WSL2.
- **Project repositories** — only if you move tasks and keep repositories inside WSL2; guides you to move them and point each Windows project at its Windows folder.

Open an AI CLI on native Windows (outside alpacawork, such as Claude Code or Codex in PowerShell or Windows Terminal) and paste the prompt below. The AI will ask which kinds of data you want and move only those, one kind at a time.

```text
Help me move selected data from my WSL2 alpacawork installation to my native Windows alpacawork installation.

Rules:
- Talk to me in my language.
- If running inside an alpacawork Run (`ALPACAWORK_RUN` is set), stop and tell me to run this from an AI CLI on Windows outside alpacawork instead.
- Do not delete anything in WSL2.
- Never print secrets or API keys.
- Run WSL2 commands through a login shell so `alpacawork` is on PATH, e.g. `wsl.exe -d <distro> -- bash -lc '<command>'`.
- First ask which of the five kinds of data below I want to bring over (I can pick any subset), then handle them one kind at a time in order.

1. Tasks, history, and files (the whole WSL2 data folder)
   Explain that tasks, history, and files live in one SQLite database plus files with no per-task export, so the whole data folder moves together. Follow these steps in order:
   a. Stop WSL2:
      - Find the WSL2 data folder (`workspace` in `${XDG_CONFIG_HOME:-~/.config}/alpacawork/installation.json` inside WSL2, or `~/alpacawork` by default).
      - Run `alpacawork run list` inside WSL2 to confirm no Run is active (`stop` does not stop active Runs). Wait if any are running, then run `alpacawork stop` inside WSL2 (deletes nothing).
      - Tell me that the stopped WSL2 server starts again whenever WSL starts, so until I remove WSL2 I must run `alpacawork stop` inside WSL2 after each WSL restart and never use WSL2 and Windows at the same time.
   b. Copy the folder:
      - Copy from `\\wsl$\<distro>\...` to a new, empty folder on a local Windows drive such as `C:` (not OneDrive or another synced folder, and separate from the step-1 Windows data folder).
      - Copy the `-wal` and `-shm` files next to each `.sqlite` file together with it, and do not delete them.
      - Skip symbolic links during the copy (do not stop on them; e.g. per-Run home links to `~/.codex`). Report both skipped symbolic links and any files that could not be copied to Windows (names with `:`, trailing dots, or paths over 260 characters), and never drop anything silently.
   c. Clean up the copied folder only (never edit WSL2):
      - Remove `.alpacawork/release-location.json`, `.alpacawork/connection.json`, and old lock files left behind from WSL2 (`.alpacawork/writer.lock`, `.alpacawork/lock`, `.alpacawork/alpacawork.sqlite.lock`, `.alpacawork/host.sqlite.lock`) if present. Leave `.alpacawork/runs/` untouched.
      - In `config.yaml`, remove any Linux absolute `agents.<name>.command` (`/...`) values (or replace them with the Windows executable path), or Windows will refuse the entire agents setting.
   d. Switch Windows to the copied folder (an existing installation cannot change its data folder in place):
      - Before running `alpacawork uninstall` on Windows, check whether the Windows alpacawork config directory holds an `env` or `client.json` I added after the fresh install and tell me, because `uninstall` removes that directory.
      - Confirm with me, then run `alpacawork uninstall` on Windows (add `--yes` if non-interactive). This removes the step-1 install record, auto-start task, config directory, and the skills alpacawork installs itself, while keeping data folders, skills I made, and the `alpacawork` command.
      - Run `alpacawork setup --workspace "<copied-folder>"` (add `--yes` if non-interactive). Setup itself refuses unfinished Runs and unsupported database shapes. If it refuses because of unfinished Runs, start WSL2 again (`alpacawork start`), let those Runs finish, stop WSL2, and copy again; for any other refusal, report the reason instead of working around it.
      - If I used bundled add-on skills such as `alpacawork-betterquality`, run `alpacawork skills update` so they are installed again.
   e. Check and fix project folders:
      - Confirm the server is running with `alpacawork status`, then ask me to open the screen (`alpacawork open`) and check that my past tasks and history appear.
      - Every project's folder still points at a Linux path, so Runs cannot start until it is updated. Run the `task update --cwd` step in item 5 below for each project even if I did not pick repositories, and tell me which projects have no Windows folder yet.

2. Settings (when tasks are not moved)
   - First check that the agents' commands exist on Windows (for example with `alpacawork config inspect`).
   - Read `agents`, `limits`, `aiStack`, and `coordinatorAiStack` from the WSL2 `config.yaml`, and remove or replace any Linux absolute `agents.<name>.command` (`/...`) values.
   - Apply them to Windows with `alpacawork config get` and `alpacawork config set` (check `alpacawork config set -h` for the required hash and flags).

3. Environment file
   - If `${XDG_CONFIG_HOME:-~/.config}/alpacawork/env` exists in WSL2, list only the variable names (never the values) and ask which to bring.
   - Skip reserved names alpacawork ignores (`HOME`, `PATH`, `NODE_OPTIONS`, `NODE_PATH`, and names starting with `XDG_` or `ALPACAWORK_` except `ALPACAWORK_TELEMETRY_DISABLED`).
   - Write the chosen entries to the Windows `env` file in the Windows alpacawork config directory (`%USERPROFILE%\.config\alpacawork\env`, or under `XDG_CONFIG_HOME` if set), restricted so only I (and SYSTEM) can read or write it. Run `alpacawork restart`, then check `GET <url>/api/environment-file` (using the URL from `alpacawork status`) to confirm `"state": "read"`.

4. Skills I made
   - Find skill folders I made under `~/.agents/skills` and `~/.claude/skills` in WSL2 (exclude `.alpacawork/`, the skills alpacawork installs itself listed in `~/.agents/skills/.alpacawork/installed.json`, and their links).
   - Copy them to `%USERPROFILE%\.agents\skills` and `%USERPROFILE%\.claude\skills` on Windows. Ask before overwriting any existing folder.

5. Project repositories that live only in WSL2 (only when moving tasks and you have WSL2-only repositories)
   - Advise me to push them from WSL2 and clone them on Windows, or copy them to a local Windows folder myself.
   - Once each repository is on Windows (or for projects already on a Windows drive), list projects with `alpacawork task list --kind project`, read `task.hash` with `alpacawork task get --task <project>`, and update the folder with `alpacawork task update --task <project> --cwd "<windows-path>" --expected-task-hash <hash>`.
```

## 3. Remove the WSL2 installation (later)

Leave WSL2 as it is until you have used alpacawork on Windows for a while and confirmed all of these:

- Past tasks and history appear on Windows (if you moved them).
- Your own skills work on Windows.
- A Run completes in a project you use.

Until then, WSL2 can start itself when WSL starts; run `alpacawork stop` there when it does.

Before uninstalling, note your WSL2 data folder path (by default `~/alpacawork`, or `workspace` in `~/.config/alpacawork/installation.json`), because `uninstall` removes that record.
It also removes `~/.config/alpacawork` (including any `env` file with API keys), so bring those over first if you need them.
After this step, you can no longer go back to WSL2.

Run these two commands inside WSL2 in order (wait for the first to finish before running the second):

```sh
alpacawork uninstall
npm uninstall -g alpacawork
```

Then delete the old WSL2 data folder inside WSL2 with `rm -rf ~/alpacawork` (or `rm -rf <noted-path>` if you used another path).

Deleting any repositories still in WSL2, or removing the WSL2 distribution itself with `wsl --unregister <distro>` (which erases everything else in that distribution), is up to you.
