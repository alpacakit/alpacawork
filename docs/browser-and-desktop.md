# Let the AI use a browser and desktop apps

On its own, alpacawork's AI does not operate a browser or desktop apps. With the two skills below, the AI can read pages and app screens, click and type. Use them when you want the AI to check the screens it built by itself, or to do work on a site or in an app for you.

| Skill | What it does | Where it comes from |
|---|---|---|
| agent-browser | Opens pages in a browser, reads them, clicks, types and takes screenshots | [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser) (npm: [agent-browser](https://www.npmjs.com/package/agent-browser)) |
| agent-desktop | Reads the screens of the apps on your PC, clicks and types | [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop) (npm: [agent-desktop](https://www.npmjs.com/package/agent-desktop)) |

Both are published by Vercel Labs under Apache-2.0. They are not part of alpacawork.

## Install

Tick them in the third step of the setup screen and press "Install (number) skills", or press "Install" later in Settings → Recommended skills. In setup, neither is ticked at first.

Installing does the same as running the following in a terminal, in order. The skill is placed in `~/.agents/skills`, linked from `~/.claude/skills` when Claude Code is present.

```sh
npm install --global agent-browser
npx skills add vercel-labs/agent-browser -g

npm install --global agent-desktop
npx skills add https://github.com/vercel-labs/agent-desktop --skill agent-desktop -g
```

A skill counts as installed once both the skill and its command are there. "Update" in Settings → Recommended skills also brings the command up to date. The latest date in Settings is the skill's: when only the command has a new version, run `npm install --global agent-browser` (or `agent-desktop`) in a terminal.

## Before you use them

- **The browser agent-browser uses:** the Chrome already on the PC. Without one, install Chrome. Except on Ubuntu 23.10 and later, you can instead run `agent-browser install` in a terminal to download a browser for it (Chrome for Testing) into `~/.agent-browser/browsers`. A downloaded browser is used before the PC's Chrome, and on Ubuntu 23.10 and later it may not start because of an OS restriction. If the browser does not start, `agent-browser doctor` shows why.
- **agent-desktop on a Mac:** it needs the "Accessibility" permission in "System Settings → Privacy & Security", and "Screen Recording" as well to take screenshots. The permission goes to the app that started agent-desktop, so instead of a terminal, ask in alpacawork's input box, "Show the agent-desktop permission guide", and grant it as the guide that opens says.
- **agent-desktop on Linux:** it works only while you are logged in to the desktop. If `supported_surfaces` in `agent-desktop status` is empty, it cannot read app screens.
- They have not been tried on Windows.

## Ask the AI

Once they are installed, ask as usual. The AI uses a skill when the work needs a browser or an app. To make sure it does, write it in the request, for example "Open it in a browser and check it".

## Cautions

- alpacawork's AI acts without asking for permission while it runs. Write what it must not do in a browser or an app (buying, sending, deleting and the like) in the [project policy](projects.md#project-policy).
- agent-browser opens the PC's Chrome with a separate, empty profile, so it does not use your usual logins. But if you ask the AI to use a Chrome profile (`--profile`), it can get into every site that profile is logged in to.
- agent-desktop reads what the open apps show.
- Screenshots and what was read are sent to your AI's provider and stay in the task's files and the conversation records, private content included.

## Remove

Uninstalling alpacawork does not remove these two. To remove only the skill, open its details in Settings → Recommended skills and select “Remove”. To remove the command as well, run its lines in a terminal.

```sh
# agent-browser
npm uninstall --global agent-browser
rm -rf ~/.agents/skills/agent-browser
rm -f ~/.claude/skills/agent-browser

# agent-desktop
npm uninstall --global agent-desktop
rm -rf ~/.agents/skills/agent-desktop
rm -f ~/.claude/skills/agent-desktop
```

On Windows, run its lines in PowerShell instead. If you installed alpacawork with the desktop app, first run the PowerShell line in [Stop and start](manage.md#stop-and-start). Skip a line that fails because something is not found or not recognized.

```powershell
# agent-browser
npm.cmd uninstall --global agent-browser
(Get-Item "$env:USERPROFILE\.claude\skills\agent-browser").Delete()
Remove-Item -Recurse -Force "$env:USERPROFILE\.agents\skills\agent-browser"

# agent-desktop
npm.cmd uninstall --global agent-desktop
(Get-Item "$env:USERPROFILE\.claude\skills\agent-desktop").Delete()
Remove-Item -Recurse -Force "$env:USERPROFILE\.agents\skills\agent-desktop"
```

To also remove the downloaded browser and the settings and state the command left, run `rm -rf ~/.agent-browser` or `rm -rf ~/.agent-desktop`. On Windows, run `Remove-Item -Recurse -Force "$env:USERPROFILE\.agent-browser"` or `Remove-Item -Recurse -Force "$env:USERPROFILE\.agent-desktop"`.

If you granted Accessibility or Screen Recording on a Mac, remove it from each list in System Settings.
