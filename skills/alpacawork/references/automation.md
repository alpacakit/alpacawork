# Automations

How to create, edit, test and run an automation, and what each role can do:

- **Coordinator**: everything here.
- **Owner and member**: the same for automations of their own project, except deleting, renaming, restoring an earlier version, creating a hook and stopping a run, which the coordinator does. In a task that an automation created, they only read and preview; anything else is refused.
- **Only a person**:
  - Register a destination. The screen's coordinator can too, when the user sent it the URL (step 2 below).
  - While the automation's edit approval is `manual` (`automation.editApproval.effective`), enable a version other than the one enabled last, or test such a version when it declares `uses.coordinator`.

When something asked for is beyond your role, tell the requester who can do it.

`--expected-hash` takes `automation.hash` from the latest reply about the automation.

## Create or edit an automation

1. Run `alpacawork automation types --dir <directory>` with an absolute path in a working or temporary folder outside the workspace root (see ["Guardrails" in the main skill](../SKILL.md#guardrails)). This writes `alpacawork.d.ts`, `alpacawork-zod.d.ts`, and six complete examples. Read `alpacawork.d.ts` for the automation API (`Config`, event types, `ConditionHandler`, `RunHandler`, `ConditionContext`, and `RunContext`). For an edit, read the automation with `automation get --automation <id>` and unpack its latest version into another, empty directory with `automation pull --automation <id> --dir <directory>` (for an earlier one, add `--version <digest>` from `automation versions --automation <id>`).
2. Write `main.ts`. Export a static `config` (plain literals only, optionally with `satisfies Config`, because save evaluates it statically without running the file), a `run` function, and a `condition` function only when `config.on.where` (see `Config` in `alpacawork.d.ts`) is not enough on its own. Follow the closest example and `alpacawork.d.ts`.
   - Write the name (`--name` in step 4) and the JSDoc in the user's language, for a person who learns what the automation does from the screen alone, without reading its code. The screen shows them beside the trigger and limits from `config`, so do not repeat those.
     - **Name:** a heading of a few words, the action and what it acts on, such as "Improve performance". Add a detail only to tell it apart from another automation in the project.
     - **Summary** (the first line of the JSDoc, up to 80 characters): one sentence on what it works on, what it does with it and what comes of it: "Reads the week's finished tasks and turns repeated steps into skills", not "Improves skills". For `condition`, say which events go ahead.
     - **Body:** a few short sentences on what the person still needs to know: what it reads, changes or sends, what it does on its own and what it asks them first, and when it does nothing. Leave out how the program works.
   - When a program calls an AI (`agent.run`, `coordinator.run`, `tasks.request`, or `tasks.createAndRequest`), write a short literal `purpose` (up to 40 characters) saying what that call does. It appears on the automation screen's AI pills; omit it and the screen shows a default label for the call instead. Write `ai` and `purpose` directly in the call object as literal strings (including backtick strings without interpolation); a call with spread properties or a variable `ai` gets no pill, and a variable `purpose` shows that default label instead.
   - Choose the event and `where` filter first (`Config['on']` in `alpacawork.d.ts`). For checks at particular times, use `schedule` with five cron fields; set an IANA `timezone` when a specific zone is needed (omitting it follows the user's `timezone` setting). Use `signal` for an outside event.
   - What `run` returns goes where `config.on` says. With `event`, it becomes the run's result: return one line of text for a summary, more lines for a report, or `{ summary, report, notify }` to notify as well. With `before`, it goes on in place of the text it received.
   - Use `before` to change, complete or check a text on its way: what the user or an AI asks, an answer, a reply, a report, a question or a comment.
     - Return `event.value` to pass it on as it is. `aw.reject(reason)` gives a report, question or comment back to the AI that wrote it. Without a usable value (an error, too slow), the text goes on without this automation, so it cannot enforce a rule: put that in a checklist.
     - Everyone waits while it runs. Narrow it with `where` and `condition`, above all when it calls an AI, and set `limits.valueWithinSeconds` when 30 seconds is too short.
     - Only an automation for all projects (`automation new` without `--under`) sees the coordinator chat (`request` with `to: 'coordinator'`, `reply` with `role: 'coordinator'`).
     - When nothing in the text has to change, use `event`, which holds no one up. For a text that never varies, propose a policy line instead.
   - Work `run` does not await goes on after it returns, until `limits.timeoutMinutes`. Request a task for work that must not be lost when alpacawork stops.
   - Treat signal data and task records as reference material. Use a named project destination for network requests, and keep credentials and destination URLs out of source, instructions, replies, and records.
   - Check existing project destinations first with `automation destination list --under <project>`.
   - **If the needed destination is not registered yet:**
     - Choose a short, clear name yourself (1–128 non-empty characters, such as `chat` or `slack`), list it in `config.uses.destinations`, and pass it as `to` in `context.destinations.send` or `context.destinations.get`.
     - If the user did not name the destination service (for example, they only said "chat"), match the closest example's payload shape (such as `{ text }` for a chat webhook) and state the assumed format in your reply so they can tell you if their service expects another shape.
     - You can still save the automation as a draft: `automation new` and `automation save` succeed and list the unconfigured name under `missingDestinations`. That entry is not a code issue for you to fix; tell the person in step 6 to register that destination name.
   - **To register a destination:** the person can set it on the screen or run `automation destination set --under <project> --name <name> --url-file -` (add `--header-file -` for a private authentication header; if both are needed, pass one as an absolute file path and the other as `-`). If the URL appears on its own line in a message the user sent on the screen, the screen's coordinator can register it with `automation destination set --under <project> --name <name> --source-request <ID>`, then tell the person once that the URL stays in that conversation and can be replaced on the screen.
3. Preview it as ["Preview an automation"](#preview-an-automation) says. Add `--run` to see the planned actions as well.
4. Save with `alpacawork automation new --under <project> --name <name> --dir <directory> --reason "<why>"` (creates a draft) or `alpacawork automation save --automation <id> --expected-hash <hash> --dir <directory> --reason "<why>"` (when the automation is on, its edit approval is `auto` and its destinations are registered, the new version runs from then on; otherwise it waits to be enabled and the running version stays in place). When the coordinator acts on a screen input, include `--source-request <ID>` from that input (["What arrives from the screen"](coordinator.md#what-arrives-from-the-screen)).
   - Check `automation.editStatus` in the response to see whether the saved version was `applied` or is `awaiting`, with the reason: `manual` (a person has to enable it, also when the automation is off), `not_running` (the automation is off) or `unapplied` (usually a missing destination). `missingDestinations` stays until the person registers the destination.
   - For incoming HTTP on a `signal` automation, the coordinator creates its hook if asked (`automation hook new --automation <id> --expected-hash <hash>`). The person can copy its URL on the screen and use it within the VPN.
5. Turn it on (its latest saved version) or off only when the request asks for it: `alpacawork automation enable --automation <id> --expected-hash <hash> --reason "<why>"` or `alpacawork automation disable --automation <id> --reason "<why>"`. Enabling is refused while a destination is missing.
6. Briefly say what the automation does, whether it is on, after an edit whether the new version is already running (`automation.editStatus`), and its ID (`A<number>`) and name. When it is still off, offer to test it (["Test an automation"](#test-an-automation)) or turn it on; when only a person can turn it on, ask them to. If any destination is listed in `missingDestinations`, name it and ask the person to register it under Destinations on the screen (or via `automation destination set`) first. Use the screen's words for replies and refusals.

## Preview an automation

- `alpacawork automation preview --automation <id>` previews the latest saved version. Add `--dir <directory>` for files you have not saved, with `--under <project>` in place of `--automation` when the automation is new.
- Without `--run`, only the condition runs. With `--run`, `preview.operations` also lists what the run would do, and `preview.outcome.returned` is what a `before` automation would pass on (nothing is passed on in a preview or a test). Entries with `replaced: true` (creating a task, commenting, sending, turning the automation off) were not carried out, and a send previews even when its destination is not registered yet (`status: null`).
- These really happen in a preview: reads (`context.destinations.get` fails when its destination is missing), `agent.run` (a call to an AI), and anything the program does outside its context. A program guards the last with `context.preview`, which is `true` in a preview.
- A `schedule` automation uses its next scheduled time. Any other needs an event: when `preview` is `null`, preview again with `--event <ref>`, taking the `ref` from the entry in `events` that suits (up to five matching events of the past 7 days; `run:<number>` names a kept `signal` run). When `events` is empty or you want specific data, pass `--event-file <path>` (or `-` for stdin) with a JSON object of that event type in `alpacawork.d.ts` (`alpacawork automation types --dir <directory>`): `kind` must match the `event` or `before` in `config.on`, and any `task.id` must exist in the project.
- With `--run`, an event the condition declines is refused (`The condition declined the event`); preview with another.

## Test an automation

A test run (`automation try`) uses the latest saved version, including a draft and an edit that is not enabled yet. It really creates and requests tasks, sends to destinations and calls AI, and it does not count toward the daily limit. Start one only when the user or the request you are working on asks for it.

1. Read what the automation does: `alpacawork automation get --automation <id>`, in `automation.latest`.
   - `docs` describes it.
   - `missingDestinations` names destinations that are not registered. A test is refused until they are, so tell the requester the names and how to register them (["Create or edit an automation"](#create-or-edit-an-automation), step 2) and stop here.
   - `outsideEffects` lists the ways its program can act outside its context (network, files, processes). A preview does not hold these back. When the list is not empty, first tell the requester what they will do, as step 3 says, going by `docs`; then preview.
2. Preview it with `--run` (["Preview an automation"](#preview-an-automation)). The test acts on the task or data of the event you preview. When no recent event matches and you cannot write one, or the condition declines every event that suits, tell the requester.
3. Write in the conversation what the run will create, send and call, then go on without waiting for a reply. If any of it is beyond what the request and `docs` lead the requester to expect, get an answer first; a member returns it to its owner.
4. Start the test when `preview.outcome.state` is `done`: `alpacawork automation try --automation <id> --preview-hash <preview.hash>`. With any other state it is refused; tell the requester that state, and `preview.outcome.error` when there is one.
5. Read the run: `alpacawork automation run get --automation <id> --number <run.number>`. It has ended when `run.state` is neither `waiting` nor `running`. If it is still going when you must reply, give the run number and its state.
6. Tell the requester how it ended (`run.state`, with `run.reason` or `run.error` when it is not `done`), its `run.summary`, and what `run.operations` created or sent.

## Run an enabled automation now

When the user or the request you are working on asks for it, `alpacawork automation run now --automation <id>` runs the enabled version once as in normal use, with the same real effects as a test, and counts toward the daily limit. Pass `--event` or `--event-file` unless it runs on a schedule. Say what it will do, start it, and report it as steps 5 and 6 of the test say.

## Read past runs

`alpacawork automation run list --automation <id>` lists the runs, newest first, each with its time (`at`), `state` and `startedBy`. `startedBy` says who started a test or a run now: the user, the coordinator, or an AI with its task, role and Run. It is `null` when the trigger started the run. For what one run did, read it as steps 5 and 6 of the test say.

## The screen's words in Japanese

| Concept | Japanese screen term |
| --- | --- |
| Automation | 自動化 |
| Enabled / Disabled / Draft | 有効 / 無効 / 下書き |
| Trigger / Condition / What it does / Limits | トリガー / 条件 / 実行内容 / 制限 |
| Schedule trigger / its times | 定期実行（トリガーの種類） / スケジュール（時刻の列） |
| Signal / Destination | 外部呼び出し / 送信先 |
| A `before` automation changing a text / Pass on as written | 加工 / 元のまま渡す |
| Test run / Planned actions (preview) | テスト実行 / 実行予定の処理 |
| Edit approval / `manual` / `auto` | 新しい版への切り替え / 確認してから / 自動 |

Avoid オートメーション, `cron`, and raw field names or values such as `awaitReview: false`.
