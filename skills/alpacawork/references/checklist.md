# Checklists

A task's checklist holds the checks the result must pass before it is finished. Each item has one way to verify it and keeps every OK and NG sent to it. The analysis of time, tokens and send-backs reads only what Runs send here, so a result never sent, or an NG without its cause, is lost to it. Each command's options and who may run it are in `alpacawork <group> <verb> -h`.

Commands come in two groups. `task checklist` works on one task's checklist. `checklist` keeps the checks to reuse: each project's own, and the global ones every project can use. A check to reuse has a `K` ID (`K12`). Adding it to a task makes an item with a `C` ID within that task (`C3`), and every later command on the checklist (`start`, `ok`, `ng`, `test`, `reopen`, `exclude`, `task request --review`) takes the `C` ID.

## Build the checklist (owner)

Build it when you start the task, and add to it when a new requirement appears.

1. **Required checks.** Pick out every check that the user's words, the request and the project policy require, whether named by ID or written in words. Add a check with its source: `task checklist add K12 --source instruction` when the user's words or the request require it, `--source policy` when only the policy does. One `--source` applies to the whole call. `instruction` records the request your Run took in; when it took in more than one, name the one with `--because <ID>`.
2. **Checks to reuse.** `checklist list` shows the top folders, each with when it is needed. Open only the fitting ones with `checklist list --under <folder>`, read a candidate with `checklist get K12` when its "when" is not enough, or search with `checklist list --text <part of the wording>`. Add every check whose "when" fits this task: `task checklist add K12 K31`.
3. **No check to reuse.** Add a task-only item: `task checklist add --new --text "<state to reach>" --pass "<pass condition>" --how test|review|self [--command …] [--path <folder>] [--source …]`. If the reply's `similarChecks` has the same check, add that ID and exclude the new item; if `similar` has the same item in another task, register the check (below).

## Writing items

- An item is a state of the finished result, the condition under which it passes, and one way to verify it. Work steps ("build X", "investigate Y") belong to your plan; a person's judgment (acceptance, a choice) stays a question.
- Each item, and each check to reuse, covers one kind of fault. Split conditions that are checked in different ways or at different times, or that need different kinds of fix (how a screen looks, how its code is built); keep the rest in one pass condition and name the failed detail in the NG's note. No two checks cover the same fault: the analysis counts NGs per check, so a mixed check hides which kind failed and an overlap counts one fault twice.
- Choose the way by who can tell a bad state: `test` when a command's exit code decides; `review` when a member placed on the task judges; `self` when the agent doing the work checks the real thing. A check you judge from other AIs' answers, such as audience stand-ins', is `self`, and the owner sends its result.
- An item cannot be edited. To replace one, add the corrected item and exclude the old one with `task checklist exclude C3 --reason …`. Adding a check that is already on the checklist changes nothing (`alreadyAdded`).
- Exclude an item only when it no longer applies, never to make the result pass. An item from the user's own words is excluded only after the user approves; cite their answer with `--because`.

## Register a check to reuse

Register a check when the same check was needed in two tasks or requests (seen in `similar` or in the other task's checklist), or when its absence let a fault through. A check needed once stays task-only, and items already added stay as they are.

- Search first, and reuse an existing ID with the same meaning.
- `checklist set --path <folder> --text … --when … --pass … --how … [--command …] --source-tasks <task IDs> --expected-revision <your project's revision>`. Your project's revision, and the global revision (`project: null`), are the `revision` values under `projects` in `checklist list`. Use the narrowest folder in `checklist list` whose "when" fits, and create one with `checklist folder set` only when none does. The check is stored in your project, also when the folder exists only in an ancestor or among the global checks. Write `--when` so that a later owner can decide from it alone.

### Global checks

The global checks act as the topmost parent of every project: `checklist list` reads your project, its ancestors and the global checks, not other projects. A check becomes global only by promotion. Promote without asking the user when the conditions below are met; the promotion shows as one line in the history, and a person undoes a wrong one.

- **The reply of `checklist set`.** `similar` lists matches you can read. If one is the same check: make yours follow it when it is global (below); when it is in your project or an ancestor, use its ID and ask a person or the coordinator to delete yours. `promotionCandidates` lists matches in other projects.
- **Promote** when a candidate is the same check as yours: `checklist promote K12 K31 --text … --when … --pass … --fit K12@3="…" --fit K31@5="…" [--how …] [--path …] --expected-revision <global revision>`.
  - Sources: one check per project, from two or more projects including yours, and not only a parent and its child (the child uses the parent's ID). Your check must already meet the registration rule above.
  - Write the text, "when" and pass condition so that they hold for every source, without losing what one required or widening "when". Each `--fit` gives the source's `revision` you read and one line on how that project verifies it. If a source changed, the error's `detail.check` shows it: compare again and rewrite that `--fit`.
  - `--how` and `--path` are needed when the sources differ; the path must be a folder of the global checks or of a source project.
- **Follow** an existing global check with the same meaning: `checklist follow K77 --to K50 --how-text "<how your project verifies it>" --expected-revision <your project's revision>`. Until K77 follows it, put only your project's check on tasks. A project has at most one check following each global check.
- **Following checks.** A following check and its global check are one row: either ID works, with your project's way to verify and command, and the text is fixed in the global check. In a project with no check of its own, `checklist follow --to K50 --how-text "<one line>" [--command …] --expected-revision <your project's revision>` creates the following check; a global `test` check needs this command before `task checklist add` accepts it. Changing `--how`, changing how an existing following check verifies (`checklist follow K77 …` without `--to`), `checklist unfollow` and deleting are for a person or the coordinator.

## Send results

An item's round lasts from its last NG or reopen (or from when it was added) to the next one. A result belongs to the round pinned when its check began: as `test` starts the command, as you send `ok` or `ng`, or for a reviewer, as the review request was made. A result for an earlier round only goes into the history.

| Way to verify | Who sends OK | How |
|---|---|---|
| `test` | owner or member | Wrap the command: `task checklist test C3 -- pnpm test:quick`. It sends OK on exit code 0 and NG otherwise, and records the command and the commit. `task checklist ok` is refused for a test item. |
| `review` | only the member named for the item | The owner names the items in a request to a placed member: `task request --agent <member placement> --review C5,C6`. The member sends `task checklist ok C5` or `task checklist ng C5` for each. After fixing an NG, the owner names the item again in the next request to the same reviewer. |
| `self` | owner or member | `task checklist ok C3` after checking the real thing. |

- When you start the work to make items hold, run `task checklist start C3 C4` with every item that work serves. The next OK or NG of each item ends its time, and the screen and the analysis show it. After an NG or a reopen, start again when you start the fix. The owner starts review items too; a reviewer does not. A start while the item's last start has no OK, NG or reopen yet changes nothing. If you notice you forgot a start, leave that round without one: a late start records too little time.
- `task checklist ok` and `task checklist ng` need `--note`: one line that starts with what you found or what fails, then the evidence. The screen shows it with the result, sometimes only its start.
- Any Run of the task may send `task checklist ng C3`. After an NG or a reopen, only a new check changes the item: run `test` or `ok` again, or send a new review request.
- Before a question or an end report, read `task checklist get` and settle the items due by then. Say in the report which items are unchecked or NG and why (for example, a check due after the merge).

## After a send-back

A send-back is a `fix` or `redo` decision on your result, or an instruction that arrives while your result awaits review or after it was accepted. Before fixing, tie the fault to an item:

- An item covers it: `task checklist ng C3` when it is known to fail, otherwise `task checklist reopen C3`.
- No item covers it: add one, reusing a check if one fits. If the same check was missed in another task before, also register it.
- When the Run took in more than one request, return or instruction, pass `--because <ID>` on the NG, reopen or add: the decision's `log` ID from `task get --task <task> --include reasons`, or the ID of the request or answer. Otherwise the server records the cause itself.
- A child's items are reset by the child's own Run, not by the parent.
