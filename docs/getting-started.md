# Getting started

This takes you from installing alpacawork to asking the AI for one thing and checking the result. It takes about 15 minutes, including the time spent waiting for the AI.

## Before you start

- Your PC needs to run macOS (Apple silicon), Linux (x64, with a systemd user session, which most desktop and server installs have) or Windows (WSL2 with systemd on, the default for Ubuntu). On Windows, read [On Windows](manage.md#on-windows) first.
- Have an AI agent such as Claude Code or Codex ready to use on this PC.
- The AI changes files without asking for confirmation. It runs with your user account's permissions on this PC, so it can reach beyond the folder it works in.

## 1. Install

Paste the text below, unchanged, into Claude Code or Codex on your PC. The AI installs whatever is missing, then installs alpacawork. If it asks for permission to run a command, allow it.

```text
Download the following document, read all of it, and follow its steps to install alpacawork on this PC.
https://raw.githubusercontent.com/alpacakit/alpacawork/main/skills/alpacawork/references/setup.md
```

To install it from your own terminal, install Node.js 24.24 or later, then run these two lines in order and press Enter when asked.

```sh
npm install -g alpacawork
alpacawork setup
```

## 2. Open the screen

When the install finishes, the screen opens in your browser. If it didn't, or you closed it later, ask Claude Code or Codex like this. The AI opens the screen in your browser or tells you its URL.

```text
/alpacawork open the screen
```

In Codex, write `$alpacawork` instead of `/alpacawork`. From a terminal, this command opens it too.

```sh
alpacawork open
```

You can also open the URL setup printed at the end, such as `http://127.0.0.1:43127/`, in your browser.

This URL stays the same even after you restart the PC. Bookmark it. alpacawork starts by itself when you log in to the PC, so you don't need to start it each time.

If you can't open it, see [The screen doesn't open](troubleshooting.md#the-screen-doesnt-open).

## 3. Finish the setup screen

Go through the screen's three steps in order.

1. Choose the screen's language and theme, and press "Next".
2. Check that the AIs you will use are "On", and press "Next". Here you can also choose whether to send usage data to the developers ([what is sent](telemetry.md)).
3. In the next step, keep the selections as they are and press "Install (number) skills". Setup is finished once they are installed. To let the AI use a browser or desktop apps, tick "Let the AI operate a browser" or "Let the AI operate PC apps" too before pressing it ([details](browser-and-desktop.md)).

Before turning on Antigravity, follow the [Antigravity setup](projects.md#ais-to-use) for sign-in and skills.

A project groups your tasks. Setup makes one for trying things out, "Sample Project", so you don't have to decide on anything first. To use an existing repository, press "Create your own project" on the first screen and choose the repository's folder as the working folder. An unused Sample Project then goes away by itself. You can change or delete a project later, and write instructions just for it in its project policy, such as what you don't want the AI to do ([how to write it](projects.md#project-policy)).

## 4. Send a request

When setup is finished, you see "Welcome to alpacawork" and a picture of how a request becomes tasks and moves along. Press "Learn how to use it", and tutorial balloons take you through your first request.

<img src="images/welcome.png" alt="The “Welcome to alpacawork” screen: an empty list on the left, and on the right a three-step picture of how work goes, with the buttons “Learn how to use it” and “Create your own project”" width="560">

Write what you want done in the input box at the bottom of the screen, and send it.

If you are only trying it out, press "Insert the sample request" in the balloon, and send the text it puts in as is. It asks for an HTML page that shows "Hello" in two fonts, and for the AI to then ask you which one is better.

In an existing repository, make your first request one that doesn't change any files.

```text
Read the contents of this folder and sum up what it is for in 3 lines. Don't change any files. Then suggest 3 pieces of work I could ask for next, and ask me which one to go ahead with.
```

Once sent, the start of the reply from the front-desk AI (the coordinator) appears above the input box. Press it to read the whole reply.

<img src="images/input-reply.png" alt="The input box, with the start of the coordinator's reply above it" width="560">

A request you hand over as a job shows up after a moment as a task, with a row under "In progress" in the list. A request that only needs a reply doesn't become a task. If the reply in the repository example has suggestions, send the one you want in the input box, like "Go ahead with 1", and it becomes a task. If you send the repository request first, the demo button goes away; to try the demo later, show the tutorial again (at the end of "5. Check when it's your turn").

While the AI works on a task, you don't need to watch the screen.

## 5. Check when it's your turn

When a question or a report arrives from the AI, the task moves to "Awaiting review". Press the row to open it.

<img src="images/list-waiting.png" alt="The “Awaiting review” heading in the list, with a task row under it" width="336">

- For a question, press one option, and the answer goes into the input box. Send it as is to answer (pressing alone doesn't deliver it). You can also send a different message without choosing an option. Once you answer, the AI carries on, and a report arrives when it is finished.
- For a report, read it, and if it is good, press "Done" (the check mark) at the bottom of the screen. If you want changes or want to ask for more, keep the task open, write it in the input box and send (for the demo, "Insert the sample request" in the balloon puts in "Make one more version so I can compare them.").

<img src="images/action-bar.png" alt="The buttons along the bottom of an open task: “Auto-swipe”, “Change state” and “Done”" width="338">

Once the task moves to "Done", you are finished ("Done" starts collapsed; press the heading to open it). Send your next request from the same input box.

When you mark your first task done, the tutorial ends. At its end, or when you leave it partway, you can choose to keep Sample Project or remove it; a removed one can be restored from settings. To try other ways of using alpacawork, or see the tutorial again, open "How to use" from the menu at the top left.

## What to read next

- [How to use it](guide.md) — everyday use
- [Fit it to your work](projects.md) — how to write the policy, which AIs to use
- [Troubleshooting](troubleshooting.md)
