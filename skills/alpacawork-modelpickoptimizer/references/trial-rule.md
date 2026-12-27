# Work under a rule on trial

A model rule on trial is a lighter order the user approved for observation. In `model rules list`, its `active` version has `state: trial` and the time it expires (`expiresAt`). From then on the order before it applies again, and the row shows `expiry: expired`.

## Place and request the work

Let the rule choose the launch: pass the work row with `--placed-as default` on `agent assign` and on the first `task request`. Have the result reviewed as this kind of work ordinarily is.

If a result under the rule needs a change of approach, a large part redone, or a missed requirement addressed, add one line to your task report. Include the rule, task and concrete problem. This applies to follow-up requests as well.

> Proposal to end the trial of “Small UI fixes” (Opus low) after <task ID>. The layout had to be rebuilt to meet the mobile requirements.

Carry any such line from your children's reports into your own report so it reaches the user. The coordinator asks the user directly about proposals they receive or raise. After the user agrees, the coordinator [ends the trial](#save-an-agreed-change).

## Review the recorded work

1. Read when the trial began (the `createdAt` of its first version) with `model rules get --history all`. Review a trial that has expired in the same way.
2. Run `analysis turns --project <project> --from <start date> --to <end date> --reason placed:default`. Use dates in `YYYY-MM-DD`. Follow each list cursor with its original filters. Open each distinct candidate with `analysis turns --turn <turn>` and follow its detail cursor as needed. If any required read fails or a cursor cannot be followed to the end, report what you could read and make no proposal from that review.
3. Count only jobs that meet all four checks. The request record has `placed.code: default`. Its corresponding Run's `model` and `effort` match the rule, its words fit the work the row describes, and it was made during the trial. Match the Run's `request` field to that request record's ID. Exclude follow-ups, work after a handover, jobs whose settings changed during the work, and jobs you cannot verify. Use `analysis turns --turn <turn> --job <request>` to read the complete request when needed.
4. Sort eligible jobs by `request.at` from oldest to newest and take the first ten. Use the latest recorded verdict. Leave jobs without a verdict undecided within those ten. For `fix`, `redo` or `dropped` with cause `shortfall` or `misread`, read the verdict note when present and the next request. Count major rework only when those records show a change of approach, a large part redone, or a missed requirement. Exclude small fixes and new requests.
5. Compare tokens from the `usage` of the job's own Runs (those whose `request` is the job's request ID) in the turn's detail, only for Runs whose `attribution` is assigned and whose `includesEarlier` is false, and only when the total is known. Otherwise report that the job's cost cannot be compared.
6. After assessing the first ten eligible jobs, if the evidence supports keeping the rule, propose adopting it. While fewer than ten eligible jobs are available or the evidence is inconclusive, propose extending the trial if it has expired or is about to.

## Save an agreed change

After the user agrees, the coordinator saves the change with `model rules set`, or `model rules restore` where named below ("Model rules" in the alpacawork skill's `references/config.md`), and quotes the user's words in `--reason`. Save a heavier order as an ordinary change with `--origin approved`.

For a lighter order:

1. **Prepare the row.** A trial needs an earlier order on the same row in the project. When the project has none, first save there a copy of the order that applies now.
2. **Start the trial.** Save the lighter order with `--project <P>`, `--origin approved`, `--trial '{"reviewer":{"agent":"<agent>","values":{"model":"<model>","effort":"<effort>"}}}'` naming who ordinarily reviews this work, and `--until` set to when about ten jobs of the kind should be done.
3. **Extend, adopt or end it.** While the trial is active, add `--replace-temporary`.
   - Extend: save it again with a later `--until`.
   - Adopt: save its order with `--origin approved` and without `--trial` and `--until`.
   - End: `model rules restore --to <the trial's returnVersion>`. When that version is the copy from step 1, save `--content '{"cleared":true,"prefix":[]}'` instead, so that the row follows the inherited order again. Clear the copy after a trial that expired, too.
