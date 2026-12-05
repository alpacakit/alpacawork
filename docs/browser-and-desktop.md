# Let the AI use a browser and desktop apps

On its own, alpacawork's AI does not operate a browser or desktop apps. With the two skills below, the AI can read pages and app screens, click and type. Use them when you want the AI to check the screens it built by itself, or to do work on a site or in an app for you.

| Skill | What it does | Where it comes from |
|---|---|---|
| agent-browser | Opens pages in a browser, reads them, clicks, types and takes screenshots | [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser) (npm: [agent-browser](https://www.npmjs.com/package/agent-browser)) |
| agent-desktop | Reads the screens of the apps on your PC, clicks and types | [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop) (npm: [agent-desktop](https://www.npmjs.com/package/agent-desktop)) |

Both are published by Vercel Labs under Apache-2.0. They are not part of alpacawork.

## Install

Tick them in the third step of the setup screen and press "Install (number) skills", or press "Install" later in Settings → Recommended skills. In setup, neither is ticked at first.

Installing does the following, in order.

1. Installs the command: `npm install --global agent-browser` (or `agent-desktop`)
2. For agent-browser only, downloads the browser it uses (Chrome for Testing) into `~/.agent-browser/browsers`: `agent-browser install`
3. Places the skill in `~/.agents/skills`, linked from `~/.claude/skills` when Claude Code is present

The screen shows "Installed" once both the skill and the command are there. "Update" in Settings → Recommended skills also brings the command up to date.

To install them in a terminal:

```sh
npm install --global agent-browser
agent-browser install
npx skills add vercel-labs/agent-browser -g

npm install --global agent-desktop
npx skills add https://github.com/vercel-labs/agent-desktop --skill agent-desktop -g
```

## Before you use them

- **agent-desktop on a Mac:** it needs the "Accessibility" permission in "System Settings → Privacy & Security", and "Screen Recording" as well to take screenshots. The permission goes to the app that started agent-desktop, so instead of a terminal, ask in alpacawork's input box, "Show the agent-desktop permission guide", and grant it as the guide that opens says.
- **agent-desktop on Linux:** it works only while you are logged in to the desktop. If `supported_surfaces` in `agent-desktop status` is empty, it cannot read app screens.
- **When agent-browser's browser does not start on Linux:** `agent-browser install --with-deps` also installs the system libraries the browser needs (it uses sudo). `agent-browser doctor` shows the cause.
- They have not been tried on Windows (WSL2).

## Cautions

- alpacawork's AI acts without asking for permission while it runs. Write what it must not do in a browser or an app (buying, sending, deleting and the like) in the [project policy](projects.md#project-policy).
- agent-browser opens a browser separate from your usual Chrome, without your usual logins. But if you ask the AI to use a Chrome profile (`--profile`), it can get into every site that profile is logged in to.
- agent-desktop reads what the apps on your screen show. Private content on the screen can be sent to your AI's provider and stay in the task's files.
- Screenshots and what was read stay in the task's files and the conversation records.

## Remove

Uninstalling alpacawork does not remove these two. Run the following in a terminal.

```sh
npm uninstall --global agent-browser agent-desktop
rm -rf ~/.agents/skills/agent-browser ~/.agents/skills/agent-desktop
rm -f ~/.claude/skills/agent-browser ~/.claude/skills/agent-desktop
rm -rf ~/.agent-browser ~/.agent-desktop   # the downloaded browser, and the settings and state the tools left
```

If you granted Accessibility or Screen Recording on a Mac, remove it from each list in System Settings.
