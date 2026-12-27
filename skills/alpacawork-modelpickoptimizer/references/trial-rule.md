# Work under a rule on trial

A model rule on trial is a lighter order the user approved for observation. In `model rules list`, its `active` version has `state: trial` and the time it expires (`expiresAt`). From then on the order before it applies again, and the row shows `expiry: expired`.

## Place and request the work

Let the rule choose the launch: pass the work row with `--placed-as default` on `agent assign` and on the first `task request`. Have the result reviewed as this kind of work ordinarily is; when it ordinarily is not, by the reviewer the trial names.

If a result under the rule needs a change of approach, a large part redone, or a missed requirement addressed, add one line to your task report. Include the rule, task and concrete problem. This applies to follow-up requests as well.

> Proposal to end the trial of “Small UI fixes” (Opus low) after <task ID>. The layout had to be rebuilt to meet the mobile requirements.

Carry any such line from your children's reports into your own report so it reaches the user. The coordinator asks the user directly about proposals they receive or raise. After the user agrees, the coordinator [ends the trial](#save-an-agreed-change).

## Review the recorded work

1. Read the trial's versions with `model rules get --project <project> --work <row> --history all`. Each version with `state: trial` was in effect from its `createdAt` to its `expiresAt`, or to the next version's `createdAt` when that came earlier. Review a trial that has expired in the same way.
2. Run `analysis turns --project <project> --period all --reason placed:default` and follow each list cursor with its original filters. A turn is dated by when it began and can hold requests made later, even after its first reply, so do not narrow the dates to the trial; pass over only turns whose `from` is after the trial ended. Open each other candidate with `analysis turns --turn <turn>` and follow its detail cursor as needed. If any required read fails or a cursor cannot be followed to the end, report what you could read and make no proposal from that review.
3. Count a job only when all of these hold, reading the complete request with `analysis turns --turn <turn> --job <request>` when needed:
   - Its request record has `placed.code: default` and was made while one of those versions was in effect.
   - The Run whose `request` is that record's ID used the trial's `model` and `effort`.
   - Its words fit the work the row describes. The record does not name the row, so when **Default** or another row gives the same model and effort, leave out a job that could belong there.
   - It is not a follow-up or work after a handover, its settings did not change during the work, and you could verify all of this.
4. Sort eligible jobs by `request.at` from oldest to newest and take the first ten. Use the latest recorded verdict. Leave jobs without a verdict undecided within those ten. For `fix`, `redo` or `dropped` with cause `shortfall` or `misread`, read the verdict note when present and the next request. Count major rework only when those records show a change of approach, a large part redone, or a missed requirement. Exclude small fixes and new requests.
5. Compare tokens from the `usage` of the job's own Runs (those whose `request` is the job's request ID) in the turn's detail, only for Runs whose `attribution` is assigned and whose `includesEarlier` is false, and only when the total is known. Otherwise report that the job's cost cannot be compared.
6. After assessing the first ten eligible jobs, if the evidence supports keeping the rule, propose adopting it. While fewer than ten eligible jobs are available or the evidence is inconclusive, propose extending the trial if it has expired or is about to.

## Save an agreed change

After the user agrees, the coordinator saves the change with `model rules set`, or `model rules restore` where named below ("Model rules" in the alpacawork skill's `references/config.md`), and quotes the user's words in `--reason`. Save a heavier order as an ordinary change with `--origin approved`, without a trial.

For a lighter order:

1. **Choose the reviewer.** Name who ordinarily reviews this work. When no one does, name the [trial reviewer](../SKILL.md#choose-the-trial-reviewer), who then reviews each result under the trial; include that cost in the proposal. When no reviewer can be selected, do not start the trial; tell the user why.
2. **Prepare the row.** A trial works only on a work row, in a project where that row already has a normal order; **Default** and global orders cannot be on trial. For a new kind of work, add the row first. When the project has no order on the row, save there the order `model rules preview` shows for the row now, and say in `--reason` that it is a copy made for the trial.
3. **Start the trial.** Save the lighter order (`--ai-stack`) with `--project <P>`, `--origin approved`, `--trial '{"reviewer":{"agent":"<agent>","values":{"model":"<model>","effort":"<effort>"}}}'`, and `--until` set to when about ten jobs of the kind should be done. If the trial cannot start, clear the copy from step 2 as below.
4. **Extend, adopt or end it.** While the trial is active, add `--replace-temporary`.
   - Extend: save the same `--ai-stack`, `--trial` and `--origin approved` again with a later `--until`. `--trial` and `--origin` do not carry over from the last save.
   - Adopt: save the same `--ai-stack` with `--origin approved`, without `--trial` or `--until`.
   - End: `model rules restore --to <the trial's returnVersion>`. When that version is the copy from step 2 (the `reason` in its history says so), save `--content '{"cleared":true,"prefix":[]}'` instead, so that the row follows the inherited order again. Clear the copy after a trial that expired, too.
