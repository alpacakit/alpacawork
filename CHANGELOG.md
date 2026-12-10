# Changelog

<!--
How to write a section. The release workflow publishes the section of the tagged version as the
GitHub Release text, and folds the full list of pull requests below it by itself.

- The pull request that changes the version in package.json is titled `Release <version>` (the folded
  list leaves it out) and adds a section at the top of this file, headed `## <version>` with the version
  exactly as in package.json (no "v", no date). `pnpm test:quick` fails while the current version has
  no section.
- Write in English.
- Read the pull requests merged since the previous version tag (titles and descriptions).
- Write for people who use alpacawork and decide whether to update: what they will notice and what
  they must do, in their words, not how it was built.
- Order:
  1. One or two sentences on what this version is about.
  2. An update line, as in the sections below.
  3. `### Check before updating`: only when something needs action (a removed or renamed option,
     a changed default, something to redo). Say what to do.
  4. `### Highlights`: up to five, each led by a short bold phrase.
  5. As needed: `### Setup`, `### Screens`, `### Fixes`, `### Faster`, `### License and security`.
     Leave out a heading with nothing under it.
- One line per change; join related pull requests into one line and cite them as ([#12](<url>)).
- Leave out what nobody using alpacawork notices: tests, comments, internal names, refactors,
  contributor tooling, and the version pull request itself.
- Do not edit a section after its version is released.
-->

## 0.1.15

Questions put to you stand out in History, and an answered question can be opened again to read what was asked and how you answered. Task analysis shows the decisions you made each day and the tasks waiting for you.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.15`. The database schema and Run execution format did not change from 0.1.14, so the update can run while agents are working. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.15` in step 4.

### Highlights
- **Questions in History.** A question waiting for your answer, or one you answered, has a pale orange ground in History while closed. Open an answered question to read its text, its choices as they were offered, and your answer. While an agent keeps working after asking, its question stays above the work card. ([#470](https://github.com/alpacakit/alpacawork/pull/470), [#477](https://github.com/alpacakit/alpacawork/pull/477), [#478](https://github.com/alpacakit/alpacawork/pull/478), [#481](https://github.com/alpacakit/alpacawork/pull/481), [#482](https://github.com/alpacakit/alpacawork/pull/482), [#484](https://github.com/alpacakit/alpacawork/pull/484))
- **Your decisions and waiting tasks in analysis.** Analysis → Tasks shows how many decisions you made each day, how many tasks were waiting for your review or answer, and how long they had been waiting. ([#469](https://github.com/alpacakit/alpacawork/pull/469))
- **Wasted tokens in analysis.** Analysis → AI usage shows the tokens spent on tasks that were stopped, are awaiting review or are on hold, and their share of each day's tokens. ([#471](https://github.com/alpacakit/alpacawork/pull/471))
- **A larger coordinator conversation.** On a tall window, the coordinator conversation opens at three quarters of its room, and the restore button returns it to a size that is clearly smaller. Dragging its edges to resize it is smooth. ([#476](https://github.com/alpacakit/alpacawork/pull/476), [#485](https://github.com/alpacakit/alpacawork/pull/485))
- **Agents follow your project's rules more closely.** The coordinator applies the project policy's model rules when it places a task's owner, and links each exchange about a task to that task's History. When you point out a fault in a result, the owner also fixes or adds the check that should have caught it, and owners look for reusable checks again when the kind of work changes. ([#448](https://github.com/alpacakit/alpacawork/pull/448), [#475](https://github.com/alpacakit/alpacawork/pull/475), [#487](https://github.com/alpacakit/alpacawork/pull/487), [#494](https://github.com/alpacakit/alpacawork/pull/494))

### Screens
- The analysis line of AI environment changes keeps its place when you switch periods and is easier to read. ([#479](https://github.com/alpacakit/alpacawork/pull/479))
- After you send from the input with a task's History open, the new work is always brought to the top of the reader. ([#472](https://github.com/alpacakit/alpacawork/pull/472))

### Fixes
- Links and buttons in History rows take clicks reliably. ([#493](https://github.com/alpacakit/alpacawork/pull/493))
- After you return to the page on a phone or switch back to the tab, an opened task shows its latest state at once instead of after several seconds. ([#468](https://github.com/alpacakit/alpacawork/pull/468))
- On a slow connection, History's drawers and reports open without jumping, and History stays at full opacity while the task refreshes. ([#473](https://github.com/alpacakit/alpacawork/pull/473), [#480](https://github.com/alpacakit/alpacawork/pull/480))

### Faster
- Opening or switching tasks redraws less of the task list and History, including the status times in list rows. ([#488](https://github.com/alpacakit/alpacawork/pull/488), [#490](https://github.com/alpacakit/alpacawork/pull/490), [#491](https://github.com/alpacakit/alpacawork/pull/491))

If alpacawork helps you, a ⭐ on GitHub is welcome.

## 0.1.14

The task checklist now opens at the top of History, on the same screen as the work it checks. The browser receives less data while agents work.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.14`. From 0.1.13, the update can run while agents are working. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.14` in step 4.

### Before going offline

After updating, use the same browser and device you'll use offline. While you're still connected:

1. From Awaiting review, open each task you want to read offline.
2. Wait for each task's report to appear in History.

When you're offline:

1. Open the same alpacawork address in that browser.
2. Open the task from the home list and read the saved report text in History.

The browser keeps saved reports for up to seven days. Reconnect to load files, images or videos that are unavailable offline. ([#452](https://github.com/alpacakit/alpacawork/pull/452))

### Highlights
- **Checklist in History.** The checklist moves from the Context tab to the top of History. Select the Checklist row to see the checks directly below it on desktop or mobile. A check with more than one result shows its earlier verdicts and its latest result under its title. ([#431](https://github.com/alpacakit/alpacawork/pull/431), [#455](https://github.com/alpacakit/alpacawork/pull/455), [#456](https://github.com/alpacakit/alpacawork/pull/456), [#461](https://github.com/alpacakit/alpacawork/pull/461))
- **Guidance for writing questions.** Task agents are instructed to put each fact where you first need it when reading a question and its choices. ([#447](https://github.com/alpacakit/alpacawork/pull/447), [#450](https://github.com/alpacakit/alpacawork/pull/450), [#457](https://github.com/alpacakit/alpacawork/pull/457))

### Screens
- Each request's result shows its check counts once: beside the time and tokens when collapsed, and below the text when expanded. ([#461](https://github.com/alpacakit/alpacawork/pull/461))
- After an agent reports a task done, the task stays under In progress in the home list until the agent finishes. It then moves to Awaiting review and the review notification appears. ([#459](https://github.com/alpacakit/alpacawork/pull/459))
- With a task open beside the home list, the day lines (Today, Yesterday and their dates) stay on one line. ([#462](https://github.com/alpacakit/alpacawork/pull/462))
- With the task details pane widened, a list row's time note at the left edge ("From 22:38") keeps its time when it fits, instead of shrinking to an icon. ([#460](https://github.com/alpacakit/alpacawork/pull/460))
- The coordinator conversation has a thin scrollbar. With a mouse, it shows only while the pointer is over the conversation. ([#443](https://github.com/alpacakit/alpacawork/pull/443))
- The snippet picker opens Settings → Snippets from a gear button, like the other menus. ([#466](https://github.com/alpacakit/alpacawork/pull/466))

### Fixes
- Closing an image or video viewer opened from a Markdown file returns you to the same place in the file. A viewer opened from History shows the report's images and videos in the report's order. ([#445](https://github.com/alpacakit/alpacawork/pull/445))
- A choice you pick no longer changes height as it lands in the coordinator input, and stays visible above the input's controls. ([#453](https://github.com/alpacakit/alpacawork/pull/453))

### Faster
- On desktop, when you open a task's History with no task already open, its title and tabs appear first. The browser does less work when you open tasks, expand days in the home list or expand History records. ([#454](https://github.com/alpacakit/alpacawork/pull/454), [#463](https://github.com/alpacakit/alpacawork/pull/463), [#465](https://github.com/alpacakit/alpacawork/pull/465))
- When an agent writes files, the open task refreshes just its Files list. Live agent activity arrives in smaller updates. ([#444](https://github.com/alpacakit/alpacawork/pull/444), [#449](https://github.com/alpacakit/alpacawork/pull/449))
- Video thumbnail downloads stop once the first frame is available. The Analysis screen reuses work when you page through its task list. ([#451](https://github.com/alpacakit/alpacawork/pull/451), [#452](https://github.com/alpacakit/alpacawork/pull/452))

If alpacawork helps you, a ⭐ on GitHub is welcome.

## 0.1.13

Open a checklist item to see how its result came about. The AI plan limits menu and the AI settings are easier to read, on a phone too.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.13`. The database schema and Run execution format did not change from 0.1.12. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.13` in step 4.

### Highlights
- **History behind each check.** Open a checklist item to see the events around each result, newest first: earlier verdicts, the instruction or answer that reopened the check, and who checked it with which model. ([#440](https://github.com/alpacakit/alpacawork/pull/440))
- **A clearer AI plan limits menu.** Each period lines up with its usage and reset time, the account sits beside each agent's name, and long model and account names are shown whole. On a phone, the menu opens as a sheet you can drag to resize. ([#433](https://github.com/alpacakit/alpacawork/pull/433), [#435](https://github.com/alpacakit/alpacawork/pull/435), [#441](https://github.com/alpacakit/alpacawork/pull/441))
- **Faster AI settings.** Settings → AI opens from the last read settings while it checks for changes. The two AI order lists show their first rows, so the settings for each agent stay within reach, and on a phone the choices fit the screen. ([#436](https://github.com/alpacakit/alpacawork/pull/436), [#438](https://github.com/alpacakit/alpacawork/pull/438))
- **Asked about the next step.** When a task's result is ready and the next step needs your decision, such as merging its pull request, the task's agent asks you instead of only reporting it done. ([#439](https://github.com/alpacakit/alpacawork/pull/439))

### Setup
- First-run setup shows the skills and project steps while they load, and Back stays available. ([#428](https://github.com/alpacakit/alpacawork/pull/428))
- Closing the tutorial asks before it ends and, on a computer, tells you where to start it again. The Settings item is now called Tutorial. ([#430](https://github.com/alpacakit/alpacawork/pull/430))
- An installed web app is named alpacawork instead of the workspace's project title. ([#429](https://github.com/alpacakit/alpacawork/pull/429))

### Screens
- The History line continues across day dividers. ([#432](https://github.com/alpacakit/alpacawork/pull/432))

### Fixes
- A parent task's timeline no longer jumps when a child task's agent finishes. ([#434](https://github.com/alpacakit/alpacawork/pull/434))

If alpacawork helps you, a ⭐ on GitHub is welcome.

## 0.1.12

Task checklists and reusable snippets are now built in. History groups work by request and keeps your reading position when an agent starts or finishes.

**Update:** Wait for all agents to finish before installing 0.1.12. The update migrates the database and changes the Run format. From 0.1.0-beta.9 or earlier, use the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#010) with `alpacawork@0.1.12` in step 4.

### Update from 0.1.11

Choose one method.

**In the browser**

1. Open Settings → Update. If the 0.1.12 card shows **Copy the pause instruction**, send the copied text to the coordinator. Wait for the **Update** button, which appears when the agents have finished. If Settings does not offer 0.1.12, use the terminal steps below.
2. If you set a custom compaction threshold or installed the model-picking add-on, follow the [checks before installing](#checks-before-installing).
3. Click **Update** and confirm. Click **Reload** when it appears.

**In a terminal**

1. On the server computer, run `alpacawork run list`. Pause new requests until the update is done. Wait for queued and running work to finish, then rerun the command and check that `runs` is empty. If a Run stays listed, see [Stopping for maintenance](https://github.com/alpacakit/alpacawork/blob/v0.1.11/skills/alpacawork/references/troubleshoot.md#stopping-for-maintenance).
2. If you set a custom compaction threshold or installed the model-picking add-on, follow the [checks before installing](#checks-before-installing).
3. Run `alpacawork deploy npm:alpacawork@0.1.12`. Check the data folder and version shown, then press Enter at `Proceed? [Y/n]`. If the update still reports work in progress, wait and try again.

### Checks before installing

- **Custom compaction settings.** On the server computer, open `config.yaml` in your data folder. To find that folder, read the `workspace` value in `~/.config/alpacawork/installation.json`. If you set `XDG_CONFIG_HOME`, look in its `alpacawork` folder instead. After agents have stopped, rename `limits.coordinator_reset_tokens` to `limits.context_compaction_tokens` and `limits.coordinator_reset_percent` to `limits.context_compaction_percent` if those keys are present. ([#273](https://github.com/alpacakit/alpacawork/pull/273))
- **Model-picking add-on.** On each computer where `~/.agents/skills/.alpacawork/installed.json` lists `alpacawork-modelpickoptimization`, run `npx --yes --package=alpacawork@0.1.11 alpacawork skills update --package-version 0.1.11` before updating that computer. This overwrites the bundled skills. Make a backup copy of the resulting `installed.json`. In the active `~/.agents/skills/.alpacawork/installed.json`, remove the old add-on’s entry from `skills` and its name from `request.place` or `request.remove` wherever it appears. After updating, you can install `alpacawork-modelpickoptimizer` from Settings → Recommended skills. ([#227](https://github.com/alpacakit/alpacawork/pull/227))

### After updating

1. Open Settings → AI and review the lists for tasks and the coordinator. Enabled agents you haven't ordered explicitly now appear at the end of both lists. To keep an agent out of both lists, turn it off under **Settings for each agent** and click **Save**. ([#246](https://github.com/alpacakit/alpacawork/pull/246))
2. Ask the coordinator to resume any work you paused.

- **Claude and Codex.** Built-in subagents are now off by default. Profiles with custom launch options keep those options. ([#291](https://github.com/alpacakit/alpacawork/pull/291))
### CLI on other computers

If you use the CLI from another computer, run these commands on that computer after updating the server. You can resume paused work in the browser while you update other computers.

```sh
npm install -g alpacawork@0.1.12
npx --yes --package=alpacawork@0.1.12 alpacawork skills update --package-version 0.1.12
```

For scripts, see the changes to [usage and task analysis](https://github.com/alpacakit/alpacawork/pull/242) and to [answering questions and accepting results](https://github.com/alpacakit/alpacawork/pull/274).

### Highlights
- **Checklists on the Context tab.** Add checks to a task or reuse checks saved in the project or workspace. Existing done conditions move into task checklists. ([#305](https://github.com/alpacakit/alpacawork/pull/305), [#318](https://github.com/alpacakit/alpacawork/pull/318), [#374](https://github.com/alpacakit/alpacawork/pull/374))
- **History stays in place.** Requests, work and results are grouped by turn. The exchange stays visible as the first progress arrives, and an open report keeps its place when the work finishes. Run figures now have their own tab. ([#232](https://github.com/alpacakit/alpacawork/pull/232), [#397](https://github.com/alpacakit/alpacawork/pull/397), [#419](https://github.com/alpacakit/alpacawork/pull/419))
- **Antigravity and OpenCode.** Add either agent from Settings → AI. The coordinator and tasks share a provider's detected usage limits until it resets. If an agent fails before finishing a turn and no tool call was interrupted, alpacawork tries the next agent in your fallback order. ([#241](https://github.com/alpacakit/alpacawork/pull/241), [#251](https://github.com/alpacakit/alpacawork/pull/251), [#337](https://github.com/alpacakit/alpacawork/pull/337), [#380](https://github.com/alpacakit/alpacawork/pull/380))
- **Saved instructions in the input.** Create snippets in Settings → Snippets. Type `;` and the snippet's key to insert it, then use Tab to move between placeholders. ([#230](https://github.com/alpacakit/alpacawork/pull/230), [#236](https://github.com/alpacakit/alpacawork/pull/236))

### Setup
- The getting-started guide explains what happens after you send an instruction or answer and waits for you to continue. ([#422](https://github.com/alpacakit/alpacawork/pull/422), [#425](https://github.com/alpacakit/alpacawork/pull/425))
- Setup and Settings → Recommended skills offer optional skills for operating a browser or desktop apps. ([#391](https://github.com/alpacakit/alpacawork/pull/391))

### Screens
- Sending an instruction or answer while viewing a task scrolls History to the work it starts. ([#421](https://github.com/alpacakit/alpacawork/pull/421), [#426](https://github.com/alpacakit/alpacawork/pull/426))
- Settings keeps the Save button in view and warns before you leave with unsaved edits. ([#329](https://github.com/alpacakit/alpacawork/pull/329), [#390](https://github.com/alpacakit/alpacawork/pull/390))

### Fixes
- If an earlier update stopped before switching versions, you can start an update to a newer version directly. ([#357](https://github.com/alpacakit/alpacawork/pull/357))
- Antigravity keeps running after a failed tool step. ([#412](https://github.com/alpacakit/alpacawork/pull/412))

### License and security
- Updated DOMPurify and minimatch to fix known security advisories. ([#399](https://github.com/alpacakit/alpacawork/pull/399))

## 0.1.11

Tasks can start again when their previous working directory is gone or their chosen AI executable is unavailable. The task reader also stays steadier when you switch tasks, and current work is easier to find in History.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.11`. The Run execution format changed from 0.1.10. The database schema is unchanged. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.11` in step 4.

### Check before updating
- **Update when no agents are working.** Wait for them to finish, or use Settings → Update → Copy the pause instruction and send it to the coordinator. Once they stop, update and ask the coordinator to resume any work you paused. ([#219](https://github.com/alpacakit/alpacawork/pull/219), [#222](https://github.com/alpacakit/alpacawork/pull/222))
- After this update, reload any tabs still showing the previous version once. On later deployments, tabs pick up the new web build automatically when it's safe to reload, including when the version number stays the same. ([#221](https://github.com/alpacakit/alpacawork/pull/221))
- The home timeline now starts at 10 minutes and remembers the period you select. If you want a wider view, choose a longer period in the timeline. ([#220](https://github.com/alpacakit/alpacawork/pull/220))

### Highlights
- **Recover a task launch.** If the previous working directory is unavailable, alpacawork can start a fresh conversation in the configured project directory. If an AI's executable is unavailable before a request is delivered, alpacawork records the launch failure in History and tries the next AI in the configured order. ([#222](https://github.com/alpacakit/alpacawork/pull/222))
- **Switch tasks without a flash.** The task reader briefly keeps the previous task visible while the next one loads, and the Files tab is in place from the start. ([#214](https://github.com/alpacakit/alpacawork/pull/214))
- **Find current work in History.** The live work card puts status and elapsed time first and stays in place when you expand or collapse it, including on a phone. ([#216](https://github.com/alpacakit/alpacawork/pull/216))

### Screens
- The home timeline keeps its scale on long histories and holds your place when you open or close task details. You can zoom in to 10 minutes, and existing links still open at their saved scale. ([#220](https://github.com/alpacakit/alpacawork/pull/220))
- The expanded Fresh start entry in History explains that the new agent starts from the task records in the Context tab. ([#217](https://github.com/alpacakit/alpacawork/pull/217))
- The README introduces the app with a desktop and phone tour in all five languages. ([#211](https://github.com/alpacakit/alpacawork/pull/211))

### Fixes
- When completing reviews reveals another row from below “Show N more”, that row moves with the rest of the list. ([#213](https://github.com/alpacakit/alpacawork/pull/213))
- History shows the correct context usage before and after Codex compacts, and now records Grok's automatic compactions. When the agent reports a context window for a usage reading, alpacawork uses it unless you set a custom limit. ([#215](https://github.com/alpacakit/alpacawork/pull/215), [#219](https://github.com/alpacakit/alpacawork/pull/219))

If alpacawork helps you, a ⭐ on GitHub is welcome.

## 0.1.10

This version is about a steadier coordinator conversation and an easier list: the conversation stays still while you read, resize or scroll it, with a way back down to the latest, and a list row opens its task from any part of it.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.10`. The database schema and Run execution format did not change from 0.1.9. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.10` in step 4.

### Highlights
- **A way back down to the latest.** When you have scrolled up in the coordinator conversation, a round arrow over its bottom takes you down to the latest. While you hold or scroll the conversation, a reply coming in no longer moves what you are reading; it catches up once you let go. ([#203](https://github.com/alpacakit/alpacawork/pull/203))
- **The conversation stays still while its pane is resized.** Dragging an edge of the coordinator conversation while it is at the latest message no longer makes its words shake. ([#202](https://github.com/alpacakit/alpacawork/pull/202))
- **Open a task from anywhere on its row.** In the list, a press on the speed column or on a stopped row's AI logo now opens the task like the rest of the row, and on a computer the speed, the agents at work, the state icon and a stop's reason show their tips. ([#209](https://github.com/alpacakit/alpacawork/pull/209))
- **Speed bars on narrower lists.** With a task open beside the list, In progress rows now keep their minute bars where they showed only a number, as the time strip gives up its spare room first. ([#207](https://github.com/alpacakit/alpacawork/pull/207))
- **Lighter swipes on a phone.** A card swiped to answer is taken with less travel and a weaker flick, springs back from where you let go, and leaves at your finger's speed. ([#208](https://github.com/alpacakit/alpacawork/pull/208))

### Screens
- In the list's time strip, the line of agents at work stands at the height of the title's letters and rises higher as more work at once, so busy rows read more clearly. ([#206](https://github.com/alpacakit/alpacawork/pull/206))
- Opening the coordinator's earlier messages makes the "N earlier messages" entrance go away and shows the history in its place, with the latest exchange staying where it was. The history no longer has a Collapse press; it folds again the next time you open the conversation. ([#198](https://github.com/alpacakit/alpacawork/pull/198))
- Settings → Update shows each skill's folder name in the list of what an update replaces, and the update card's mark sits on the middle of its state. ([#199](https://github.com/alpacakit/alpacawork/pull/199))
- Marks beside words in the conversation and a task's working rows (the work mark, a step's state, the waiting ring, the copy and reply presses) sit on the middle of the letters. ([#210](https://github.com/alpacakit/alpacawork/pull/210))

### Fixes
- When a Done press got no answer (for example, the connection dropped), Done no longer stays spinning and disabled; pressing it again checks the same operation, so it is not applied twice. ([#205](https://github.com/alpacakit/alpacawork/pull/205))
- With the theme saved as light or dark, a reload starts the page in that theme instead of drawing the other one first, which could leave the installed app's window bar in the wrong colour. ([#197](https://github.com/alpacakit/alpacawork/pull/197))

### Faster
- Task files, coordinator attachments and answer files are cached by the browser, so opening them again does not download them again. ([#204](https://github.com/alpacakit/alpacawork/pull/204))

If alpacawork helps you, a ⭐ on GitHub is welcome.

## 0.1.9

This version is about seeing at a glance which AIs are working and whether they are moving: In progress shows each AI's logo with how many of it run and how fast they write, from the first moment, and the limits bar shows two agents' limits side by side, such as Claude's and Codex's.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.9`. The database schema and Run execution format did not change from 0.1.8. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.9` in step 4.

### Highlights
- **See which AIs work on a task, and how many.** Places that name an agent or a model show that AI's logo before the name. In progress rows and their heading show each AI as its logo and a count, at the size of the speed beside it. Other sections' titles get the room the speed column used to keep. ([#172](https://github.com/alpacakit/alpacawork/pull/172), [#187](https://github.com/alpacakit/alpacawork/pull/187))
- **See that a working agent is moving.** A working row says 0 tok/s with silent bars from the moment its agents start, instead of staying empty. An agent that is only waiting for a command it started (a recording, a long check) reads 0 rather than "No output", and a help mark in the heading explains a lasting 0. The help mark follows the speed, and the row's time now ends the row. ([#171](https://github.com/alpacakit/alpacawork/pull/171), [#179](https://github.com/alpacakit/alpacawork/pull/179), [#181](https://github.com/alpacakit/alpacawork/pull/181), [#184](https://github.com/alpacakit/alpacawork/pull/184))
- **Two agents' limits side by side.** The limits bar shows up to two agents, each as its logo and a ring without its name, so Codex can be seen next to Claude without opening the menu. ([#192](https://github.com/alpacakit/alpacawork/pull/192))
- **Scroll back through a long coordinator conversation.** Older messages load as you scroll up, up to 300, instead of pressing "Load earlier" each time, and the opened history can be collapsed again. Reading back no longer moves or blinks what is in view. ([#193](https://github.com/alpacakit/alpacawork/pull/193))
- **Agents choose the AI for the work they hand out.** When the coordinator or a task's AI places another agent, it chooses the agent, model and effort from your words for that work, or else from the project policy; when neither names one, the AI order in Settings decides as before. The choice lasts across that agent's conversations. ([#190](https://github.com/alpacakit/alpacawork/pull/190))

### Screens
- When you change a task's state from the screen (hold, restore, stop, review OK), the row's icon turns until the row shows the new state, instead of showing nothing for a few seconds. ([#194](https://github.com/alpacakit/alpacawork/pull/194))
- Closing a panel at the right (the task reader, a file, Analysis) no longer moves the coordinator across the screen; it stays where it was. ([#178](https://github.com/alpacakit/alpacawork/pull/178))
- In Settings beside its side list, the AI order rows read as one AI per line where there is room, their menus no longer cut off model and effort names, and the Resources disk tile no longer cuts off its sizes. ([#186](https://github.com/alpacakit/alpacawork/pull/186))
- Analysis keeps its charts and calendar with zeros when a project has nothing recorded yet, and says that the first task starts the record. ([#175](https://github.com/alpacakit/alpacawork/pull/175))
- The expected report time in the list's time view opens a popover when pressed, like the row's other times. ([#176](https://github.com/alpacakit/alpacawork/pull/176))
- The share card's post buttons first say that the image was copied, then open the service after 3 seconds unless you cancel or open it sooner. ([#183](https://github.com/alpacakit/alpacawork/pull/183))
- History names agents in words, without logos, so they do not stand out over the rows' content. ([#185](https://github.com/alpacakit/alpacawork/pull/185))
- Icons and marks beside words, in the coordinator input and across the screen, now sit on the words' centre line. ([#177](https://github.com/alpacakit/alpacawork/pull/177), [#180](https://github.com/alpacakit/alpacawork/pull/180), [#195](https://github.com/alpacakit/alpacawork/pull/195))
- The getting-started guide rings the whole open conversation, words its label step more plainly, shows its Done hint only when it applies, and gives its phone step a picture. ([#182](https://github.com/alpacakit/alpacawork/pull/182))

### Fixes
- A task mark left in the coordinator's input no longer sends your words to that task when they are about another one; the coordinator decides the task from what you wrote. ([#188](https://github.com/alpacakit/alpacawork/pull/188))
- Opening the work behind a coordinator answer no longer jumps the conversation or slides the line you pressed out of view. ([#189](https://github.com/alpacakit/alpacawork/pull/189))
- With usage data sending on, days when the server ran with `DO_NOT_TRACK=1` (or `ALPACAWORK_TELEMETRY_DISABLED=1`, `CI=1`) are no longer reported after the variable is removed. The telemetry docs now describe consent, the ID and when consent is asked again as the app does. ([#173](https://github.com/alpacakit/alpacawork/pull/173), [#174](https://github.com/alpacakit/alpacawork/pull/174))

If alpacawork helps you, a ⭐ on GitHub is welcome.

## 0.1.8

This version is about seeing how your work with AI is going: a new Analysis view counts how many finished tasks passed without rework, where the time went and how much AI ran, and shares it as a card. While agents work, you can watch what each one is doing and how fast it writes, and long conversations, the coordinator's included, can start fresh without losing their thread.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.8`. The database schema and Run execution format changed from 0.1.7, so read "Check before updating" first. The update applies the database changes itself. A 0.1.7 CLI on your other devices keeps working with a 0.1.8 server. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.8` in step 4.

### Check before updating
- **Update while no agent is working.** While agents are working, Settings shows "Copy the pause instruction" instead of "Update", and `alpacawork deploy` stops and asks you to retry later. Send the copied instruction in the input, update once the agents have stopped, then ask the coordinator to resume the work it paused.
- **Usage data sending pauses until you turn it on again.** If you send usage data, the update pauses it, because each kind of information sent is now listed when you agree to it. Turn it on again in Settings → General. Settings now saves every request before it is sent and lists each one with its exact body, and it links the deletion page. ([#115](https://github.com/alpacakit/alpacawork/pull/115))
- **The coordinator now resets by itself, and later deletes its old files.** Once its conversation passes 200,000 tokens or half the model's window, the AI you talk to in the input starts anew after its reply. Your conversation stays on screen. After a reset, files attached to coordinator messages older than 30 days from before that reset are deleted. To keep them, set "Coordinator file retention (days)" to 0 in Settings → General → Advanced options. Setting both "Coordinator reset threshold" values to 0 turns automatic resets off. ([#165](https://github.com/alpacakit/alpacawork/pull/165))

### Highlights
- **See how your work with AI is going.** A Use | Analysis switch in the top bar opens a view that counts, from the records alone, the finished tasks that passed without rework, how long they took and where the time went, related PRs, and how much AI ran: tokens, run time, launches, models and efforts, skills, tools and MCP. It covers today, the last 7 or 28 days, or all time. Every number opens the tasks behind it, and a task's Analysis tab shows its timeline, review rounds and places worth a look. No AI does the counting, and `alpacawork analysis` reads the same numbers. ([#101](https://github.com/alpacakit/alpacawork/pull/101), [#118](https://github.com/alpacakit/alpacawork/pull/118), [#132](https://github.com/alpacakit/alpacawork/pull/132), [#134](https://github.com/alpacakit/alpacawork/pull/134), [#135](https://github.com/alpacakit/alpacawork/pull/135), [#137](https://github.com/alpacakit/alpacawork/pull/137), [#139](https://github.com/alpacakit/alpacawork/pull/139), [#143](https://github.com/alpacakit/alpacawork/pull/143), [#147](https://github.com/alpacakit/alpacawork/pull/147), [#150](https://github.com/alpacakit/alpacawork/pull/150), [#152](https://github.com/alpacakit/alpacawork/pull/152), [#156](https://github.com/alpacakit/alpacawork/pull/156))
- **Share your numbers as a card.** "Share" on Analysis makes a picture of a span's numbers: tokens, with the share done without rework, AI run time and the most-used model under it by default. The card holds only numbers, a model name and dates, with no task titles or project names. Post it to X, Bluesky or Threads, or copy it, save it or pass it to your device's share menu; the app itself sends nothing. ([#109](https://github.com/alpacakit/alpacawork/pull/109), [#121](https://github.com/alpacakit/alpacawork/pull/121), [#141](https://github.com/alpacakit/alpacawork/pull/141), [#148](https://github.com/alpacakit/alpacawork/pull/148), [#154](https://github.com/alpacakit/alpacawork/pull/154), [#158](https://github.com/alpacakit/alpacawork/pull/158), [#168](https://github.com/alpacakit/alpacawork/pull/168))
- **Watch a working agent work.** A task's detail and the open conversation show one line for each working agent, with its tool, its own words and the command it runs. Open the line to see every step with its full command and result. In progress rows show each agent's output speed in tokens per second with bars for the last minute, and the heading shows the total. ([#97](https://github.com/alpacakit/alpacawork/pull/97), [#131](https://github.com/alpacakit/alpacawork/pull/131), [#157](https://github.com/alpacakit/alpacawork/pull/157), [#167](https://github.com/alpacakit/alpacawork/pull/167), [#169](https://github.com/alpacakit/alpacawork/pull/169))
- **Long task conversations stay workable.** A task's history shows each time an agent compacted its conversation or started a new one, why it happened, and how full the conversation was before and after. A request can ask the agent to compact first (`task request --compact`). A change of model or effort no longer forces a new conversation. ([#95](https://github.com/alpacakit/alpacawork/pull/95), [#125](https://github.com/alpacakit/alpacawork/pull/125), [#140](https://github.com/alpacakit/alpacawork/pull/140), [#144](https://github.com/alpacakit/alpacawork/pull/144), [#146](https://github.com/alpacakit/alpacawork/pull/146))
- **Reset the coordinator without losing the conversation.** A ring beside the input's AI shows how full its conversation is. Press it for "Reset coordinator" or "Clear conversation". A reset, or a switch to another AI, gives the new session its skills, your language, a short memo it keeps and your recent messages, so it carries on as the coordinator. An AI that hit a usage limit is tried again once its limit lifts. ([#165](https://github.com/alpacakit/alpacawork/pull/165))

### Setup
- Settings has a Recommended skills section, where you can install a skill you skipped during setup or update it. App updates have their own Update section, and the screen reloads into the new version by itself. ([#166](https://github.com/alpacakit/alpacawork/pull/166))
- A new beta add-on, alpacawork-modelpickoptimization ("Optimized model choice"), tries a lighter model or effort on reviewed work and keeps what works. Setup offers it unticked. alpacawork-betterquality is now marked beta and also starts unticked. ([#112](https://github.com/alpacakit/alpacawork/pull/112), [#114](https://github.com/alpacakit/alpacawork/pull/114))
- When the screen is open on the PC that runs alpacawork, "Choose" for a project's folder opens the PC's own folder chooser. ([#127](https://github.com/alpacakit/alpacawork/pull/127))
- The getting-started guide shows who does what: the input and conversation are the coordinator, and each task has its own AI. ([#130](https://github.com/alpacakit/alpacawork/pull/130))
- The READMEs show the real screens as a demo and a video, in each README's language. ([#103](https://github.com/alpacakit/alpacawork/pull/103))
- A new release shows on the settings gear within about an hour instead of six. ([#120](https://github.com/alpacakit/alpacawork/pull/120))

### Screens
- The plan limits bar shows only the agent that tasks run on now and the limits that would stop it. With every agent stopped, it shows the earliest time one is available again. Its popup has a gear that opens the task AI settings. ([#116](https://github.com/alpacakit/alpacawork/pull/116), [#117](https://github.com/alpacakit/alpacawork/pull/117), [#133](https://github.com/alpacakit/alpacawork/pull/133), [#149](https://github.com/alpacakit/alpacawork/pull/149), [#163](https://github.com/alpacakit/alpacawork/pull/163))
- The Settings tab for CPU, memory and disk is now called "Resources". It shows each NVIDIA GPU and its VRAM, and a measure under heavy load stands out. ([#108](https://github.com/alpacakit/alpacawork/pull/108), [#111](https://github.com/alpacakit/alpacawork/pull/111))
- The Files tab lists the newest files first, and pictures show when they were written. ([#124](https://github.com/alpacakit/alpacawork/pull/124))
- Markdown now draws `---` lines, underlined headings and nested lists the way GitHub does. ([#113](https://github.com/alpacakit/alpacawork/pull/113))
- Going to Analysis folds the open conversation, and coming back draws the list in with motion. ([#142](https://github.com/alpacakit/alpacawork/pull/142), [#153](https://github.com/alpacakit/alpacawork/pull/153))
- With a task badge in the input, the placeholder says you can write instructions or questions about that task. ([#129](https://github.com/alpacakit/alpacawork/pull/129))
- The finished-work line sits on one line, lined up with the coordinator's reply. ([#164](https://github.com/alpacakit/alpacawork/pull/164))

### Fixes
- A conversation left open on a PC no longer marks new replies read while you are away, so the unread mark on your phone stays until you act on the page. ([#107](https://github.com/alpacakit/alpacawork/pull/107))
- A Codex Run that ended normally after a command with very large output is no longer recorded as failed without its reply. ([#104](https://github.com/alpacakit/alpacawork/pull/104))
- A child task with only a queued run no longer shows under In progress. ([#100](https://github.com/alpacakit/alpacawork/pull/100))
- Opening or closing run logs no longer moves your reading position. ([#151](https://github.com/alpacakit/alpacawork/pull/151))
- The guide's ring no longer draws over a detail panel widened over the list. ([#126](https://github.com/alpacakit/alpacawork/pull/126))

### Faster
- Long coordinator conversations load in pages. With 1,000 exchanges, each read fell from about 1.4 MB to 29 KB. ([#165](https://github.com/alpacakit/alpacawork/pull/165))
- An opened task and the list's time strips send only what changed, instead of a long task's whole log on every change (about 1.5 MB per comment before, on a task with 4,870 records). ([#160](https://github.com/alpacakit/alpacawork/pull/160), [#161](https://github.com/alpacakit/alpacawork/pull/161))
- Analysis stays fast as records grow and opens faster, on phones too. It keeps showing what it last read while offline. ([#119](https://github.com/alpacakit/alpacawork/pull/119), [#145](https://github.com/alpacakit/alpacawork/pull/145), [#162](https://github.com/alpacakit/alpacawork/pull/162))
- Pausing agents for an update starts from one read of every unfinished Run, and agents reuse a write's reply instead of reading the task again. ([#128](https://github.com/alpacakit/alpacawork/pull/128))

## 0.1.7

This version is about seeing how much room your agents have left: the top bar shows each agent's plan usage limits, a working agent shows how full its conversation is, and a run that stops on a usage limit says so and says when the limit lifts. It also lets an MCP client such as Claude Desktop or Cursor act as the coordinator in alpacawork.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.7`. The database schema is unchanged; the Run execution format changed from 0.1.6, so read "Check before updating" first. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.7` in step 4.

### Check before updating
- **Update while no agent is working.** While agents are working, Settings shows "Copy the pause instruction" instead of "Update", and `alpacawork deploy` stops and asks you to retry later. Send the copied instruction in the input, update once the agents have stopped, then ask the coordinator to resume the work it paused.
- **Update the alpacawork CLI on your other devices too.** A 0.1.7 server refuses a 0.1.6 CLI. The error names the command to run on that device, which updates both the CLI and its skills. If your own scripts or instructions call the CLI, these changed: `task new` and `task update` take `--no-from-user` instead of `--internal`; `task get` takes `--include` (`openObligations`, `files`, `usage`, `estimateExamples`) instead of `--open-obligations`, `--files`, `--usage` and `--estimate-examples`; `task report` takes `--estimate-minutes` instead of `--estimate`; `config get --check` is now `config inspect`, which also takes `--adapter` and `--command`; `field set` takes `--many`/`--no-many` and `--required`/`--no-required` instead of `--many true|false` and `--required true|false`; and `task list` returns one page at a time (100 rows unless `--limit` sets another size), with `--cursor` for the next page. ([#77](https://github.com/alpacakit/alpacawork/pull/77), [#80](https://github.com/alpacakit/alpacawork/pull/80))

### Highlights
- **Plan usage limits in the top bar.** The bar shows the fullest usage window of your first agent, turning red from 80%. Press it to see every agent's windows, the account each agent is signed in as, and when each window resets; its refresh button reads them all again. Claude Code, Codex and GitHub Copilot report limits. Reading them calls no model. ([#76](https://github.com/alpacakit/alpacawork/pull/76), [#88](https://github.com/alpacakit/alpacawork/pull/88), [#89](https://github.com/alpacakit/alpacawork/pull/89), [#98](https://github.com/alpacakit/alpacawork/pull/98))
- **How full each working agent's conversation is.** A task's detail shows a ring and a percent of the model's context window for each agent at work. Each agent's settings card has a "Context limits" row to set a model's window; left empty, it uses what the agent reported, then a built-in default where there is one; without a window the ring shows the token count. ([#94](https://github.com/alpacakit/alpacawork/pull/94), [#96](https://github.com/alpacakit/alpacawork/pull/96))
- **A run stopped on a usage limit says why, and until when.** The list row says, for example, "Model limit until 11/29 11:00" instead of "Ended early", and the opened task says when the limit resets. Claude Code's current limit messages are recognized again, so the next AI in your list takes over the work as intended. ([#82](https://github.com/alpacakit/alpacawork/pull/82))
- **Use alpacawork from an MCP client.** `alpacawork setup --mcp on` lets a client such as Claude Desktop or Cursor read and write tasks with the same commands as the CLI, as the coordinator. It is off until you turn it on; the alpacawork skill's setup guide has the steps. ([#84](https://github.com/alpacakit/alpacawork/pull/84), [#85](https://github.com/alpacakit/alpacawork/pull/85))
- **Lighter models to choose from.** The model lists add Claude Code's `sonnet` and `haiku` and Codex's `gpt-6-luna`, after the existing models, so your current choices stay as they are. ([#93](https://github.com/alpacakit/alpacawork/pull/93), [#96](https://github.com/alpacakit/alpacawork/pull/96))

### Setup
- The getting-started guide keeps going through the whole first task: when the task is worked on again, asks again or reports again, a short balloon says what is going on and what to do next, and the guide says when it is over. ([#75](https://github.com/alpacakit/alpacawork/pull/75))
- Opening the screen on a phone for the first time shows how to change the sheet's height, what swiping a task does, and, when notifications are off on that phone, a button that opens the notification settings. ([#78](https://github.com/alpacakit/alpacawork/pull/78))
- The README shows only how to open the screen. The list of operations and when `/alpacawork` is needed moved to the chat guide, in all five languages. ([#74](https://github.com/alpacakit/alpacawork/pull/74), [#83](https://github.com/alpacakit/alpacawork/pull/83))

### Screens
- Settings → AI names each row by its role, "Primary" or "Fallback 1, 2, …", with shorter notes. On a computer the save row stays at the foot of the settings window. ([#90](https://github.com/alpacakit/alpacawork/pull/90))
- The home list gives titles more room (about a third of a wide list), lines up the title column's edge from top to bottom, and draws the project squares, expected report times and agent counts more quietly. ([#79](https://github.com/alpacakit/alpacawork/pull/79))
- A task row's work time also shows the tokens its finished runs used. ([#76](https://github.com/alpacakit/alpacawork/pull/76))
- The auto-swipe hint and notice say that it moves on after replying to a question or a report in "Awaiting review", in all five languages. ([#91](https://github.com/alpacakit/alpacawork/pull/91))

### Fixes
- After a task was marked read, a page could go without its first offline copy until the next refresh; it now saves it. ([#81](https://github.com/alpacakit/alpacawork/pull/81))

### Faster
- While agents are working, the list re-reads only the time strips of the rows that changed, instead of the whole timeline on every write. With a task open, the browser's work while agents write fell to about a quarter on a computer (measured in a 290-task test workspace). ([#87](https://github.com/alpacakit/alpacawork/pull/87))
- Agents read shorter command help: in a measured coordinator and owner flow, about 13% less text on the CLI and 17% less over MCP. ([#86](https://github.com/alpacakit/alpacawork/pull/86))

## 0.1.6

This version is about the first hour and about which AI runs: a guide walks a new person through their first request, setup explains each choice, and Settings holds an ordered AI list in which the next AI takes over when one hits a usage limit.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.6`. The database schema and Run execution format changed from 0.1.5, so read "Check before updating" first. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.6` in step 4.

### Check before updating
- **Update while no agent is working.** While agents are working, Settings shows "Copy the pause instruction" instead of "Update", and `alpacawork deploy` stops and asks you to retry later. Send the copied instruction in the input, update once the agents have stopped, then ask the coordinator to resume the work it paused.
- **The AI you talk to in the input now starts on `low` effort, and a model picked in the input is not carried over.** The model menu beside the send button is gone. After the update, the input runs on your first enabled agent's first model, at `low` effort where the model offers it (before, it used the agent's first effort choice, such as `medium` for Claude Code). To choose another, press the AI shown in the input, or open Settings → AI → "AI you talk to in the input (coordinator)". The AI that runs tasks stays as it was. ([#62](https://github.com/alpacakit/alpacawork/pull/62), [#71](https://github.com/alpacakit/alpacawork/pull/71))

### Highlights
- **A guide for your first request.** A new workspace opens on one picture of how alpacawork works: you send a request, the coordinator makes it a task and places an AI on it, and your turn comes when the AI asks or reports. On a computer, short balloons then point at each part of the screen at the moment it matters, from your first request to Done. Settings can show the guide again. ([#30](https://github.com/alpacakit/alpacawork/pull/30), [#72](https://github.com/alpacakit/alpacawork/pull/72))
- **Setup you can finish from the screen alone.** Setup starts with the language and theme. Each later step says when a choice takes effect and what it changes, and marks what is recommended. An agent you are signed in to starts switched on, and the terminal and the screen report the same agents as ready. ([#26](https://github.com/alpacakit/alpacawork/pull/26), [#33](https://github.com/alpacakit/alpacawork/pull/33), [#34](https://github.com/alpacakit/alpacawork/pull/34), [#46](https://github.com/alpacakit/alpacawork/pull/46), [#55](https://github.com/alpacakit/alpacawork/pull/55))
- **An AI order for tasks.** Settings → AI → "AI for tasks" is a numbered list. AI 1 normally runs. When it stops on a usage limit or because the model is at capacity, the same request continues on the next AI in a new conversation, and History shows each stop and which AI took over. ([#49](https://github.com/alpacakit/alpacawork/pull/49))
- **The input shows its AI, and Settings chooses it.** The input shows the model and effort your next message runs on. Press it to open that AI's own list in Settings, which falls back in order the same way. It starts on `low` effort. ([#62](https://github.com/alpacakit/alpacawork/pull/62), [#71](https://github.com/alpacakit/alpacawork/pull/71))
- **Continue a failed task with the same AI or another.** A failed task offers "Continue with the same AI", "Continue with another AI" and "Stop". When a model's usage limit caused the failure, the task and its History say so. ([#27](https://github.com/alpacakit/alpacawork/pull/27), [#63](https://github.com/alpacakit/alpacawork/pull/63))

### Setup
- `alpacawork open` opens the screen in your browser on Linux, macOS and WSL, or prints the URL where no browser can be opened. `alpacawork start`, `stop`, `restart` and `status` control the server on this PC. ([#38](https://github.com/alpacakit/alpacawork/pull/38), [#41](https://github.com/alpacakit/alpacawork/pull/41))
- Right after setup, a computer whose browser supports it asks once whether to install alpacawork as a desktop app. Settings → App & phone has the same Install button. ([#50](https://github.com/alpacakit/alpacawork/pull/50))
- "Continue without an agent" switches off the agents that cannot run, so a first request no longer goes to an agent that needs a sign-in. ([#26](https://github.com/alpacakit/alpacawork/pull/26))
- A note beside the project policy says how it differs from `AGENTS.md` and `CLAUDE.md`. The first project's policy starts empty: setup no longer writes default lines into it, and agents still use the skills you installed. ([#40](https://github.com/alpacakit/alpacawork/pull/40), [#61](https://github.com/alpacakit/alpacawork/pull/61))
- The guides are ten short pages in all five languages, written so a first-time user reads less. They add a page on using alpacawork from a Claude Code or Codex conversation, and say how to reopen the screen and how to install it as an app. The Linux requirements say that setup needs a systemd user session. ([#26](https://github.com/alpacakit/alpacawork/pull/26), [#28](https://github.com/alpacakit/alpacawork/pull/28), [#42](https://github.com/alpacakit/alpacawork/pull/42), [#44](https://github.com/alpacakit/alpacawork/pull/44), [#47](https://github.com/alpacakit/alpacawork/pull/47), [#48](https://github.com/alpacakit/alpacawork/pull/48), [#51](https://github.com/alpacakit/alpacawork/pull/51), [#53](https://github.com/alpacakit/alpacawork/pull/53), [#54](https://github.com/alpacakit/alpacawork/pull/54), [#70](https://github.com/alpacakit/alpacawork/pull/70))
- The README opens with "Run all your AI agents from one chat." and an animated diagram of how alpacawork works, drawn in each README's language. It names the permission mode agents run in and lists the operations you do yourself. ([#25](https://github.com/alpacakit/alpacawork/pull/25), [#53](https://github.com/alpacakit/alpacawork/pull/53), [#57](https://github.com/alpacakit/alpacawork/pull/57), [#60](https://github.com/alpacakit/alpacawork/pull/60), [#66](https://github.com/alpacakit/alpacawork/pull/66), [#69](https://github.com/alpacakit/alpacawork/pull/69))
- In the alpacawork skill, the coordinator passes your words to the task's owner as you wrote them instead of restating them. ([#24](https://github.com/alpacakit/alpacawork/pull/24))
- With the alpacawork-betterquality skill, agents read only the parts their work needs and show you a checked rough version before polishing it. ([#52](https://github.com/alpacakit/alpacawork/pull/52), [#55](https://github.com/alpacakit/alpacawork/pull/55))

### Screens
- Settings tabs are named for what they hold: AI, Notifications, Projects, General, App & phone and Machine status. Moving them added or removed no setting. ([#68](https://github.com/alpacakit/alpacawork/pull/68))
- A project has a one-sentence summary, written in the project's settings under its name. The coordinator reads the summaries to choose where a request goes, and writes one when it is empty. ([#64](https://github.com/alpacakit/alpacawork/pull/64))
- Before a task's first report, History says whether an AI is on the task: not started yet and what starts it, or its owner at work. ([#32](https://github.com/alpacakit/alpacawork/pull/32))
- The project label in the input follows the project you open or switch to. ([#29](https://github.com/alpacakit/alpacawork/pull/29))
- A row's expected report time comes from the tasks at work under it. A task waiting for your answer or review no longer makes the row read as overdue. ([#58](https://github.com/alpacakit/alpacawork/pull/58))
- An image in a coordinator answer shows in the task's History as it does in the conversation. ([#35](https://github.com/alpacakit/alpacawork/pull/35))
- The auto-swipe hint says that sending moves on only from a task in "Awaiting review". ([#59](https://github.com/alpacakit/alpacawork/pull/59))
- Screen text counts and names agents as agents, not people. ([#65](https://github.com/alpacakit/alpacawork/pull/65))

### Fixes
- A task's History no longer keeps showing its owner as working after the Run has ended and a question is waiting for you. ([#37](https://github.com/alpacakit/alpacawork/pull/37))
- A subtask you put on hold is listed under On hold even when it has a question open for you. ([#39](https://github.com/alpacakit/alpacawork/pull/39))
- Opening Done with hundreds of finished tasks no longer makes the list flicker. Finished tasks always count as read, and the Done heading no longer counts newly finished tasks. ([#45](https://github.com/alpacakit/alpacawork/pull/45))
- On a computer, the conversation's restore button makes it visibly smaller after you drag it to full height. ([#56](https://github.com/alpacakit/alpacawork/pull/56))
- On a phone, History no longer shows through gaps around the input at the foot of the screen. ([#31](https://github.com/alpacakit/alpacawork/pull/31))
- A message that uses a bundled skill you placed by hand is no longer refused for its version. ([#43](https://github.com/alpacakit/alpacawork/pull/43))
- Wording, marks and guide balloons that confused people on their first task are corrected, and coordinator replies leave out internal details. ([#72](https://github.com/alpacakit/alpacawork/pull/72))

### License and security
- Dependencies with known security advisories are updated. ([#67](https://github.com/alpacakit/alpacawork/pull/67))

## 0.1.5

Copilot can find your skills directly, and the coordinator shows the same message status whether its conversation is open or folded.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.5`. The database schema and Run execution format are unchanged from 0.1.4. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.5` in step 4.

### Highlights
- **Copilot finds your skills at startup.** alpacawork gives Copilot your skills folder when a session starts or resumes. In local Linux tests, this shortened the wait for a new conversation to get ready. ([#22](https://github.com/alpacakit/alpacawork/pull/22))
- **Consistent coordinator status.** If you send a message while the coordinator is preparing, both the open conversation and its folded line say “Starting the coordinator.” ([#20](https://github.com/alpacakit/alpacawork/pull/20))

## 0.1.4

This release removes Antigravity (`agy`) support. The getting-started guide now includes the FAQ from the README.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.4`. The database schema and Run execution format are unchanged from 0.1.3. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.4` in step 4.

### Check before updating

If you have an `agy` agent in your settings, delete it before updating. Open **Settings → Server**, choose **Delete agy**, and save, or ask in the chat, “Remove agy from settings.” If you gave a profile using `adapter: agy` a different name, delete that profile too. Leaving any of these profiles in your settings prevents alpacawork from accepting new requests after the update.

### Highlights
- **Antigravity support removed.** Google does not support running `agy` through third-party apps with a personal-plan sign-in. [Google Antigravity FAQ](https://antigravity.google/docs/faq) · [#19](https://github.com/alpacakit/alpacawork/pull/19)
- To use Gemini in alpacawork, set up pi with a Google Gemini API key. [pi provider setup](https://pi.dev/docs/latest/providers)

### Setup
- The answers about adding new models and asking the AI to change settings are now in the getting-started guide in all five languages. ([#18](https://github.com/alpacakit/alpacawork/pull/18))

## 0.1.3

An empty coordinator conversation now gives you examples you can try right there.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.3`. The database schema and Run execution format are unchanged from 0.1.2. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.3` in step 4.

### Highlights
- **Four examples in the conversation.** Even when the conversation covers the welcome screen, its opening offers four examples and the app and phone link where available. ([#16](https://github.com/alpacakit/alpacawork/pull/16))

### Setup
- The Brazilian Portuguese README clarifies that you can edit the models yourself. The Spanish and Brazilian Portuguese FAQs use consistent quotation marks. ([#15](https://github.com/alpacakit/alpacawork/pull/15))

## 0.1.2

The first screen now shows how to use alpacawork on a phone or as an app. Links from the npm README take you straight to the relevant sections of the guides.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.2`. The database schema and Run execution format are unchanged from 0.1.1. From 0.1.0-beta.9 or earlier, follow the [older-beta update instructions](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#011), using `alpacawork@0.1.2` in step 4.

### Highlights
- **Find the app and phone setup on your first visit.** On a computer, the welcome screen or the opening conversation offers a one-time link to **Apps & phone** in Settings. That tab explains how to install the app on your PC or use alpacawork from your phone. ([#12](https://github.com/alpacakit/alpacawork/pull/12))

### Setup
- Guide links in the English npm README open the matching sections on GitHub, including requirements, phone setup, and troubleshooting. ([#13](https://github.com/alpacakit/alpacawork/pull/13))

## 0.1.1

alpacawork is now available in Simplified Chinese, Spanish and Brazilian Portuguese. First-time setup makes each step clearer, and task status looks the same wherever you open a task.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.1`. The database schema and Run execution format are unchanged from 0.1.0. From 0.1.0-beta.9 or earlier, follow the instructions for older beta versions in the [0.1.0 update notes](https://github.com/alpacakit/alpacawork/blob/v0.1.1/CHANGELOG.md#010), using `alpacawork@0.1.1` in step 4.

### Highlights
- **Three more languages.** Choose Simplified Chinese, Spanish or Brazilian Portuguese in Settings or during setup. On first use, alpacawork follows the browser or terminal language when supported. The interface, guides, notifications and terminal confirmations are available in all three languages. ([#2](https://github.com/alpacakit/alpacawork/pull/2))
- **Clearer first-time setup.** See where you are in the three steps, which agents are on, and where the AI will work. The welcome screen shows how to set a project rule and a limit on parallel agents. The snake game example can vary the effort when fewer than three models are available. ([#4](https://github.com/alpacakit/alpacawork/pull/4))
- **Consistent task status.** A task uses the same icon, color and label in the list, task tree, search and other task views. A working task with nothing running on it or below it shows a gray pause icon and “Waiting.” ([#1](https://github.com/alpacakit/alpacawork/pull/1))

### Setup
- In all five languages, the README puts installation near the top and links to the guides in the same language. A new FAQ explains how to ask the coordinator to add a new model or change settings. ([#3](https://github.com/alpacakit/alpacawork/pull/3), [#5](https://github.com/alpacakit/alpacawork/pull/5), [#6](https://github.com/alpacakit/alpacawork/pull/6), [#7](https://github.com/alpacakit/alpacawork/pull/7), [#8](https://github.com/alpacakit/alpacawork/pull/8))
- The README's copyable install instructions link directly to the setup guide on GitHub in all five languages. ([#11](https://github.com/alpacakit/alpacawork/pull/11))
- The npm package description and keywords now match how the README and GitHub introduce alpacawork. ([#10](https://github.com/alpacakit/alpacawork/pull/10))

### Screens
- In project settings, **Working folder** is the new name for **Code location**. ([#4](https://github.com/alpacakit/alpacawork/pull/4))

## 0.1.0

This is the first release without the beta label. The welcome screen of a new project now leads with an example in which three models build a snake game for you to choose from, agent settings omitted from `config.yaml` follow each version's defaults, and a task's History stays smooth while agents work.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.0`. The database schema and Run execution format are unchanged from 0.1.0-beta.12. From 0.1.0-beta.9 or earlier, follow "Check before updating" under 0.1.0-beta.10 with three differences: install `alpacawork@0.1.0` in its step 4; in its step 6 the list shows the data folder as `(existing)` and asks `Proceed? [Y/n]`; and in its step 7 `alpacawork skills update` brings back alpacawork-betterquality only. If the uninstall's list in step 3 names alpacawork-majority or alpacawork-try-and-keep and you still use them, make sure you can get them elsewhere before you confirm: they are no longer part of alpacawork (see 0.1.0-beta.11).

### Highlights
- **A welcome you can try in a few minutes.** The first example on the welcome screen of an empty project asks three different models to build a snake game in parallel and then asks you which one to keep; the work starts when you send it. A second example picks a mini game idea first and has it built after your answer.
- **Agent settings follow the built-in defaults.** A model, effort or environment setting that is not written in `config.yaml` uses the default of the version you run, so a new default reaches existing workspaces too. This includes `env`: an agent whose `env` is left out now gets the default extra environment variables, so write `env: []` to pass none. Settings → Server marks the rows that follow the default and, on a row with a default whose value was changed or written, offers "Restore default". The update does not rewrite an existing `config.yaml`.

### Setup
- The default Codex models are `gpt-6.2-sol`, `gpt-6.2-astra` and `gpt-6.1-terra`. A workspace whose `config.yaml` lists its own models keeps them.
- The setup guide gives the Tailscale install command for macOS, Windows and Linux, so the AI that installs alpacawork can hand you the exact command.
- The AI that installs alpacawork writes in the language you write in, and says only why a step is needed and what to do.
- askmeclearly and doyourjob still download from `alpacakit/pocket-skills`, which is not public yet. Installing them in setup fails for anyone without access; skip them and go on. This is unchanged from 0.1.0-beta.12.

### Screens
- In a task's History, rows glide to their new place while an agent works, when a subtask finishes and when a question is answered, instead of jumping.
- On a computer, the coordinator's input and conversation stay left of a file or diff opened beside a task, instead of covering it.

### Fixes
- An opened task no longer shows its reload indicator again and again while an agent is only producing output.
- A first message sent while the coordinator is getting ready appears at the top of the conversation, without a blank gap above it.

## 0.1.0-beta.12

Settings now brings the desktop app, phone access and notifications together in one guide. This version also keeps working subtasks visible on the home list and improves reading beside the coordinator.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.0-beta.12`. There are no database or data format changes. From 0.1.0-beta.9 or earlier, follow "Check before updating" under 0.1.0-beta.10 with two differences: install `alpacawork@0.1.0-beta.12` in its step 4, and in its step 6 the list shows the data folder as `(existing)` and asks `Proceed? [Y/n]`.

### Setup
- askmeclearly and doyourjob still download from `alpacakit/pocket-skills`, which is not public yet. Installing them in setup fails for anyone without access; skip them and go on. This is unchanged from 0.1.0-beta.11.

### Screens
- **One guide for the app, phone and notifications.** Settings → App & phone (formerly Open on phone) shows how to install the desktop app, open alpacawork on your phone and turn on notifications, with browser-specific instructions. Phone connection includes a prompt to copy to your PC’s AI, with manual steps folded below it.
- On a computer, the coordinator's input and conversation narrow beside the reader as you widen it, then widen back when you make room again.
- The folded On hold heading no longer repeats its task count as a separate “Your turn” count.

### Fixes
- A working subtask appears under In progress even when its parent awaits your answer or review, is on hold or has failed. Work already shown by an In progress parent is not listed twice.
- On a phone, tapping a report's video or words takes focus out of the coordinator's input, allowing the keyboard to close. Tapping an empty part of a video's native controls bar can still leave the focus in the input.

## 0.1.0-beta.11

A new workspace now opens on a three-step setup (agents, recommended skills, first project) and then a welcome screen with examples to try, and installing takes one sentence pasted into an AI. Screens also keep up on large workspaces: a change reaches the list sooner, and writes no longer slow down as history grows.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.0-beta.11`. From 0.1.0-beta.9 or earlier, follow "Check before updating" under 0.1.0-beta.10 with two differences: install `alpacawork@0.1.0-beta.11` in its step 4, and in its step 6 the list shows the data folder as `(existing)` and asks `Proceed? [Y/n]`.

### Highlights
- **Three-step setup for a new workspace.** Choose the agents to use, install the recommended skills (askmeclearly, doyourjob, alpacawork-betterquality), and write the first project's policy from an editable default; a welcome screen with three examples follows. An existing workspace is not shown the setup.
- **Install by asking an AI.** The README now gives one sentence and a link to paste into an AI agent; the agent installs alpacawork and runs setup itself, without step-by-step approvals. Signing in to agents and the choices on the setup screen stay with you.
- **Faster on large workspaces.** Screens no longer wait for the whole project to be rebuilt after a change, and saving a change stays quick however long a task's history is.
- **Agents keep to your language.** Every AI conversation, members and continued conversations included, is told the language to reply in.
- **A member's result in History.** Each Request an owner sent to a member shows the reply folded under it.

### Setup
- A new workspace makes the usage data choice in setup's first step; the separate consent dialog is gone, and the setting sits at the end of Settings → Server.
- askmeclearly and doyourjob are downloaded from `alpacakit/pocket-skills`, which is not public yet. Until it is, installing them in setup fails for anyone without access to it; skip them and go on.
- The majority and try-and-keep add-ons are no longer part of alpacawork. Copies you installed stay as they are; `alpacawork skills update` updates the alpacawork and alpacawork-betterquality skills.
- The alpacawork-betterquality skill is rewritten: a clearer structure, reviews sized to the weight of each decision, a new agent for work that stops converging, and no retrospective part.
- `alpacawork setup` takes `--lang <tag>` and `-y`/`--yes`, and opens the screen in your browser when it finishes (`--no-open` to skip); `alpacawork uninstall` takes `-y`/`--yes`.
- The alpacawork skill says when an owner does the work itself, asks a member, or makes a child task.
- The README and guides are rewritten, with new pictures that show alpacawork on a PC as well as on a phone.

### Screens
- Every section of the home list opens and closes from its heading and is remembered, and rows keep their order when tasks change sections.
- A question card's choices can be picked, and the next message sent, while the coordinator is still answering.
- The mark beside a task's ID now puts the task's label into the input instead of copying the ID and title.
- The coordinator's conversation is tighter and leaves more room on a phone.
- History jumps glide to their row, and its marks sit on the rail at any zoom.
- The phone's offline sheet has one close button and a shorter text.
- A browser too old for the screen shows why instead of a blank page.
- Done, a question's choices and the send buttons no longer blink disabled during short waits; they dim only when a wait lasts a second.

### Fixes
- A fenced code block under a list item shows as code.
- The folded history of the coordinator's conversation counts messages instead of flashing "unread".
- The reading line in a task shows only while a read keeps someone waiting.
- A next-day expected report no longer widens the time view, and rows keep their height as the axis moves.
- The all-answered summary counts per round without repeating the total.
- The first message to a coordinator that had not started yet is no longer lost.
- "Sending soon" stays beside Undo in the folded conversation row while a message waits to be sent.

### License and security
- The usage data page now says that the developers' own totals dashboard, which only they can open, shows small counts as they are. Counts published outside still leave out groups of fewer than 10 PCs.

## 0.1.0-beta.10

Notifications now start 30 seconds after you leave the screen, a task's Files tab lists what you are meant to open apart from the agents' working files, and the README and guides are in English with Japanese versions beside them. Moving to this version from 0.1.0-beta.9 or earlier takes an uninstall and a new setup over your data instead of an update: read "Check before updating" first.

**Update:** not with Settings → Update or `alpacawork deploy` this time. From 0.1.0-beta.9, uninstall and set up again over your data, as "Check before updating" describes.

### Check before updating
- **Settings → Update does not offer this version, and `alpacawork deploy` cannot install it.** It describes its records of the installation and of updates in a new form that 0.1.0-beta.9 and earlier do not accept. On 0.1.0-beta.9, Settings keeps showing the version you have, `alpacawork deploy npm:alpacawork@0.1.0-beta.10` stops with `npm candidate could not be inspected: metadata_unknown`, and a deploy from a repository stops with `Unsupported target update capabilities`. Your installation and data are left as they were, and the version you have keeps working.
- **From 0.1.0-beta.9, uninstall and set up again over the same data folder.** Run these in a terminal, in order.
  1. Ask the coordinator to put the tasks with working agents on hold, and wait until none is working; the uninstall is refused while an agent is working. Then run `alpacawork workspace url` and note the port in `localUrl` and, if `publicUrl` is not `null`, the host in it with its port (`pc.example.ts.net:8443` from `https://pc.example.ts.net:8443/`). The new setup needs them to keep the same addresses.
  2. If `~/.config/alpacawork/` holds `env` (keys for agents) or `telemetry.json` (your usage data choice and this PC's ID), copy them to another folder with `cp -p`. The next step removes that folder.
  3. `alpacawork uninstall`, before you install the new version. Read its list of what it removes and keeps, note the folder on the "Keep Data" line (`~/alpacawork` unless you chose another), then press Enter. You do not need the `npm uninstall -g alpacawork` it shows at the end.
  4. `npm install -g alpacawork@0.1.0-beta.10`
  5. Put back the files from step 2: `mkdir -m 700 ~/.config/alpacawork`, then copy them into it with `cp -p`.
  6. `alpacawork setup --workspace <data folder> --port <port>`, adding `--public-host <host>` if step 1 gave one. Its list shows the data folder with "use existing data unchanged". Press Enter, then open the URL it shows.
  7. If you had installed the add-on skills, run `alpacawork skills update`; it installs all three again. Then ask the coordinator to resume the tasks you put on hold.

  The data folder is kept: your tasks, their values and history, Run results and `config.yaml`. Setup makes the automatic start, the program files and the alpacawork skill anew. Edits you made by hand to the skills the uninstall removes are lost; skills of your own are kept. Without step 5, agents start without the keys in `env`, the screen asks about usage data again, and choosing to send gives this PC a new ID, so what was sent under the old one can no longer be deleted from Settings.
- **From 0.1.0-beta.8 or earlier, update to 0.1.0-beta.9 first** (its release notes give the command), then follow the steps above.

### Highlights
- **Notifications start sooner after you leave.** You now count as away 30 seconds after the screen you last touched is hidden (another app, another tab or a locked phone), not only once the "Away when idle" time has passed. A result that arrives just after you switch away is pushed to your phone instead of waiting for minutes. Coming back within the 30 seconds keeps you present, and nothing changes while the screen stays in view.
- **The Files tab shows deliverables.** A task's files are split in two: Deliverables are the files the task's Deliverables field links, wherever they are, plus documents, images, videos and audio outside `work/`; Work files are the rest, which only agents use. The tab's number and its first list count the deliverables, with the linked files first under the names written in the field. "All" and "Other" are gone.
- **The coordinator's wait is counted in seconds.** Beside what the coordinator is doing, its message shows the time since you sent yours: "Command 32s" instead of "Command ×2".
- **Close a phone's task sheet by your thumb.** A round down-arrow above Done closes the task sheet, the same arrow that closes the conversation sheet, so you no longer reach for the × at the top.

### Setup
- The README and the guides (Getting started, The ideas behind alpacawork, Usage data) are now in English, with the Japanese versions in `README.ja.md` and `docs/ja/`. "Before you start" is part of Getting started.
- The usage data page is cut down to what you need to decide whether to send usage data, to stop it and to delete what was sent. Its per-field tables are gone; Settings and `alpacawork telemetry show` show the exact report.

### Fixes
- Clearing the coordinator's conversation no longer leaves it at "Could not start the coordinator." when one of the chosen launch options is left out, such as Codex without fast.
- A proposal you asked for now reaches you as a question you can answer: the alpacawork skill has an owner ask for your choice instead of reporting the task done with the choice written in its report.

## 0.1.0-beta.9

The update screen now says which version it installs, what changes and whether agents must finish first, and gives you an instruction for the coordinator to pause them. HTML inside Markdown documents is now drawn safely, as GitHub draws it.

**Update:** Settings → Update, or `alpacawork deploy npm:alpacawork@0.1.0-beta.9`

### Check before updating
- This version changes how Runs work with the server, so it installs only while no Run is unfinished. Before pressing Update, ask the coordinator to put the tasks with working agents on hold and let the running ones finish what they are doing; Update goes through once none is working. After the update, ask the coordinator to resume them. Do not cut running work short to get it through, and do not go back to an earlier version afterwards.
- Requests from an `alpacawork` command on another PC that does not match this server's CLI contract, as any from 0.1.0-beta.8 or earlier, are refused. When a command reports `CLI contract mismatch`, run the repair command shown in that error on that PC; it installs the server's version of the command and its skills. Then send again. If that PC runs its own server too and the refusal continues, update that server to the same version.

### Highlights
- **The update says what it installs.** Settings shows the new version next to the one you have, with a link to its release notes, and Update sits on that line. The confirmation shows "current → new", the notes link, and that you cannot go back afterwards. Progress names the version being downloaded, and a failure says whether the network or the disk was the cause and what to do.
- **Pausing agents for an update.** A version that needs every agent to finish says so before you press anything and offers "Copy the pause instruction": send it to the coordinator, which puts the working tasks on hold and lets running agents finish their turn. Update appears once none is working, and the finished update reminds you to ask the coordinator to resume them.
- **HTML in Markdown.** Supported HTML such as `<p align="center">`, `<b>`, `<details>`, tables and links is drawn as GitHub draws it; scripts, unsafe links and other tags are not, and web images still show their alt text instead of being fetched. On a phone, documents now offer the rendered/source choice too.

### Screens
- The empty project's start examples stand on a surface of their own, so the words above them no longer look like a row to tap; the conversation's opening examples look the same.
- The "No projects to show" page no longer flashes before the list loads.

### Fixes
- Retry on a failed task no longer shows an error after it has worked. A press that did not go through says "Your instruction for … didn't go through" with the task's ID and title, instead of calling every press an answer.
- A completion report must now have a body, so History always says what was done.
- The coordinator chooses its reply language the same way on the screen and in a conversation outside it.

## 0.1.0-beta.8

GitHub Copilot joins the supported agents, a new setup turns on only the agents that are signed in, and an agent that runs its own CLI can run the executable you choose. Six agent kinds are no longer supported. On a phone, the small sheets now close by their × and by their grip.

**Update:** Settings → Update, or `npm install -g alpacawork@0.1.0-beta.8`

### Check before updating
- opencode, Hermes, goose, Qwen, Amp and DeepSeek Harness are no longer supported. Before updating, delete every profile of kind `opencode`, `hermes`, `goose`, `qwen`, `amp` or `deepseek`, in Settings → Server or from `config.yaml` in the data folder. If one is left, alpacawork refuses to read its settings and names the kind and its YAML line until you remove it; it does not edit the file for you. Run history of those kinds stays readable.
- This version changes how Runs are recorded, so it installs only while no Run is unfinished. Do not stop Runs to get it through: update once they have ended on their own. After the update has finished, do not go back to an earlier version.

### Highlights
- **GitHub Copilot.** Copilot can now be an agent. It runs on a copy bundled with alpacawork and signs in through the GitHub CLI (`gh auth login`). It was checked on Linux. The supported agents are now Claude Code, Codex, GitHub Copilot, Grok Build, Antigravity and pi.
- **Only signed-in agents start on.** A new setup lists the agents it finds but turns on only those it can confirm are signed in: Claude Code, Codex and Copilot. Grok Build, Antigravity and pi start off until you turn them on. Settings you already have are not changed.
- **Choose an external agent's executable.** In Settings → Server, an agent that is signed out or whose executable is missing says what to do next. Open an agent that runs its own CLI to see the executable it runs and pick another one on the server's PATH (with its version), or enter an absolute path; in `config.yaml` this is `command`. A path that is missing or cannot run is refused, and alpacawork does not fall back to another one. Copilot runs only its bundled copy, so it has no executable to choose and `command` is refused for it. `alpacawork config get --check` shows each agent's sign-in state within 10 seconds, and for an agent that runs its own CLI also its executable, version and other candidates.
- **Phone sheets close like the others.** The model picker, the project menu, notification settings, the report input and the offline notice now have a visible × on a phone and close when their grip is pulled down. Their content scrolls under the head, so the × and the grip stay in reach in a long list.

### Setup
- On Windows 11 with WSL2, first setup is no longer refused as if alpacawork were in a sandbox. Data or settings in a Windows folder such as `/mnt/c` are refused with an explanation, in English or Japanese, before anything is written.
- `alpacawork uninstall` works after an update from the screen, also when the npm-installed launcher is older, and a later `alpacawork setup` picks up the same data again. Your database and files are kept. Changing an installed service's port with `alpacawork setup` no longer fails on a connection left open by its own check.
- The README covers what to know before installing, the first request from question to final report, and on WSL2, Node and the AI CLIs on the Linux side, nvm and keeping the terminal open. The setup guide your AI reads comes with the npm package.
- The README and the getting-started guide say that a phone or another PC opens the screen only through an HTTPS address, such as one from Tailscale Serve, and that notifications need it; a plain `http://` address shows a blank page or an error.

### Screens
- The Personal tab in Settings now says that its settings are shared by everyone using this server, and that only notification subscriptions belong to each device.

### Fixes
- Pressing **Send again** on a failed coordinator message no longer leaves another copy in the conversation each time: the message sent again takes the failed one's place, and the coordinator gets it once.
- An empty task list no longer draws its time lines across the first-request examples.

## 0.1.0-beta.7

A task's text files now open in the viewer that shows diffs, where they can be copied and downloaded, and GIFs, audio and more media show in a task. The coordinator says what it is doing while it works, and Settings, the model picker and the task list's time strips were redrawn.

**Update:** Settings → Update, or `npm install -g alpacawork@0.1.0-beta.7`

### Highlights
- **Text files open in the viewer.** A text file in the Files tab, or a link to one in a report, opens in the viewer that shows diffs: beside the file list on a wide computer, over the whole screen on a phone. Markdown, HTML and CSV files are drawn as documents, pages and tables (on a computer, with their source one click away); other text shows with line numbers and colours.
- **Copy and Download in the viewer.** An open file's head has Copy for its text and Download for the original file; a diff, or a file that cannot be read on the screen, has Download alone. The mark that copies the path now stands beside the path, and a table's own download mark is gone.
- **GIFs, audio and more media.** Reports and the Files tab show GIF, AVIF and other images, MOV video, and audio such as MP3 and WAV, and a report can embed them. A file the screen cannot show offers to save the original.
- **The coordinator says what it is doing.** While it works, its message names its recent work ("File read", "Web search", "Request to an agent ×2") instead of staying on "Working on it…".

### Setup
- The README and the guides are rewritten for first-time readers, with new pictures and a table of which document to read when. The getting-started page marks the notes meant for an AI that reads it to do the work for you.
- On npm, the README's pictures and links now work, and the package's description and keywords say what the repository says.
- From this version, a GitHub Release opens with what changed and what to check before updating, and folds the full list of pull requests below.

### Screens
- A dialog keeps its title, close button and tabs in place while its body scrolls, and Settings keeps one height from tab to tab. Every setting is one form of row, and the notification settings are switches instead of checkboxes.
- The model picker opens in line with its button on a computer and as a sheet on a phone, keeps each AI's name in view while its models scroll, and no longer marks models `default`. Its closed button names the AI only where two list the same model.
- The task list's time strips are calmer. A task waiting on you always shows when your turn began, or "From 10:30" at the strip's edge when that is off the screen; on a wide screen "now" is one line down the whole list; stretches where no one is at work are the quietest lines; and the row open in the reader is tinted.
- An empty project's starting examples each say what you will see. While they show, the conversation points to them; once a project has tasks, it offers four examples for ongoing work.
- On a phone, the grip at the top of the conversation sheet is twice as tall, and tapping it no longer shows the "Drag to resize" tip.

### Fixes
- On a phone, swiping a report and the app's other gestures no longer stop working after two fingers brush the screen and leave a zoom too slight to see.
- The buttons that open a task's state form no longer dim and turn off for a moment each time the connection is checked, for example when you come back to the tab.
- With only a file attached in the coordinator input, opening a task now puts that task's label in the input, and opening another switches it.
- Questions from agents repeat less: the alpacawork skill now has an owner show each picture and link once across a question's description and choices, and link what you can open, such as a pull request.

## 0.1.0-beta.6

Installation is now led by your AI, setup can change its port, public host and Node.js path later, and `alpacawork uninstall` removes an installation. Everything agents read is now in English.

**Update:** Settings → Update, or `npm install -g alpacawork@0.1.0-beta.6`

### Check before updating
- Sending a message from the reader no longer swipes its card away. Turn on the new Auto-swipe switch above the input to keep the old behaviour; a saved pin is not carried over.
- The launch prompt, the alpacawork skills and the field texts agents read are now English. The Japanese screen is unchanged.
- A question's recommended choice, its stop choice and "other" are now written as parts of the question, not as words in its text (`おすすめ:`, `→ 中止`, `それ以外`). Updated skills write the new form. A question still open at the update keeps its words but shows no choice buttons; answer it by writing.

### Highlights
- **`alpacawork uninstall`** removes the service, release files, installed skills and installation record, and keeps your data folder.
- **Setup can change an installation.** Run `alpacawork setup` again to approve a new port, public host (for phone access) or Node.js path. The port moves only while no Run is unfinished.
- **A file for the server's environment.** `~/.config/alpacawork/env` (`NAME=VALUE` lines, readable only by you) reaches the installed server after a restart, for agent keys and switches such as `DO_NOT_TRACK`.
- **Install through your AI.** The README gives one prompt, and your AI follows the setup guide in the alpacawork skill.
- **A fresh installation picks an AI you have installed** instead of Claude Code when only Codex is there.

### Setup
- Managed skills are linked into the folders Claude Code and Hermes read, also when Claude Code has no `~/.claude/skills` folder yet.
- The usage data page is rewritten for its readers and opens in the screen's language.

### Screens
- On a computer, a diff opens right of the task panel, which slides to the left. A file row shades whole when pressed, and side by side or stacked is chosen once for the whole diff.
- The task actions above the input explain themselves on hover.
- History no longer shows the "No agents running now" line.
- The "User instructions" field asks for the time with the date.

### Fixes
- Finishing or answering a review card opens the next task in the order the list shows now.
- After a reload, something you sent that the server already saved no longer shows "Cannot reach the server".

### Faster
- A task with a long History shows its rows at once instead of after about five seconds.
- A diff shows its text before its colours load, and diffs download compressed.
- Large histories and returns are read much faster.

## 0.1.0-beta.5

Usage data moves to version 2, the update confirmation says plainly what it does, and many screens were redrawn to read and behave alike.

**Update:** Settings → Update, or `npm install -g alpacawork@0.1.0-beta.5`

### Check before updating
- Agents that check the screen now open it with `?agent=1`. `?peek=1` no longer works: change skills or scripts that use it.
- Fields that come with the app can no longer be edited or deleted (`field set` / `field delete` refuse with `field_locked`); only whether they are required can be changed.
- A question whose choices start with the same word is refused; rename the later choice.

### Highlights
- **Usage data version 2.** A PC that chose to send usage data sends one report a day with a random install ID, and what it sent can be deleted. People who already agreed are asked again.
- **Clearer update confirmation.** It says what Update does, whether working agents keep going, and which skills it overwrites.
- **Why a Run failed is shown.** `run get` on a failed Run carries the agent's own error words, and processes a Run leaves behind are stopped when it ends.
- **Pages from this version explain themselves after the next update**: they say why the workspace cannot be shown and reload when they can, instead of an error that Retry could not fix.
- **Claude defaults to opus at medium effort** in new workspaces (fable is the other choice).

### Screens
- English screens read like English software (child tasks are now "subtasks"); Japanese screens call the AI エージェント.
- Status messages, tabs, menus and the model picker share one look; the model picker no longer jumps.
- On a computer, the conversation pane's controls moved to its head.
- Project fields light their whole row and open as one block.

### Fixes
- Checking the screen as an agent no longer silences your notifications.
- Pressing Up in the coordinator input no longer jumps over an empty line.
- The docked reader no longer shrinks while a finished task is read again.

### Faster
- Live updates do less work, and a pressed task shows its head at once with its History right after.

### License and security
- alpacawork is MIT licensed, and the package ships THIRD-PARTY-NOTICES.
- SECURITY.md says how to report a vulnerability.
