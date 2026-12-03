# Checklists

A task's checklist holds the checks the result must pass before it is finished. Each item has one way to verify it and keeps every OK and NG sent to it. The analysis of time, tokens and send-backs reads only what Runs send here, so a result never sent, or an NG without its cause, is lost to it. Each command's options and who may run it are in `alpacawork <group> <verb> -h`.

A catalog check has a `K` ID (`K12`). Adding it to a task makes an item with a `C` ID within that task (`C3`), and every later command on the checklist (`ok`, `ng`, `test`, `result`, `reopen`, `drop`, `task request --review`) takes the `C` ID.

## Build the checklist (owner)

Build it when you start the task, and add to it when a new requirement appears.

1. **Required checks.** Pick out every check that the user's words, the request and the project policy require, whether named by ID or written in words. Add a catalog check with its source: `checklist add K12 --source instruction` when the user's words or the request require it, `--source policy` when only the policy does. One `--source` applies to the whole call. `instruction` records the request your Run took in; when it took in more than one, name the one with `--because <ID>`.
2. **Catalog.** `check list` shows the top folders, each with when it is needed. Open only the fitting ones with `check list --under <folder>`, read a candidate with `check get K12` when its "when" is not enough, or search with `check list --search <words>`. Add every check whose "when" fits this task: `checklist add K12 K31`.
3. **Missing from the catalog.** Add a task-only item: `checklist add --new --text "<state to reach>" --pass "<pass condition>" --how test|review|self [--command …] [--path <catalog folder>] [--source …]`. If the reply's `similarChecks` has the same check, add that ID and drop the new item; if `similar` has the same item in another task, register the check (below).

## Writing items

- An item is a state of the finished result, the condition under which it passes, and one way to verify it. Work steps ("build X", "investigate Y") belong to your plan; a person's judgment (acceptance, a choice) stays a question.
- Each item, and each catalog check, covers one kind of fault. Split conditions that are checked in different ways or at different times, or that need different kinds of fix (how a screen looks, how its code is built); keep the rest in one pass condition and name the failed detail in the NG's note. No two checks cover the same fault: the analysis counts NGs per check, so a mixed check hides which kind failed and an overlap counts one fault twice.
- Choose the way by who can tell a bad state: `test` when a command's exit code decides; `review` when a member placed on the task judges; `self` when the agent doing the work checks the real thing. A check you judge from other AIs' answers, such as audience stand-ins', is `self`, and the owner sends its result.
- An item cannot be edited. To replace one, add the corrected item and drop the old one with `checklist drop C3 --reason …`. Adding a catalog check that is already on the checklist changes nothing (`alreadyAdded`).
- Drop an item only when it no longer applies, never to make the result pass. An item from the user's own words is dropped only after the user approves; cite their answer with `--because`.

## Register a check in the catalog

Register a check when the same check was needed in two tasks or requests (seen in `similar` or in the other task's checklist), or when its absence let a fault through. A check needed once stays task-only, and items already added stay as they are.

- Search first, and reuse an existing ID with the same meaning.
- `check add --path <folder> --text … --when … --pass … --how … [--command …] --from <task IDs> --expected-revision <your project's revision>`. Your project's revision, and the global revision (`project: null`), are the `revision` values under `projects` in `check list`. Use the narrowest folder in `check list` whose "when" fits, and create one with `check folder` only when none does. The check is stored in your project, also when the folder exists only in an ancestor or the global catalog. Write `--when` so that a later owner can decide from it alone.

### Global checks

The global catalog acts as the topmost parent of every project: `check list` reads your project, its ancestors and the global catalog, not other projects. A check reaches the global catalog only by promotion. Promote without asking the user when the conditions below are met; the promotion shows as one line in the history, and a person undoes a wrong one.

- **The reply of `check add`.** `similar` lists matches you can read. If one is the same check: link yours to it when it is global (below); when it is in your project or an ancestor, use its ID and ask a person or the coordinator to delete yours. `promotionCandidates` lists matches in other projects.
- **Promote** when a candidate is the same check as yours: `check promote K12 K31 --text … --when … --pass … --fit K12@3="…" --fit K31@5="…" [--how …] [--path …] --expected-revision <global revision>`.
  - Sources: one check per project, from two or more projects including yours, and not only a parent and its child (the child uses the parent's ID). Your check must already meet the registration rule above.
  - Write the text, "when" and pass condition so that they hold for every source, without losing what one required or widening "when". Each `--fit` gives the source's `revision` you read and one line on how that project verifies it. If a source changed, the error's `detail.check` shows it: compare again and rewrite that `--fit`.
  - `--how` and `--path` are needed when the sources differ; the path must be a folder of the global catalog or of a source project.
- **Link** your check to an existing global check with the same meaning: `check promote K77 --to K50 --fit K77@2="…" --expected-revision <global revision>`. Until it is linked, put only your project's check on tasks. A project has at most one check following each global check.
- **Following checks.** A linked check and its global check are one row: either ID works, with your project's way to verify and command, and the text is fixed in the global check. In a project with no following check, `check override K50 --how-text "<one line>" [--command …] --expected-revision <your project's revision>` creates one; a global `test` check needs this command before `checklist add` accepts it. Changing `--how`, editing an existing following check, `check unfollow` and deleting are for a person or the coordinator.

## Send results

Do not pass `--version` or `--generation`: the CLI pins them when the check starts (a review request pins them for its reviewer). Only `checklist result`, for a program that runs the test itself, takes them, read from `checklist get C3` before the run. A result from a check started before the item's latest NG or reopen only goes into the history.

| Way to verify | Who sends OK | How |
|---|---|---|
| `test` | owner or member | Wrap the command: `checklist test C3 -- pnpm test:quick`. It sends OK on exit code 0 and NG otherwise, and records the command and the commit. `checklist ok` is refused for a test item. |
| `review` | only the member named for the item | The owner names the items in a request to a placed member: `task request --agent <member placement> --review C5,C6`. The member sends `checklist ok C5` or `checklist ng C5` for each. After fixing an NG, the owner names the item again in the next request to the same reviewer. |
| `self` | owner or member | `checklist ok C3` after checking the real thing. |

- `checklist ok` and `checklist ng` need `--note`: one line that starts with what you found or what fails, then the evidence. The screen shows it with the result, sometimes only its start.
- Any Run of the task may send `checklist ng C3`. After an NG or a reopen, only a new check changes the item: run `test` or `ok` again, or send a new review request.
- Before a question or an end report, read `checklist get` and settle the items due by then. Say in the report which items are unchecked or NG and why (for example, a check due after the merge).

## After a send-back

A send-back is a `fix` or `redo` decision on your result, or an instruction that arrives while your result awaits review or after it was accepted. Before fixing, tie the fault to an item:

- An item covers it: `checklist ng C3` when it is known to fail, otherwise `checklist reopen C3`.
- No item covers it: add one, from the catalog if it has the check. If the same check was missed in another task before, also register it.
- When the Run took in more than one request, return or instruction, pass `--because <ID>` on the NG, reopen or add: the decision's `log` ID from `task get --task <task> --include reasons`, or the ID of the request or answer. Otherwise the server records the cause itself.
- A child's items are reset by the child's own Run, not by the parent.
