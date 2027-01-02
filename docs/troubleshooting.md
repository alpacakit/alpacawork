# Troubleshooting

If the screen opens, the quickest way is to ask the AI in the input box ("Why isn't the booking form task moving?"). The AI can read the steps for fixing things.

Don't delete the data folder (`~/alpacawork`) or record files yourself to start over.

## A task stopped

A task under "Needs attention" has an AI run that stopped. Open it to see the reason under the title.

- "Failed": Press "Continue with the same AI", "Continue with another AI" or "Stop". If you want it done differently, write that in the input box and send it instead of pressing a button. If the model was busy, press "Continue with the same AI" after a while; if it hit a usage limit, press it after the limit resets. To go on without waiting, press "Continue with another AI", add which AI to use to the line it puts in the input box, and send it. When the task shows a time it continues automatically, you don't need to press anything. Without one, it doesn't restart by itself when the limit resets.
- "Limit hit": The automatic back-and-forth between AIs reached its set number of times (20 at first). If it's fine to go on, press "Continue".
- Reasons with no button ("Receipt unconfirmed", "No launch profile" and so on): Read the message shown, and give an instruction in the input box, such as "Continue." What they mean is in [Why a task stopped](reference.md#why-a-task-stopped).

## You sent it, but nothing happens

The sending status appears above the input box. Press it to open the conversation with the coordinator.

- "Sending…", "Queued", "Working on it…" and so on: Wait.
- "Not sent (reason)": Read the reason, fix it, and send again.
- "Could not confirm whether it arrived.": Open the conversation and press "Send again" or "Cancel".
- "Did not receive a reply": Press "Send again". Attachments aren't sent again, so for a request that had attachments, write it again and send. If it was a usage limit, wait for the limit to reset, or choose a different model, then send.
- "Could not start the coordinator.": See "AI agents can't be used" below.

## Not sure whether a task is moving

- If the time on an "In progress" row keeps going up, the AI is working.
- "Last output is old": It hasn't necessarily stopped. Wait a while, and if nothing changes, ask in the input box.
- "Queued" on a row: The limit on how many run at once has been reached, and it is waiting for a free slot.
- "Waits for T12" on a row: It is waiting for T12 to finish. If T12 has stopped, deal with T12 first.

## The PC restarted or went to sleep

When you log in to the PC, alpacawork starts by itself, and your tasks are as you left them. Work that was going on before the restart stops. For a task that moved to "Needs attention", open it and press "Continue with the same AI". It doesn't restart by itself.

No work gets done while the PC is asleep. A laptop stops when you close the lid.

## The screen doesn't open

If you see "This site can't be reached", alpacawork isn't running. Start it, then reload the page.

- Run `alpacawork start` in a terminal. If you installed alpacawork with the desktop app, see [Stop and start](manage.md#stop-and-start) first.

If you forgot the URL, see [Open the screen again](manage.md#open-the-screen-again).

`http://127.0.0.1:...` can't be opened from other devices. Use the `https://` URL from [Use it from your phone](remote.md#use-it-from-your-phone) or from [On a PC you connect to over SSH](manage.md#on-a-pc-you-connect-to-over-ssh).

If it stopped starting after you updated Node.js, run `alpacawork setup` and press Enter.

## "Offline" or a similar message appears

- "You are offline" or "Waiting for alpacawork to respond.": Check that alpacawork is running ("The screen doesn't open" above). It comes back by itself once connected.
- "alpacawork's version has changed.": Press "Reload".
- "This PC is under heavy load": Press "View" to see what is heavy, and lower how many run at once.

## AI agents can't be used

Their state appears under "Settings → Agents".

- "Not signed in": In a terminal on the PC where alpacawork runs, run the sign-in command. Do the same when a task has stopped with "Not signed in".

  | AI agent | Command |
  | --- | --- |
  | Claude Code | `claude auth login` |
  | Codex | `codex login` |
  | GitHub Copilot | `gh auth login` |
  | Antigravity | `agy login` |
  | Grok Build | `grok login` |
  | pi | Start `pi`, and enter `/login` |

- "Executable not found": Install the AI if you haven't. After installing it, close the settings and open "Settings" → "Agents" again: alpacawork finds it without a restart. If the message is still there, set where the AI is.

  1. In a terminal, run a command like `command -v claude`, and note the location it prints. In PowerShell on Windows, run `(Get-Command claude -CommandType Application | Select-Object -First 1).Source` instead. Replace `claude` with the command name of the AI you use (`codex` for Codex, `agy` for Antigravity). If nothing is found, look where the AI's installer put it. The installer of Claude Code uses `~/.local/bin/claude` (`%USERPROFILE%\.local\bin\claude.exe` on Windows).
  2. Press the project name at the top left of the screen → "Settings" → "Agents", and open that AI's row.
  3. Under "Launch settings", in "Executable", enter the location you noted under "Other location", and press "Save".

- "No agents are enabled": Turn on the agents to use.

After fixing it, use "Continue with the same AI" to move the tasks that had stopped.

## The install stops

Fix the cause shown, and run the same command again; it carries on from where it stopped.

- `requires Node >=24.16.0`: Install Node.js 24.24 or later, then run it.
- `command not found`, or PowerShell says the command is not recognized: Open the terminal again. If you installed alpacawork with the desktop app, see [Stop and start](manage.md#stop-and-start).
- An error saying it can't write, or `does not run as root`: Run it without `sudo`, with a Node.js installed through nvm or similar.
- `User service manager is unavailable`: On Linux, log in to the PC again as the user who uses alpacawork, then run it. Logging in with `su` or `sudo` is not enough.

For any other message, paste the text as it is to an AI and ask for help.

## What to give an AI when you ask for help

Start Claude Code or Codex in a terminal, call the alpacawork skill (`/alpacawork` or `$alpacawork`), then give it:

- The message exactly as it appeared, and the task number (such as T12)
- What you did just before it happened
- The output of `alpacawork workspace url`

Report bugs in [Issues](https://github.com/alpacakit/alpacawork/issues). Don't write security vulnerabilities in an Issue; report them following [SECURITY.md](https://github.com/alpacakit/alpacawork/blob/main/SECURITY.md).
