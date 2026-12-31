# Checklists

A task's checklist holds the checks the result must pass before it is finished. Each item has one way to verify it and keeps every OK and NG sent to it. The analysis of time, tokens and send-backs reads only what Runs send here, so a result never sent, or an NG without its cause, is lost to it. Each command's options and who may run it are in `alpacawork <group> <verb> -h`.

Commands come in two groups. `task checklist` works on one task's checklist. `checklist` keeps the checks to reuse: each project's own, and the global ones every project can use. A check to reuse has a `K` ID (`K12`). Adding it to a task makes an item with a `C` ID within that task (`C3`), and every later command on the checklist (`start`, `ok`, `ng`, `test`, `reopen`, `exclude`, `link`, `task request --review`) takes the `C` ID.

## Build the checklist (owner)

Build it before the work it judges: at the start of the task, when a new requirement appears, and when the work moves to a different kind (for example design, then code, then a screen, then its wording), before the work it brings. A reusable check's "when" is written by kind of work, so a check that did not fit at the start can fit later. Then check what you built against the items ([When to check](#when-to-check)).

1. **Required checks.** Pick out every check that the user's words, the request and the project policy require, whether named by ID or written in words. Add a check with its source: `task checklist add K12 --source instruction` when the user's words or the request require it, `--source policy` when only the policy does. One `--source` applies to the whole call. `instruction` records the request your Run took in; when it took in more than one, name the one with `--because <ID>`.
2. **Checks to reuse.** `checklist list` shows the top folders, each with when it is needed. Open only the fitting ones with `checklist list --under <folder>`, read a candidate with `checklist get K12` when its "when" is not enough, or search with `checklist list --text <part of the wording>`. Add every check whose "when" fits this task: `task checklist add K12 K31`. One whose "when" names a point, such as "before it is published", fits only the task that reaches that point.
3. **No check to reuse.** Add a task-only item: `task checklist add --new --text "<state to reach>" --pass "<pass condition>" --how test|review|self [--command …] [--path <folder>] [--source …]`. Give `--path` the `checklist list` folder whose "when" fits it, so the user sees it under that folder with related checks; without one it is listed among the task-only checks. If the reply's `similarChecks` has the same check, add that ID and exclude the new item.

When a check applies to specific deliverables, link them with `task checklist link <deliverable ID> --item <C ID>` (`--remove` to unlink).

## Writing items

- An item is a state of the finished result, the condition under which it passes, and one way to verify it. Work steps ("build X", "investigate Y") belong to your plan; a person's judgment (acceptance, a choice) stays a question.
- Each item, and each check to reuse, covers one kind of fault. Split conditions that are checked in different ways or at different times, or that need different kinds of fix (how a screen looks, how its code is built); keep the rest in one pass condition and name the failed detail in the NG's note. No two checks cover the same fault: the analysis counts NGs per check, so a mixed check hides which kind failed and an overlap counts one fault twice.
- Choose the way by who can tell a bad state: `test` when a command's exit code decides; `review` when a member placed on the task judges; `self` when the agent doing the work checks the real thing. A check you judge from other AIs' answers, such as audience stand-ins', is `self`, and the owner sends its result.
- An item cannot be edited. To replace one, add the corrected item and exclude the old one with `task checklist exclude C3 --reason …`. Adding a check that is already on the checklist changes nothing (`alreadyAdded`).
- For a result people use or read, write the check by the kind of trouble the user would meet, not by the screen or part where it happened, and its pass condition by what the user can tell or do in that situation. Give an AI that checks it what the user wants to do, in the words of the request, not words taken from the result.
- Exclude an item only when it no longer applies or the user has answered to finish without it, never to make the result pass. An item from the user's own words is excluded only after the user approves. When the user's answer is the reason, cite it with `--because`.

## Edit or delete reusable checks and update folders

Owners and members can manage their own project's checks, folders and links to global checks. Changes to reusable checks leave items already added to tasks intact. For `--expected-revision`, use the current `revision` under `projects` in `checklist list` for the project you are changing.

- **Edit a check.** Use `checklist set --check K12` with the fields to change, `--expected-revision` and `--reason`. For a check that follows a global one, see [Global checks](#global-checks).
- **Delete a check.** Deletion needs the user's approval by default ([Approval defaults](../SKILL.md#approval-defaults)). Once approved, use your project's check ID in `checklist delete K12 --expected-revision <revision> --reason "<why>"`.
- **Create a folder or change its description.** Use `checklist folder set <path> --when "<when it applies>" --expected-revision <revision> --reason "<why>"`. Child projects inherit the description unless they have their own for that path. The ancestor's description stays unchanged. No caller can edit a global folder with this command.

If a change is outside your authority, report the target and the change needed to the requester. Members return it to their owner.

## Register a check to reuse

Register a check only when the user asks you to register one or to keep a rule from now on that a result can be checked against. Any other check stays task-only, and items already added stay as they are. Where a rule that is not a check goes is in [Where lasting rules go](../SKILL.md#where-lasting-rules-go).

- Search first, and reuse an existing ID with the same meaning.
- Register it with `checklist set --path <folder> --text … --when … --pass … --how … [--command …] --source-tasks <task IDs> --source instruction --expected-revision <your project's revision> --reason "<why>"`.
  - `--path`: the narrowest folder in `checklist list` whose "when" fits. Create one only when none fits. The check is stored in your project (the coordinator names it with `--project`), also when the folder exists only in an ancestor or among the global checks.
  - `--source-tasks`: at least one task of the project the check is stored in. When the user stated the rule outside a task, give one it applies to.
  - `--when`: the kind of work the check fits, written so that a later owner can decide from it alone; not "every turn" or "every change". When the check is due at a point other than before the result is final, name that point too (for example "before it is published").
  - `--source instruction`: always pass it, to record that the user asked for the check; without it, the list marks the check as registered on an AI's own judgment.

### Global checks

The global checks act as the topmost parent of every project: `checklist list` reads your project, its ancestors and the global checks, not other projects. A check becomes global only by promotion. Only a person, the coordinator or an owner can promote checks, and only when the user asks for a global check. Only a person or the coordinator can edit or delete a global check. The global revision is the `revision` for `project: null` in `checklist list`.

- **When the user wants a check for every project** and no global check says the same, register it in each project it fits where you may and that has a task to give as its source, then promote those checks as below. A child project already gets its parent's check. While the checks cannot be promoted yet, tell the user which projects have the check and what is missing.
- **The reply of `checklist set`.** `similar` lists matches you can read. If one is the same check: make yours follow it when it is global (below); when it is in your project or an ancestor, use its ID and delete your duplicate once approved. `promotionCandidates` lists matches in other projects.
- **Promote** checks that are the same: `checklist promote K12 K31 --text … --when … --pass … --fit K12@3="…" --fit K31@5="…" [--how …] [--path …] --source instruction --expected-revision <global revision> --reason "<why>"`.
  - Sources: one check per project, from two or more projects including yours, and not only a parent and its child (the child uses the parent's ID).
  - Write the text, "when" and pass condition so that they hold for every source, without losing what one required or widening "when". Each `--fit` gives the source's `revision` you read and one line on how that project verifies it. If a source changed, the error's `detail.check` shows it: compare again and rewrite that `--fit`.
  - `--how` and `--path` are needed when the sources differ; the path must be a folder of the global checks or of a source project.
- **Follow** an existing global check with the same meaning: `checklist follow K77 --to K50 --how-text "<how your project verifies it>" --expected-revision <your project's revision> --reason "<why>"`. Until K77 follows it, put only your project's check on tasks. A project has at most one check following each global check.
- **Follow without an existing project check.** Use `checklist follow --to K50 --how-text "<one line>" [--command …] --expected-revision <your project's revision> --reason "<why>"`. A global `test` check needs a project command before `task checklist add` accepts it.
- **Use a following check.** In `task checklist add`, either ID gives the global wording with your project's verification and command.
- **Change or stop following.** Use the local check ID. `checklist follow K77 …` without `--to` changes `--how`, `--how-text` or `--command`. `checklist unfollow K77 …` restores the original project check if there was one. `checklist delete K77 …` removes the local check entirely. Neither operation changes K50.

## When to check

An OK stands until something it looked at changes, also in another task that uses the result; a new turn, Run or question is not a reason to check again.

**When something changes.** The owner reopens the items whose OK the change could turn into an NG (`task checklist reopen`); an answer or instruction that changes the direction also calls for excluding those that no longer apply. A send-back first ties its fault to an item ([After a send-back or a fault the user found](#after-a-send-back-or-a-fault-the-user-found)). The checklist then shows what is still to be checked.

Check at these points, not after each change:

- **While you work.** Try each change as you make it; that sends no checklist result. Check an item early only when its result will still hold (an agreed design that the next work builds on, for example).
- **Before a question about the direction** (a sample, options, a plan). Check only what the question needs. Details that a different direction would redo (how a screen looks, wording, tests of the built code) wait until the direction is settled.
- **Before the result is final**, that is, before you ask the user to approve the finished result or report done. Check every item due by then that is unchecked or NG, on the final version. A done report is refused while any item is unchecked or NG. When an NG cannot be fixed, or an item cannot be checked before done, ask the user how to proceed instead, and exclude the item if they answer to finish as it is ([Writing items](#writing-items)).
- **Before the result is put to use** (published, sent or installed, for example), when that is a step of its own. Check only what is due at that point.

In any question, name the items it bears on that are unchecked or NG in `task checklist get`, and why (for example, a check due only once the result is in use).

## Send results

The CLI pins the item's version when the check starts (a review request pins it for its reviewer). A result from a check started before the item's latest NG or reopen only goes into the history.

| Way to verify | Who sends OK | How |
|---|---|---|
| `test` | owner or member | Wrap the command: `task checklist test C3 -- pnpm test:quick`. It sends OK on exit code 0 and NG otherwise, and records the command and the commit. `task checklist ok` is refused for a test item. |
| `review` | only the member named for the item | The owner names the items in a request to a placed member: `task request --agent <member placement> --review C5,C6`. The member sends `task checklist ok C5` or `task checklist ng C5` for each. After [fixing an NG](#find-and-fix-everything-in-one-round), the owner names the item again in the next request to the same reviewer. |
| `self` | owner or member | `task checklist start C3` as you begin to check the real thing, then `task checklist ok C3`. |

- `task checklist start` lets the screen show that the item is being checked now and, afterwards, how long the check took, so send it when the checking begins, not when the work on the result does, and name together the items you check together (`task checklist start C3 C4`). After an NG, start again when you check the fix. If you forgot it, send the result without it: a late start records too short a time. `test` and `review` items show and time their checks without it.
- `task checklist ok` and `task checklist ng` need `--note`: one line that starts with what you found or what fails, then the evidence. The screen shows it with the result, sometimes only its start.
- On `task checklist ok` and `task checklist ng`, attach the deliverable versions you checked (`--saw`) and any targeted check evidence such as a cropped screenshot (`--evidence`) when applicable. When adding a deliverable version that fixes an NG, cite the item or NG event with `--addresses` on `deliverable add` (formats in `-h`).
- When an NG checked a deliverable version, add a new version with `deliverable add --based-on ... --addresses ...` after fixing it and before asking for another check or sending OK, even when the fix is in code or somewhere the pictures do not show, and name the new version in `--saw`. A reviewer or self-check that finds a fix for such an NG has no new version sends NG asking for the new version instead of OK; only a mistaken NG corrected without changing the result may receive OK on the same version.
- Any Run of the task may send `task checklist ng C3`. After an NG or a reopen, only a new check changes the item: run `test` or `ok` again, or send a new review request.

## Find and fix everything in one round

Another round costs more than looking further in this one, so do the following whichever way an item is verified, and in a review that names no item:

- **When you check.** The first fault does not end the check.
  - On a first check, go through everything the item or the request covers.
  - On a re-check, go through what the fix changed or could affect, and the other places the earlier faults' causes can reach. Rely on the earlier checks for what else they covered.
  - When a re-check finds a fault that the earlier checks missed and that fails the item or the request, go through everything in that same check, as on a first check, and say that you did.
  - For each fault, look for the same cause in the other places and situations it can reach.
  - Return all the faults together, grouped by cause with every case named; the `--note` gives the causes in one line. When the whole has to be rebuilt, give the reason instead of the details.
- **When you fix.** An NG or a finding names examples, not the limits of the fix.
  1. For each cause, look yourself for the other places and situations it can reach, and fix them together. You need not go through the whole result.
  2. Try those cases and what the fix could affect. Keep a wide and slow check for the final version.
  3. Say what you tried and how it came out where the next check will read it (the review request, the OK's note, or a member's final reply). Name there any case you could not run or that needs an approval you do not have. When a cause reaches nothing else, one line saying so is enough.
  4. Check again, or ask for the next check, as [Send results](#send-results) says. Do not limit that check to the fix: "When you check" above sets the least it covers.

## After a send-back or a fault the user found

A send-back is a `fix` or `redo` decision on your result, or an instruction that arrives while your result awaits review or after it was accepted. The user may also say that a result falls short of the request or of an existing rule, whether to the task that made it or in a new task; that is a fault a check should have stopped (a change in what the user wants is a change of direction instead: [When to check](#when-to-check)). Before fixing, take steps 1 and 2 for a fault the user found, and step 3 in either case:

1. **Find the check.** Read the checklist of the task that made the result (a new task's request names it; otherwise find it with `task list --text`, and when a child made the result, read the child's too), and search `checklist list`.
2. **Fix the check.**
   - No check covers it: leave the checks to reuse as they are; step 3 adds a task-only item.
   - The check was not on that task: when its "when" did not fit that task, fix the "when"; when it fit (or the check came later), leave it.
   - The check was on the task, but its OK note and evidence show it was not really checked: change its way to verify (`self` to `review` or `test`).
   - The check was checked, but the pass condition missed the fault: fix its pass condition.

   Change a check of your own project with `checklist set --check`, giving the reason with `--reason`. History shows what it replaced, and `checklist get` keeps the earlier wording, so a person can have it put back. A check without `auto` in `checklist get` came from the user's words, and weakening it needs the user's approval. Put into your report as a proposal a change to an ancestor project's or a global check, to a skill or request text that let a check be skipped, or to the project policy or another place for lasting rules ([Where lasting rules go](../SKILL.md#where-lasting-rules-go)).
3. **Tie the fault to an item of your task**, also in a new task: `task checklist ng C3` when it is known to fail, otherwise `task checklist reopen C3`. When no item covers it, add the check (`task checklist add K12`), or a task-only item when no check fits, and send its NG. An item keeps the way to verify it was added with; when you changed the check's way to verify, also check the changed way and say so in the note.
4. **Fix the result and check the item again** as [Find and fix everything in one round](#find-and-fix-everything-in-one-round) says.

- When the Run took in more than one request, return or instruction, pass `--because <ID>` on the NG, reopen or add: the decision's `log` ID from `task get --task <task> --include reasons`, or the ID of the request or answer. Otherwise the server records the cause itself.
- A child's items are reset by the child's own Run, not by the parent.
