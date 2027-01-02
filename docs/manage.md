# Reopen, stop and update

## Open the screen again

The screen's URL (in the form `http://127.0.0.1:43127/`) stays the same after you close the browser or restart the PC. Bookmark it.

If you forgot the URL, run `alpacawork open` in a terminal and the screen opens in your browser. Where a browser can't be opened, such as on a PC you connect to over SSH, it prints the URL and how to open it.

## On Windows

Windows needs alpacawork 0.2.0 or later. Install alpacawork, Node.js and the AI agents on Windows itself. WSL is not used.

- Use a terminal that was not opened as administrator.
- Put the data folder on a local NTFS drive, outside synced folders such as OneDrive. The default, `alpacawork` in your user folder, is fine unless that whole folder is synced.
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

How to uninstall depends on how you installed alpacawork on this PC.

### If you use the desktop app

1. In the app, press **Uninstall…** under **Settings → General → Other**. It is also in the app's menu. On Windows, you can start from **Settings → Apps → Installed apps** too.
2. Choose whether to also delete your tasks, conversations, and the files the AI made, then press **Uninstall**. They are kept unless you choose to delete them, and your earlier tasks are there when you install again. Deleting them can't be undone.

This removes the app, its settings, and the server the app installed. If the app only connects to another PC, that PC isn't affected.

- If an AI is working, you can stop the work and uninstall, or cancel.
- If you moved the app to the Trash on a Mac, or removed it with `apt` on Linux, your browser opens within about a minute and asks whether to uninstall the server too.
- If you installed the server from Claude Code, Codex or a terminal, the server stays. Remove it as described next.

### If you installed it from Claude Code, Codex or a terminal

1. Run this in a terminal. When the list of what will be removed appears, press Enter. To delete your tasks and conversations too, add `--delete-data`.

   ```sh
   alpacawork uninstall
   ```

2. When you see "alpacawork was removed from this PC" (with `--delete-data`, "alpacawork and its data were removed from this PC"), run this. If you run it earlier, you may not be able to run `alpacawork uninstall` again.

   ```sh
   npm uninstall -g alpacawork
   ```

While an AI is working, `alpacawork uninstall` stops without removing anything. Wait for the work to finish or [stop it](guide.md#put-on-hold-or-stop). You can also ask Claude Code or Codex started in a terminal, "Uninstall alpacawork."

### If you can't uninstall from the app

If the app is already gone but the server is still there, install the app again and uninstall from it. If uninstalling keeps failing, remove it from a terminal. If the app is still there, remove it first: on a Mac, move `alpacawork.app` in the Applications folder to the Trash; on Linux, run `sudo apt remove alpacawork-desktop`; on Windows, use **Installed apps**.

Then run this. When the list of what will be removed appears, press Enter. To delete your tasks and conversations too, add `--delete-data`.

```sh
export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
alpacawork uninstall --desktop-app
```

On Windows, run this in PowerShell instead.

```powershell
$env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
alpacawork.cmd uninstall --desktop-app
```

If `alpacawork` is not found or not recognized, the installation stopped before alpacawork was installed. Run this instead.

```sh
rm -r ~/.alpacawork/desktop-node ~/.alpacawork/desktop
```

On Windows, run this in PowerShell instead.

```powershell
Remove-Item -Recurse "$env:USERPROFILE\.alpacawork\desktop-node", "$env:USERPROFILE\.alpacawork\desktop"
```

### Browser and PC app tools

If you ticked "Let the AI operate a browser" or "Let the AI operate PC apps" in setup or Settings and don't need them either, remove them as described in [Remove](browser-and-desktop.md#remove). They stay because agents outside alpacawork can use them too. If a line fails because `npm` is not found or not recognized, skip it.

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
