# Move alpacawork from WSL2 to Windows

This guide is for people using alpacawork 0.1.x in WSL2 who want to move to native Windows (0.2.0 or later).
The move has three parts: install on Windows (section 1), paste one prompt into an AI CLI on Windows and answer its questions (section 2), and remove WSL2 later (section 3). If you have repositories that exist only in WSL2, you also clone or copy them to Windows yourself.
Moving tasks needs one copy of your data folder and one new `alpacawork setup` on Windows (you do not reinstall Windows). The AI asks before it removes anything from your Windows installation, and its clean-up touches only the copied folder.
Copy time depends on your data folder (the folder with your tasks, history, and files; `~/alpacawork` by default). Check its size in WSL2 with `du -sh <data folder>` (for example, `du -sh ~/alpacawork`). Windows needs free space at least the size of the data folder.
Nothing in WSL2 is deleted until section 3, so your WSL2 copy stays as a backup until then.

## If Windows does not work (until section 3)

1. If alpacawork is installed on Windows, run `alpacawork uninstall` there (it asks you to confirm). It removes auto-start and the Windows config folder (including `env`), and keeps your Windows data folder. If it refuses because Runs are active, wait for them to finish and run it again.
2. Run `alpacawork start` inside WSL2.

Tasks and history you created on Windows after the copy are not copied back to WSL2.
Once your tasks are on Windows, never run both servers at the same time; they keep separate data and would start the same scheduled work twice.
To use Windows again later, first run `alpacawork stop` inside WSL2, then run `alpacawork setup --workspace "<your Windows data folder>"`. Tasks you created in WSL2 after the copy are not in the Windows folder. The `uninstall` in step 1 removed your Windows `env` file; to get your API keys back, paste the prompt in section 2 again and pick only "Environment file".

## 1. Install on Windows

Install alpacawork 0.2.0 (or later) fresh on native Windows (not inside WSL2; you do not need to stop WSL2 first): follow [1. Install](getting-started.md#1-install).
This gives you the `alpacawork` command on Windows. If you plan to move tasks in section 2, do not create tasks here first. Moving tasks removes this install's setup record, auto-start, and config folder (`%USERPROFILE%\.config\alpacawork`), while keeping data folders and the `alpacawork` command.
Agent CLIs (Claude Code, Codex and others) and their sign-ins are not moved; install and sign in on Windows as the install guide says. If your Runs push to a remote, also set up git sign-in on Windows (an SSH key or `gh auth login`).

## 2. Bring your data from WSL2 (skip it to start fresh)

If you want to start fresh on Windows, skip this section. Otherwise, you can bring over any subset of:

- **Tasks, history, and files** — your whole WSL2 data folder (there is no per-task export).
- **Settings** — your agent settings and limits from WSL2. Moving tasks also brings your settings, so you do not need to pick this when moving tasks.
- **Environment file** — API keys and other variables from `~/.config/alpacawork/env` in WSL2.
- **Skills you made** — your own skill folders from WSL2.
- **Project folders** — each project stores the folder of its repository. When you move tasks, the AI updates every project to a Windows folder anyway (no Run can start before this), so you do not need to pick this separately.

Repositories under `/mnt/c/...` are already on Windows, so do not copy them; give the AI their Windows path. Before you open the AI CLI, put any repository that exists only in WSL2 onto Windows:

1. For each repository that has a remote, commit and push uncommitted changes and unpushed branches first; otherwise they do not reach Windows. Files that git does not track or ignores (for example `.env`) are not cloned either; copy them yourself.
2. For each repository that has a remote, clone it on Windows.
3. If a repository has no remote, copy the whole folder (`.git` included) with File Explorer from `\\wsl$\<distro>\home\<you>\...` (find `<distro>` with `wsl -l -v` in PowerShell) to a local Windows folder. A linked worktree folder (its `.git` is a file) cannot be copied this way; copy its main repository folder (whose `.git` is a folder) instead, and check out the branch there.
4. In each copied repository, run `git status` to catch dropped or changed files.

To bring your data over:

1. Open an AI CLI on native Windows, outside alpacawork (Claude Code or Codex in PowerShell or Windows Terminal).
2. Paste the prompt below.
3. Answer which kinds of data to move. If you move tasks, you do not need to pick Settings or Project folders. If unsure, pick tasks, environment file, and skills.
4. If you move tasks, wait for active WSL2 Runs to finish.
5. If the AI reports a WSL2 Run waiting for review, accept or send it back in the WSL2 screen.
6. If you move tasks, answer where to copy the data folder (the AI suggests `C:\alpacawork`).
7. If the AI lists files it could not copy, decide with it which to copy under a changed name (the WSL2 original is not renamed) and which to leave.
8. If you move tasks, confirm before the AI runs `alpacawork uninstall` on Windows.
9. When the AI asks, open the alpacawork screen and check that your past tasks and history appear.
10. If you move tasks, tell the AI each project's Windows folder when it asks. Runs in those projects cannot start before this.

```text
Help me move selected data from my WSL2 alpacawork installation to my native Windows alpacawork installation.

Rules:
- Talk to me in my language.
- If running inside an alpacawork Run (`ALPACAWORK_RUN` is set), stop and tell me to run this from an AI CLI on Windows outside alpacawork instead.
- Do not delete anything in WSL2.
- Never print secrets or API keys.
- Run WSL2 commands through a login shell so `alpacawork` is on PATH, e.g. `wsl.exe -d <distro> -- bash -lc '<command>'`.
- First ask which of the five kinds of data below I want to bring over (I can pick any subset), then handle them one kind at a time in order.
- When all chosen kinds are done, run `alpacawork status` inside WSL2. If it is running, run `alpacawork stop` and tell me.

1. Tasks, history, and files (the whole WSL2 data folder)
   Explain that tasks, history, and files live in one SQLite database plus files with no per-task export, so the whole data folder moves together. Follow these steps in order:
   a. Stop WSL2:
      - Find the WSL2 data folder (`workspace` in `${XDG_CONFIG_HOME:-~/.config}/alpacawork/installation.json` inside WSL2, or `~/alpacawork` by default).
      - Run `alpacawork run list` inside WSL2 and make sure it lists no Run (`stop` does not stop active Runs). Wait for queued or running Runs to finish. For a Run in `needs_review`, ask me to accept or send it back in the WSL2 screen, because it does not finish by itself and Windows setup refuses it. Then run `alpacawork stop` inside WSL2 (deletes nothing).
      - Tell me that the stopped WSL2 server starts again whenever WSL starts, so until I remove WSL2 I should check `alpacawork status` each time I open a WSL2 terminal and run `alpacawork stop` if it is running, and never use WSL2 and Windows at the same time.
   b. Copy the folder:
      - Ask me which empty folder on a local Windows drive to copy into, and suggest one such as `C:\alpacawork` (not OneDrive or another synced folder, and different from the data folder of the alpacawork you just installed on Windows).
      - Just before copying, run `alpacawork status` inside WSL2 to confirm the server is stopped; if it is running, stop it again.
      - Copy from `\\wsl$\<distro>\...` into that empty Windows folder, keeping the `-wal` and `-shm` files next to each `.sqlite` file together with it (do not delete them).
      - Skip symbolic links during the copy without stopping, and list both skipped symbolic links and any files that could not be copied to Windows (names with `:`, trailing dots, or paths over 260 characters); never drop anything silently. Explain each skipped item and whether it matters (per-Run home links to `~/.codex` are safe to ignore). For a file that matters, propose copying it under a changed name into the Windows copy only (never rename it in WSL2), and tell me the old and new names.
   c. Clean up the copied folder only (never edit WSL2):
      - Remove `.alpacawork/release-location.json`, `.alpacawork/connection.json`, and old lock files left behind from WSL2 (`.alpacawork/writer.lock`, `.alpacawork/lock`, `.alpacawork/alpacawork.sqlite.lock`, `.alpacawork/host.sqlite.lock`) if present. Leave `.alpacawork/runs/` untouched.
      - In `config.yaml`, remove any Linux absolute `agents.<name>.command` (`/...`) values (or replace them with the Windows executable path), or Windows will refuse the entire agents setting.
   d. Switch Windows to the copied folder (an existing installation cannot change its data folder in place):
      - Before running `alpacawork uninstall` on Windows, check whether the Windows alpacawork config directory holds an `env` or `client.json` I added after the fresh install. If so, tell me, put them back into the new config directory after setup, and apply the same permission restriction as in item 3 to `env`.
      - Confirm with me, then run `alpacawork uninstall` on Windows (add `--yes` if non-interactive). This removes the install record, auto-start task, config directory, and the skills alpacawork installed itself, while keeping data folders, skills I made, and the `alpacawork` command.
      - Run `alpacawork setup --workspace "<copied-folder>"` (add `--yes` if non-interactive). Setup itself refuses unfinished Runs and unsupported database shapes. If it refuses because of unfinished Runs, start WSL2 again (`alpacawork start`), let running Runs finish, and ask me to review any Run in `needs_review`. Then stop WSL2, copy again into a new, empty folder, and repeat steps c and d with that folder (`alpacawork uninstall` is no longer needed if Windows reports nothing to remove). For any other refusal, report the reason instead of working around it.
      - If I used bundled add-on skills such as `alpacawork-betterquality`, run `alpacawork skills update` so they are installed again.
   e. Check and fix project folders:
      - Confirm the server is running with `alpacawork status`, then ask me to open the screen (`alpacawork open`) and check that my past tasks and history appear.
      - Every project's folder still points at a Linux path, so Runs cannot start until it is updated. Even if I did not pick item 5 ("Project folders"), run its project-folder update step below for each project. Tell me which projects have no Windows folder yet.

2. Settings (when tasks are not moved)
   - First check that the agents' commands exist on Windows (for example with `alpacawork config inspect`).
   - Read `agents`, `limits`, `aiStack`, and `coordinatorAiStack` from the WSL2 `config.yaml`, and remove or replace any Linux absolute `agents.<name>.command` (`/...`) values.
   - Apply them to Windows with `alpacawork config get` and `alpacawork config set` (check `alpacawork config set -h` for the required hash and flags).

3. Environment file
   - If `${XDG_CONFIG_HOME:-~/.config}/alpacawork/env` exists in WSL2, list only the variable names (never the values), skipping reserved names alpacawork ignores (`HOME`, `PATH`, `NODE_OPTIONS`, `NODE_PATH`, and names starting with `XDG_` or `ALPACAWORK_` except `ALPACAWORK_TELEMETRY_DISABLED`), and ask which to bring.
   - Write the chosen entries to the Windows `env` file in the Windows alpacawork config directory (`%USERPROFILE%\.config\alpacawork\env`, or under `XDG_CONFIG_HOME` if set).
   - Restrict the file to my user account and Windows (`SYSTEM`), e.g. in PowerShell: `icacls "<env file>" /inheritance:r /grant:r "$(whoami):F" "*S-1-5-18:F"` (`*S-1-5-18` is SYSTEM on any Windows language; `%USERNAME%` is not expanded in PowerShell). The file must be owned by my user account, so create it from a normal, non-elevated shell.
   - Run `alpacawork restart`. Then check `GET <url>/api/environment-file` (using the URL from `alpacawork status`) to confirm `"state": "read"` and that `skipped` is empty. If `state` is `owner` or `permissions`, fix the file and run `alpacawork restart` again.

4. Skills I made
   - Find skill folders I made under `~/.agents/skills` and `~/.claude/skills` in WSL2 (exclude `.alpacawork/`, the skills alpacawork installs itself listed in `~/.agents/skills/.alpacawork/installed.json`, and their links) and copy them to `%USERPROFILE%\.agents\skills` and `%USERPROFILE%\.claude\skills` on Windows. Ask before overwriting any existing folder.

5. Project folders (when moving tasks; includes repositories that exist only in WSL2)
   - My repositories are already on Windows, or I will put them there before we update the project folders. Once each project's folder is on Windows, list projects with `alpacawork task list --kind project` and read `task.hash` with `alpacawork task get --task <project>`. Ask me for the Windows folder of each project, wait for my answer, then run `alpacawork task update --task <project> --cwd "<windows-path>" --expected-task-hash <hash>`.
```

## 3. Remove the WSL2 installation (later)

Leave WSL2 as it is until you have used alpacawork on Windows and confirmed all of these:

- Past tasks and history appear on Windows (if you moved them).
- Your own skills work on Windows (if you moved them, start a Run that uses one).
- Your API keys are loaded on Windows (only if you moved your environment file): open the URL from `alpacawork status` in a browser, add `/api/environment-file` right after the port number, and confirm `"state": "read"` and an empty `skipped`. If either check fails, paste the prompt in section 2 again, pick only "Environment file", and ask the AI to fix it.
- A Run completes in a project you use.

Until you remove WSL2, the WSL2 server starts again whenever WSL starts. Each time you open a WSL2 terminal, check `alpacawork status` there and run `alpacawork stop` if it is running.
Anything you did not move to Windows is lost in the steps below. The `alpacawork uninstall` step removes `~/.config/alpacawork` (`env` with API keys and `client.json`). The `rm -rf` step removes everything in the data folder (tasks, history, files, and `config.yaml` settings). Your own skills and repositories are not touched.

Run these steps inside WSL2:

1. Note your data folder path; it is called `<path>` below. It is `~/alpacawork` unless you chose another folder at setup (shown as `workspace` in `~/.config/alpacawork/installation.json`).
2. Run `alpacawork uninstall` (it asks you to confirm). This removes the setup record and `~/.config/alpacawork` (including any `env` file with API keys). After this, `alpacawork start` no longer works in WSL2, while your data folder stays until step 5.
3. When step 2 has finished, run `npm uninstall -g alpacawork`.
4. Run `ls -a <path>` and confirm that `<path>/.alpacawork` exists, so you do not delete the wrong folder. If it is missing, stop and check the path from step 1; do not run step 5.
5. Run `rm -rf <path>` (for example, `rm -rf ~/alpacawork`).

Deleting repositories that remain in WSL2 is up to you. After you no longer need anything in WSL2, you can remove the distribution itself in PowerShell on Windows: run `wsl -l -v` to find its name, then run `wsl --unregister <distro>` (this erases everything in that distribution).
