# Requesting work under an order under observation

## Place and request the work

An observation follows the first ten eligible jobs under a lighter model order the user approved. Match the observation to the scope, row and order version in the model rules. Use the ordinary reviewer for this work. The trial reviewer checks the experiment before approval.

1. Let the model rules choose the launch with `--placed-as default` and the matching work row on both `agent assign` and the initial `task request`. Follow “Sending requests” in the alpacawork skill's `references/request.md` for check targets and explicit choices.
2. For a one-off experiment, pass the trial order in `--ai-stack` on `task request` with `--placed-as exception` and a `--placed-note` identifying the trial.
3. For follow-ups use the placement's stored settings and record the previous result with `--decision`.

If a result under the observed order needs a change of approach, a large part redone, or a missed requirement addressed, add one line to your task report. Include the rule, task and concrete problem. This applies to follow-up requests as well.

Carry any such line from your children's reports into your own report so it reaches the user. The coordinator looks up the previous order in `model rules get --history all` and asks the user before restoring it. If the trial added a row or override, propose removing just that addition.

## Review the recorded work

1. When reviewing an observation, run `analysis turns --project <project> --from <start date> --to <end date> --reason placed:default`, then repeat with `--reason placed:exception`. Use dates in `YYYY-MM-DD`. Follow each list cursor with its original filters. Open each distinct candidate with `analysis turns --turn <turn>` and follow its detail cursor as needed. If any required read fails or a cursor cannot be followed to the end, report what you could read and make no proposal from that review.
2. Count only jobs that meet all four checks. The request record has `placed.code: default` for the observed order or has `placed.code: exception` with a `placed.note` identifying this trial. Its corresponding Run's `model` and `effort` match the rule, its words fit the work the rule names, and its turn began on or after the start of observation. Match the Run's `request` field to that request record's ID. Exclude follow-ups, work after a handover, jobs whose settings changed during the work, and jobs you cannot verify. Use `analysis turns --turn <turn> --job <request>` to read the complete request when needed.
3. Sort eligible jobs by `request.at` from oldest to newest and take the first ten. Use the latest recorded verdict. Leave jobs without a verdict undecided within those ten. For `fix`, `redo` or `dropped` with cause `shortfall` or `misread`, read the verdict note when present and the next request. Count major rework only when those records show a change of approach, a large part redone, or a missed requirement. Exclude small fixes and new requests.
4. Compare tokens from the `usage` of the job's own Runs (those whose `request` is the job's request ID) in the turn's detail, only for Runs whose `attribution` is assigned and whose `includesEarlier` is false, and only when the total is known. Otherwise report that the job's cost cannot be compared.
5. After assessing the first ten eligible jobs, if the evidence supports keeping the rule, propose ending observation. Close it only after the user agrees. Keep it open while fewer than ten eligible jobs are available or the evidence is inconclusive.

## Record an agreed change

1. The coordinator saves the agreed order with `model rules set --origin approved` and verifies the effective choice. Follow “Model rules” in the alpacawork skill's `references/config.md` for the scope, version and reason.
2. For a lighter order, record the agreement to observe its first ten jobs. The model order has no job count. Put only the ten-job review instruction in policy, quoting the user’s agreement. Identify the order by scope, row, check target if any, version and start date. Leave the AI, model and effort in the order.
3. When the user agrees to end observation, the coordinator removes the review instruction. The order keeps its origin. The owner records the outcome in the [ledger](run.md#ledger).
