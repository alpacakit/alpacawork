# Fit it to your work

How to set up projects, the policy and the AIs to use. The AI changes any of the settings here if you ask in the input box (except signing in to the AIs and setting API keys, which you do yourself).

## Use it with an existing repository

Make the repository's folder the project's "Working folder". You don't need to move anything. The AI reads the folder's `AGENTS.md` and `CLAUDE.md` as usual.

To change it later: press the project name at the top left → "Settings" → "Projects" → the project → "Choose" under "Working folder" → "Save" (when that project is selected, you can also press the gear on its row in the menu).

The AI changes files without asking for confirmation. If you commit before you start, you can tell the AI's changes apart and undo them.

## Add projects

Make one project per repository. Press the project name at the top left → "New project", enter a name and a working folder, and press "Create".

Each project has a "Summary", one sentence on what the project is for. The AI reads it to choose the project for a request that does not say which one, and every AI working in the project is given it. While the summary is empty, the AI writes it itself when it next puts a request in the project. You can change it in the project's settings.

To put a project inside another, choose that project under "Parent project" in the project's settings and press "Save". The project then uses the policy and settings of the one it is in. To take it out again, choose "Top level (no parent)".

You can archive a project you no longer use from the bottom of the project's settings.

## Project policy

In "Project policy" in the project's settings, write in plain sentences what the AI may decide on its own, what it should ask you first, and what it must not do. It reaches every AI in that project.

What you want in every project goes in "Global policy" at the top of "Settings → Policy". The same tab lists the policies of all your projects, so you can read and edit them side by side. Where the two conflict, the AI follows the project policy. For a project inside another, the inner project's policy comes first.

It serves basically the same purpose as `AGENTS.md`. Write in the policy the instructions you want the AI to read only when it works through alpacawork.

```text
How to work: For changes to how it looks, show me a sample and ask before building
Leave to the AI: How to proceed, testing and cleanup; decide without asking and report
Don't: Push to GitHub or publish without my approval
```

The policy is an agreement with the AI, not something a mechanism enforces. To limit what the AI can reach at all, use a separate PC or OS user for the work.

## AIs to use

| AI agent | What it needs |
| --- | --- |
| Claude Code | A sign-in through its CLI, or an [API key](#pass-an-api-key) |
| Codex | A sign-in through its CLI (`codex login`) |
| GitHub Copilot | A GitHub CLI sign-in (`gh auth login`). The agent itself is bundled |
| Antigravity (`agy`) | A sign-in (`agy login`) |
| Grok Build, pi | A sign-in or an [API key](#pass-an-api-key) |
| OpenCode (`opencode`) | An [OpenCode 2](https://opencode.ai/docs/) provider configured on the server machine |

alpacawork runs the official Antigravity CLI in headless mode, which Google allows under the [Antigravity terms](https://antigravity.google/terms/). Gemini 4 Hydrogen works on the free plan. Check [Google’s model list](https://antigravity.google/docs/models) for plans that include Gemini 4 Neon.

To let Antigravity discover the alpacawork skill, add the absolute path to `~/.agents/skills` to the `entries` in `~/.gemini/config/skills.json`. See [Google’s skill discovery example](https://antigravity.google/docs/customization-discovery?tab=cli#share-customizations-across-projects).

Turn on the AIs to use under "Settings → Agents", and press "Save". When "Default for owners and members" under "Settings → Model assignment" already names models, only those are used, so add a model of the new AI there too. To split work between AIs, write it in the policy ("Codex for implementation, Claude Code for review").

Start OpenCode 2 on the server machine and use `/connect` if your provider requires sign-in. OpenCode uses its configured model unless you choose a `provider/model` in alpacawork. Add `#variant` to select a model variant. OpenCode follows its [tool permissions](https://opencode.ai/docs/permissions/) and declines requests for approval during a run.

After connecting OpenCode Go, open Settings → Agents, open the `opencode` row, add both models below with "Add a model", and save. Then open Settings → Model assignment, add the matching model to each of these, and save.

- Default for owners and members: `opencode-go/glm-5.3#high`
- Coordinator: `opencode-go/glm-5.3-flash#low`

To use OpenCode only when the other AIs are unavailable, keep it below them. When the OpenCode Go usage limit is reached, the OpenCode run fails and the work is not passed on to the next AI. You can add the OpenCode profile and model options in `config.yaml`. Set the order and the model for each role in Settings. [OpenCode Go config example](opencode-go.yaml)

With pi, you can also create an agent that runs on a local model.

Your current AI plans and settings are used as they are. Usage is billed under those plans.

## Choose a model

Beside the input box's send button you see the model the coordinator uses (for example `opus(low)`). Press it, then the gear, to open "Coordinator" in "Settings → Model assignment", where you choose that AI and the ones to use next when it is unavailable. On the same screen, choose the models for tasks and their order in "Default for owners and members". To use other models for one kind of work, set them under "Models by kind of work". To use another model for one piece of work, name it in your request or in the policy ("Do this work with opus"). A conversation that moved to the next AI because of a usage limit or capacity goes on with that AI. To go back to the first AI, press "Clear conversation" or change that row in the settings.

Which models and option values are available is configured under "Settings → Agents". For AIs that choose models from a list (Claude Code, Codex, Antigravity, and Grok Build), open the AI's row, turn on the models you want to use in the "Models" list, choose the "Preselected model", then press "Save" (press "Refresh" to fetch the latest list). To write the list by hand, press "Duplicate and edit": a confirmation opens, and pressing "Duplicate and edit" there creates a custom copy you can edit by hand while keeping the original AI updating from the list. For AIs where you enter models freely (GitHub Copilot, pi, OpenCode, and custom AIs), write a model name in "Add a model", press "Add", then press "Save".

## Pass an API key

Don't write keys in the input box or on the screen; write them in a file yourself. This doesn't work for Codex, so sign in to it with `codex login`.

1. Press the project name at the top left of the screen → "Settings" → "General", and check where the file is under "Environment file" in "Other" (usually `~/.config/alpacawork/env`).
2. Run this in a terminal to prepare a file only you can read. If the location in step 1 is different, replace `~/.config/alpacawork` with that folder in all three lines.

   ```sh
   mkdir -p ~/.config/alpacawork
   touch ~/.config/alpacawork/env
   chmod 600 ~/.config/alpacawork/env
   ```

3. Open the file, and write one `NAME=key` per line: `ANTHROPIC_API_KEY=...` for Claude Code, or `XAI_API_KEY=...` for Grok Build.
4. Open the AI's row under "Settings" → "Agents", and check that the name is in "Environment variables to pass" under "Launch settings". If it isn't, add it and press "Save".
5. Restart alpacawork ([Stop and start](manage.md#stop-and-start)). When "Environment file" shows "(number) variables set", the file has been read.

## How many run at once

At first, up to 8 AIs run at the same time. If that uses up too much of your plan's limits, lower "Max concurrent runs" under "Settings → General" → "Advanced options", and press "Save".
