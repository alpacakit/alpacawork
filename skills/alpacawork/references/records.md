# Saving, recording and checking results

Part of [the main skill](../SKILL.md), for every role. Read it when a row of the table in "Decide your role" names its moment.

## When a save is uncertain

- When you do not know the result of a save, check it with the ID and the check command in the failure's `error.detail.operation`. Even when you have to resend, use the same Run, the same ID and the same original input (text, hash, file bytes, credentials). Do not swap in the latest hash or text, and do not blindly retry with a new ID. A committed result from `operation get` does not by itself tell you whether the original input matched.
- For a creation or another write that you may need to check later, specify `--op-id` from the start. When you do not know the ID, look in the task, the tree, History, files and config for whether the intended result exists; if that is unclear, report that the save is uncertain.

## Recording work

- History is where the user follows the course of the work afterwards. Record only milestones: a result became usable (it was merged into main, or a sample is ready); a decision is needed or was made; the direction or the estimate changed substantially; a problem occurred; an action with outside effects was taken (a push, a production swap and the like). Do not record what is only a step along the way (running tests, reading something back, tidying up, asking for a review). At a milestone that makes an earlier record out of date, whoever caused it writes the new record.
- A record is a title and a short description that the user reads like a report ([Open the skills for your next action](../SKILL.md#open-the-skills-for-your-next-action)).
- A member's result stays in the Run as its final reply (`run get`), and History shows it with the Request that asked for it, so do not copy it into a record. A member records only changes that cannot wait for the owner's reply (a merge into main, an action with outside effects, an incident that may lose data); the owner sums up the rest at milestones.
- Record a milestone that changes the state in the title and description of `task report --state`. Record a milestone that does not change the state (a push after a merge, a production swap and the like) with `task comment` (who may write, and on which tasks, is in Access in `task comment -h`). A record wakes no one. Only a record that the task's owner marks `--urgent` wakes the parent at once, and only when the requester is the parent (when the requester is the user, it is refused).

## Checking a result against the request

- Before treating a result as acceptable, asking a question or submitting, check the user's original words and what was agreed afterwards against the task's values, the Run results (`run get`), the report for each condition and "Running processes", and verify that the outcome the user wanted has come about in the original situation. Do not count having found part of the cause, or the build approach having worked, as meeting the requirement, and do not turn a shortfall into a question of whether to adopt some other result. Distinguish the result statuses (`present`, `pending`, `missing`, `too_large`, `unreadable`), and do not treat something that is not there as an empty result. Check that nothing temporary remains, and that anything permanent is what was intended as a result.
- Read the recorded results of each item with `task checklist get --task <ID>` and separate OK, NG and unchecked before describing what passed. Present deliverables and evidence separately. Do not report an unchecked item as met, and do not send OK for what you have not checked.

## Projects and fields

- A project is a task of kind project (with a P number), and projects can be nested. A task's parent is either a task in the same project or that project itself. An agent (a Run) reads and writes only inside the project it belongs to.
- For records shared across Runs of an installed alpacawork add-on, use the project's `addons/<add-on name>/` folder with `task file get/put --task <project ID>`. Read the record before resuming the work, and pass its SHA-256 as `--expected-digest` on replacement.
- In this skill, "field" is the CLI's field, "value" is its content, and "snapshot" is the whole set of a task's values at one point in time.
