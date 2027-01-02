<!--
Use repository-root paths for local files (docs/images/logo.png, LICENSE) so they open on every
branch. Link to the guides in this README with absolute GitHub URLs so the npm copy opens the
rendered guides and their section links. Put pictures in docs/images/. The package omits GIFs
and WebPs from that directory. Write links and pictures as inline Markdown links or as double-quoted src,
srcset or href attributes. Image descriptors in srcset are preserved.
Other forms of relative path are not rewritten for npm.
npm resolves no relative path, so the release rewrites each one in the packaged copy
(apps/backend/src/release/npm-readme.ts): pictures are served from
https://raw.githubusercontent.com/alpacakit/alpacawork/<release-commit>/<path>. A linked file the
package carries opens from https://unpkg.com/alpacawork@<version>/<path>.
Other links open https://github.com/alpacakit/alpacawork/blob/main/<path>.
The setup guide an AI downloads uses a GitHub raw URL so the AI can read the Markdown directly.
GitHub plays a video only from the URL it gives when the file is uploaded on github.com, written on
a line of its own; it drops a <video> tag that points anywhere else. The packaged copy turns that
line into an explicit link to the video. To add a video, attach the file to a pull request comment
(gh pr comment --attach) and write the URL GitHub gives it.
The name at the top is a picture (wordmark.png, wordmark-dark.png for dark pages) so that it shows
larger than a heading can; its alt text carries the name. The app draws the same letters from
apps/web/src/components/ui/wordmark.ts: change them together.
The demo in the introduction uses synthetic data in the real app. It is an animated GIF with
transparent rounded corners (demo-dark.gif). The translated READMEs use demo-dark-<lang>.gif
with localized captions, diagrams, and closing cards.
The diagram at the top is drawn in each README's language (hero.gif, hero-dark.gif for this file;
hero-<lang>.gif, hero-dark-<lang>.gif for the others) and switches with the page theme in a <picture>;
its first and last frames are the finished picture.
README.ja.md, README.zh-CN.md, README.es.md and README.pt-BR.md are translations: keep all five with
the same sections and content, and change them in the same commit. Each links to the guides in its
own language (this file to docs/, the others to docs/ja/, docs/zh-CN/, docs/es/, docs/pt-BR/).
Each guide links back to the install heading of the README in its language (docs/getting-started.md
to README.md#install): keep those headings, or change the links with them.
-->

<p align="center">
  <b>English</b> · <a href="README.ja.md">日本語</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a>
</p>

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/wordmark-dark.png">
    <img src="docs/images/wordmark.png" alt="alpacawork" width="380">
  </picture>
</h1>

<h3 align="center">Run Claude Code, Codex and other supported agents from one chat.</h3>

<p align="center">
  Write a request. AI agents on your machine, such as Claude Code and Codex, split it into tasks and run them in parallel.<br/>
  You answer their questions and check the results. It works from your phone too.
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> ·
  <a href="#desktop-app"><b>Desktop app</b></a> ·
  <a href="https://github.com/alpacakit/alpacawork/blob/main/docs/getting-started.md">Getting started</a> ·
  <a href="https://github.com/alpacakit/alpacawork/blob/main/docs/concept.md">How it works</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/alpacawork"><img alt="npm" src="https://img.shields.io/npm/v/alpacawork?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="A request typed into one input box goes to the coordinator, which adds tasks to three projects (Website, Mobile app, Marketing) and places an AI such as opus · high or gpt-5 · high on each; one task asks a question, you answer, and every task finishes" width="640">
  </picture>
</p>

## What is alpacawork?

alpacawork brings AIs together to get work done. It's a task-based AI orchestration tool that lets you direct the Claude Code and Codex you already use from one chat box.

Ask the AI in that chat, called the coordinator. It checks how the work is going and passes instructions to the AIs that own the tasks. You can leave the work of splitting up tasks and writing detailed instructions to the coordinator.

<p align="center">
  <img src="docs/images/demo-dark.gif" alt="A diagram beside the app shows a single request becoming three options that Claude and Codex work on in parallel. Changes made along the way go through the same chat to the AI that owns the task. When an AI hits its usage limit, another picks up from the task record. A long conversation is compacted automatically, and if it keeps growing, the work continues in a new one. You answer by picking an option, then review the result on your phone and swipe right to finish." width="800">
</p>

### Ask

- Use one chat box for requests and changes, even across [multiple projects](https://github.com/alpacakit/alpacawork/blob/main/docs/projects.md#add-projects).
- [Say how the work should run](https://github.com/alpacakit/alpacawork/blob/main/docs/concept.md#say-how-to-work-in-words), for example, “Make three proposals with different models.”
- Use your existing login, `CLAUDE.md`, skills, and MCP. [Copilot and pi work too](https://github.com/alpacakit/alpacawork/blob/main/docs/projects.md#ais-to-use).
- With two more skills, the AI can [use a browser and desktop apps](https://github.com/alpacakit/alpacawork/blob/main/docs/browser-and-desktop.md), for example to check the screens it built.

### Progress

- Work moves by [task](https://github.com/alpacakit/alpacawork/blob/main/docs/concept.md#work-moves-by-task-not-by-conversation). Its history and results stay when you switch AIs or chats.
- If an error or usage limit stops work, [switch AIs and pick up where it left off](https://github.com/alpacakit/alpacawork/blob/main/docs/guide.md#tasks-that-stopped).
- As a chat goes on, [accuracy drops](https://arxiv.org/abs/2505.06120). The AI decides whether to compact it or start a fresh chat.

### Review

- When the AI needs your decision, it [asks with options and a recommendation](https://github.com/alpacakit/alpacawork/blob/main/docs/guide.md#answer-a-question).
- Questions and [reports](https://github.com/alpacakit/alpacawork/blob/main/docs/guide.md#check-a-report) can include screenshots or recordings to help you decide.
- Ask, answer questions, and check results from your [phone](https://github.com/alpacakit/alpacawork/blob/main/docs/remote.md#use-it-from-your-phone). [Swipe](https://github.com/alpacakit/alpacawork/blob/main/docs/guide.md#on-a-phone) to answer or finish reviewing.

## Install

To install the desktop app instead, go to [Desktop app](#desktop-app).

Paste the following text into Claude Code or Codex on your PC. The AI installs alpacawork and tells you the URL of the setup screen, which usually opens in your browser too.

```text
Download the guide below, read all of it, and follow it to install alpacawork on this PC.
https://raw.githubusercontent.com/alpacakit/alpacawork/main/skills/alpacawork/references/setup.md
```

To install with commands, install [Node.js](https://nodejs.org/en/download) 24.24 or later, then run these two lines in a terminal, in order. Setup lists what it will set up and starts when you press Enter. On Windows, read [On Windows](https://github.com/alpacakit/alpacawork/blob/main/docs/manage.md#on-windows) first.

```sh
npm install -g alpacawork
alpacawork setup
```

It runs on macOS (Apple silicon), Linux (x64) and Windows (x64, alpacawork 0.2.0 or later). After installing, follow [Getting started](https://github.com/alpacakit/alpacawork/blob/main/docs/getting-started.md) to make your first request.

### Desktop app

The desktop app opens alpacawork in its own window. If alpacawork is not on this PC yet, the app installs it for you. It can also connect to alpacawork on another PC.

1. To run the AI on this PC, first install an AI agent such as Claude Code or Codex on it and sign in from its CLI ([what each AI needs](https://github.com/alpacakit/alpacawork/blob/main/docs/projects.md#ais-to-use)). The app installs the Node.js that alpacawork needs.
   - Windows: install the agent on Windows itself, not in WSL. alpacawork cannot be installed on a PC whose whole user folder is synced (by OneDrive, for example). From such a PC, use the app to [run the AI on another PC](https://github.com/alpacakit/alpacawork/blob/main/docs/server.md).
2. Download the file for your PC. The links always give you the newest version.

   Ubuntu or Debian: first delete any earlier file with the same name from your Downloads folder.

   | Your PC | Download |
   |---|---|
   | Mac (Apple silicon) | [alpacawork-mac-arm64.dmg](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-mac-arm64.dmg) |
   | Windows (x64) | [alpacawork-win-x64.exe](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-win-x64.exe) |
   | Ubuntu or Debian (x64) | [alpacawork-linux-amd64.deb](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-linux-amd64.deb) |

3. Install and open it.
   - Mac: open the downloaded file and drag alpacawork onto the Applications folder in the window that appears. Then open alpacawork from the Applications folder.
   - Windows: run the downloaded file. The Windows app is not signed, so Windows may show **Windows protected your PC**. If it does, select **More info** and then **Run anyway**. Then open alpacawork from the Start menu.
   - Ubuntu or Debian: with the file in your Downloads folder, run this in a terminal. Then open alpacawork from the app list.

     ```sh
     sudo apt install "$(xdg-user-dir DOWNLOAD)"/alpacawork-linux-amd64.deb
     ```

4. If alpacawork is not on this PC yet, the app opens with a screen where you choose which PC runs the AI.
   - This PC: choose **Run AI on this PC**. When the setup screen opens, continue from [Finish the setup screen](https://github.com/alpacakit/alpacawork/blob/main/docs/getting-started.md#3-finish-the-setup-screen) in Getting started.
   - Another PC: follow [Run the AI on another PC](https://github.com/alpacakit/alpacawork/blob/main/docs/server.md) to prepare that PC and connect to it.

To remove alpacawork, the app or its settings, see [Uninstall](https://github.com/alpacakit/alpacawork/blob/main/docs/manage.md#uninstall).

### Open the screen

To open the screen in your browser, ask Claude Code or Codex like this (`$alpacawork` in Codex).

```text
/alpacawork open the screen
```

In a terminal, `alpacawork open` also opens it.

## Good to know

- **It is free (MIT License).** AI usage is billed under your existing Claude Code, Codex or other plan.
- **It runs on your PC.** Keep the PC on and set it not to sleep while you use alpacawork.
- **The agents run without stopping to ask for tool approval.** Claude Code uses `bypassPermissions` and Codex uses `danger-full-access`. OpenCode uses its own tool permissions. Its defaults allow many operations without a prompt, and a run declines operations that require approval. You can write what the AI should avoid or ask you about first in the [project policy](https://github.com/alpacakit/alpacawork/blob/main/docs/projects.md#project-policy).
- **Tasks, conversations and result files are kept on your PC.** alpacawork does not send them to any outside server run by its developers. Your instructions to the AI, and what the AI reads, are sent to the AI's provider, just as when you use each AI agent directly ([more on how data is handled](https://github.com/alpacakit/alpacawork/blob/main/docs/manage.md#where-your-data-is-and-what-is-sent-out)).

## Documentation

- [Getting started](https://github.com/alpacakit/alpacawork/blob/main/docs/getting-started.md): install, make one request, and check it
- [Documentation home](https://github.com/alpacakit/alpacawork/blob/main/docs/README.md): every page, including how to use it, settings and troubleshooting
- Please report bugs in [Issues](https://github.com/alpacakit/alpacawork/issues)
- Release announcements are posted on X at [@codemafia0000](https://x.com/codemafia0000)

## License

[MIT License](LICENSE). The alpacawork-betterreport skill bundles [@resvg/resvg-wasm](https://www.npmjs.com/package/@resvg/resvg-wasm) under the [Mozilla Public License 2.0](skills/alpacawork-betterreport/scripts/vendor/resvg-wasm/LICENSE).
