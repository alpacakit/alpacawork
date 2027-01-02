# Reopen, stop, update and uninstall

How to look after alpacawork once it is installed: opening its screen, stopping it, updating it, uninstalling it, and backing up your data.

## Open the screen again

The screen's URL (in the form `http://127.0.0.1:43127/`) stays the same after you close the browser or restart the PC. Bookmark it.

If you forgot the URL, run `alpacawork open` in a terminal and the screen opens in your browser. Where a browser can't be opened, such as on a PC you connect to over SSH, it prints the URL and how to open it.

## On Windows

Windows needs alpacawork 0.2.0 or later. Install alpacawork, Node.js and the AI agents on Windows itself. WSL is not used.

- Use a terminal that was not opened as administrator.
- Put the data folder on a local NTFS drive, outside synced folders such as OneDrive. The default, `alpacawork` in your user folder, is fine.
- alpacawork cannot be installed on a PC whose whole user folder is synced, even with the data folder elsewhere.
- If PowerShell says running scripts is disabled, type `npm.cmd` for `npm` and `alpacawork.cmd` for `alpacawork`.
- alpacawork runs only while you are signed in to Windows. It keeps running while the screen is locked, and stops when you sign out.

In these guides, `~` is your user folder (`%USERPROFILE%`).

## On a PC you connect to over SSH

That PC's URL can't be opened in the browser at hand. Ask the AI on that PC, "Make alpacawork usable from other devices." Then open the `https://` URL it gives you.

## Stop and start

alpacawork starts by itself when you log in to the PC. To control it yourself, run these in a terminal.

| To | Command |
| --- | --- |
| Stop it | `alpacawork stop` |
| Start it after stopping | `alpacawork start` |
| Restart it | `alpacawork restart` |
| See whether it's running | `alpacawork status` |

If you installed alpacawork with **Run AI on this PC** in the desktop app, run this first in the same terminal. Without it, `alpacawork` is not found.

```sh
export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
```

On Windows, run this in PowerShell and use `alpacawork.cmd` in place of `alpacawork`.

```powershell
$env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
```

Stopping the server doesn't stop AI work in progress. To stop the work, [stop](guide.md#put-on-hold-or-stop) the task.

## Update

When a new version is out, a mark appears on the menu icon beside the project name at the top left and on "Settings" inside the menu. Open "Settings", press "Update", and press "Update" again on the confirmation screen. When it finishes and "Reload" appears, press it.

- AIs at work carry on without stopping. You can't go back to the earlier version.
- For a version that shows "Copy the stop instruction" instead of "Update", install it after the AIs at work have stopped. Send the copied instruction in the input box, update once the AIs have stopped, then ask "Resume the work you paused."
- If the update gets stuck, press the button in the message shown at the top of Settings ("Retry", "Continue" and so on). If it is still stuck, ask an AI for help.

Without the screen, run `alpacawork deploy npm:alpacawork`. `npm install -g alpacawork` alone doesn't update the alpacawork that is running.

## Uninstall

How you uninstall depends on how alpacawork was installed.

- If you started from the app, [uninstall from the app](#uninstall-from-the-app).
- If it was installed from Claude Code, Codex or a terminal, [uninstall from a terminal](#uninstall-on-a-pc-set-up-from-a-terminal).

### Uninstall from the app

1. In the app, press **Uninstall…** under **Settings → General → Other**. On Windows, you can start from **Settings → Apps → Installed apps** too.
2. If you don't need your tasks and conversations either, tick **Also delete tasks, conversations, and files the AI made**. Deleting them can't be undone.
3. Press **Uninstall**. If an AI is working, choose whether to stop the work and go on, or cancel.

| Item | After uninstalling |
|---|---|
| The app, its settings, and alpacawork's background program (the server) | Removed |
| Tasks, conversations, and files the AI made (the data folder) | Deleted only if you ticked the box. If you keep them, you can pick up where you left off when you install again. If you no longer need them later, move the folder to the Trash. The confirmation shows where it is; unless you changed it, it is the `alpacawork` folder in your home folder |
| Files outside the data folder, such as your own folders the AI worked in | Kept |
| Claude Code and other AI agents, and the tools that operate a browser or PC apps | Kept. If you installed the tools, you can [remove them separately](browser-and-desktop.md#remove) |

- If the confirmation says that alpacawork's background program stays on this PC, that program was installed separately from the app. After removing the app, [uninstall it from a terminal](#uninstall-on-a-pc-set-up-from-a-terminal).
- If the app was only used to connect to another PC, that PC isn't affected.

### If you removed only the app first

If you moved the app to the Trash on a Mac, or removed it with `apt` on Linux, these stay: alpacawork's background program, its settings, and your tasks, conversations, and files the AI made. Within about a minute your browser opens and asks whether to uninstall the rest too.

**When you are asked**

1. If you don't need your tasks and conversations either, tick **Also delete tasks, conversations, and files the AI made**. Otherwise they are kept.
2. Press **Uninstall**. If an AI is working, choose whether to stop the work and go on, or go back.
3. After "alpacawork has stopped" appears, the rest is removed automatically, usually within a few seconds. It is finished when your home folder has no `.alpacawork` folder. That folder is hidden: press Command + Shift + period on a Mac, or usually Ctrl + H on Linux, to see it.
4. If `.alpacawork` is still there after a minute, [install the app again](../README.md#desktop-app) and uninstall from it.

**If you weren't asked, or closed the page without answering**

1. Restart the PC. Your browser opens and you are asked again.
2. If you still aren't asked, install the app again and uninstall from it.

**If you chose "Don't uninstall" and want to remove it later**

Install the app again and uninstall from it.

### If you see "Couldn't finish uninstalling"

When the app's window shows this, go through these steps in order. If you already pressed **Remove only the app**, do only step 3.

1. Press **Try again** in that window.
2. If the same message comes back, restart the PC and uninstall from the app again.
3. If that doesn't work, quit the app and run these two lines in a terminal. The first makes the `alpacawork` command that came with the app available, and the second uninstalls. On a Mac, Terminal is in the Utilities folder inside the Applications folder. To delete your tasks, conversations, and files the AI made too, add `--delete-data` to the end of the second line.

   ```sh
   export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
   alpacawork uninstall --delete-app-leftovers
   ```

   On Windows, open PowerShell from the Start menu and run these two lines instead.

   ```powershell
   $env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
   alpacawork.cmd uninstall --delete-app-leftovers
   ```

   - When the list of what will be removed appears, press Enter to remove it, or press `Ctrl-C` to cancel.
   - While an AI is working, this stops without removing anything. Wait for the work to finish, or add `--stop-agents` to the end of the second line to stop the work and uninstall.
   - If it says that `alpacawork` is not found or not recognized, the server isn't installed. Go on to the next step, then delete the `.alpacawork` folder in your home folder. The `alpacawork` folder without the leading dot is your data folder.
4. When you see "alpacawork was removed from this PC" (if you deleted your data too, "alpacawork and its data were removed from this PC"), remove the app. If **Remove only the app** already removed it, you are done.
   - Mac: move `alpacawork.app` in the Applications folder to the Trash.
   - Linux: run `sudo apt remove alpacawork-desktop`.
   - Windows: remove it from **Settings → Apps → Installed apps**.

If it stops while deleting the data folder, uninstall without the box ticked or without `--delete-data`, then move that folder to the Trash yourself.

If you still can't uninstall it, report it in [Issues](https://github.com/alpacakit/alpacawork/issues) with the text you saw. From the app's window, include the end of the log that **View error log** opens.

### Uninstall on a PC set up from a terminal

If the server was installed from Claude Code, Codex or a terminal, uninstall it from a terminal.

1. If an AI is working, wait for the work to finish or [stop it](guide.md#put-on-hold-or-stop). While it is working, the next step stops without removing anything.
2. Run this in a terminal. To delete your tasks, conversations, and files the AI made (the data folder) too, add `--delete-data` to the end.

   ```sh
   alpacawork uninstall
   ```

   It lists what will be removed and what is kept, with where each is. Press Enter to remove it, or press `Ctrl-C` to cancel.
3. When you see "alpacawork was removed from this PC" (if you deleted your data too, "alpacawork and its data were removed from this PC"), run this. If you run it before you see that, you may not be able to repeat step 2.

   ```sh
   npm uninstall -g alpacawork
   ```

You can also ask Claude Code or Codex started in a terminal, "Uninstall alpacawork."

## Back up your data

1. Check that nothing is under "In progress" in the task list.
2. Run `alpacawork stop` in a terminal ([Stop and start](#stop-and-start)).
3. Copy the whole data folder into a new folder. If you chose another folder at setup, put its location in place of the one in the command.

   - Mac and Linux: `cp -a ~/alpacawork "<destination>"`
   - Windows (PowerShell): `robocopy "$env:USERPROFILE\alpacawork" "<destination>" /E`

4. Check that the copy has the same files, then run `alpacawork start`.

## Where your data is, and what is sent out

Tasks, conversations and the files the AI made are in the data folder on your PC (`~/alpacawork` at first). Secrets the AI read may be left there, so don't give this folder to anyone. When a task's values (its goal, conclusion, notes and the like) are rewritten or cleared, the earlier values stay there too, so the task can be read as it was at a past time. Don't write passwords or keys in them: clearing a value doesn't remove its earlier versions.

The contents of tasks and conversations are not sent to the developer. What goes out is the following.

- Instructions to the AI and what the AI reads: to your AI's provider (the same as when you use Claude Code and the like on their own)
- Checking for and getting new versions: to npm
- Notifications (the task's number and title): through the browser's notification service, encrypted
- Usage data: only if you chose to send it ([Usage data](telemetry.md))
