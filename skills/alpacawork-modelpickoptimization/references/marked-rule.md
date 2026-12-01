# Requesting work under a marked rule

## Place and request the work

A rule ending in `[trial YYMMDD]` (for example, `[試 261205]` in Japanese) is a lighter setting the user approved. Use the agent, model and effort the rule specifies.

1. Pass those settings in `--ai-stack` on `agent assign`, with `--placed-as policy`. The placement supplies the settings for later requests.
2. Pass the same `--ai-stack` on the first `task request` to that placement, with `--placed-as lighter`. The request records the mark on the job.
3. For follow-up requests to the same placement, use its stored settings. Record what you did with the previous result using `--taken` as usual.

If a result under the marked rule needs a change of approach, a large part redone, or a missed requirement addressed, add one line to your task report. Include the rule, task and concrete problem. This applies to follow-up requests as well.

> Proposal to restore the previous rule “Small UI fixes” (Opus low) for <task ID>. The layout had to be rebuilt to meet the mobile requirements.

Carry any such line from your children's reports into your own report so it reaches the user. The coordinator asks the user directly about proposals they receive or raise, using the policy history to find the rule from before the mark. After the user agrees, restore the previous wording or remove the rule if the trial introduced it.

## Review the recorded work

1. In a policy review, run `analysis turns --project <project> --from <mark date> --to <end date> --reason placed:lighter` with dates in `YYYY-MM-DD`. Follow the list cursor with the same filters. Open each candidate with `analysis turn --task <task> --turn <turn>` and follow its detail cursor as needed. If any required read fails or a cursor cannot be followed to the end, report what you could read and make no proposal from that review.
2. Count only jobs that meet all four checks. The job itself has `placed.code: lighter`, its seat's `modelId` and `effort` match the rule, its request fits the work the rule names, and its turn began on or after the mark date. Exclude follow-ups, work after a handover, jobs whose settings changed during the work, and jobs you cannot verify. Use `analysis turn --job` with the same task and turn to read the complete request when needed.
3. Sort eligible jobs by `request.at` from oldest to newest and take the first ten. Use the latest recorded verdict. Leave jobs without a verdict undecided within those ten. For `fix`, `redo` or `dropped` with cause `shortfall` or `misread`, read the verdict note when present and the next request. Count major rework only when those records show a change of approach, a large part redone, or a missed requirement. Exclude small fixes and new requests.
4. Compare tokens from `seats[].usage.tokens` only when the seat's usage belongs entirely to that job and the total is known. If the seat covers other jobs or usage is missing, report that the job's cost cannot be compared.
