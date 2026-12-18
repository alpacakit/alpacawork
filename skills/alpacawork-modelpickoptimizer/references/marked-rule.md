# Requesting work under a marked rule

## Place and request the work

A rule with a trial mark is a lighter setting the user approved for observation. For a standalone rule, look for `[AI trial YYMMDD]` in English or `[AI試 YYMMDD]` in Japanese. Inside an AI group, look for `[trial YYMMDD]` or `[試 YYMMDD]` on the rule itself. A plain `[AI YYMMDD]` mark or a group header on its own records provenance. Use the agent, model and effort in the applicable rule.

Keep the ordinary review for this work. The trial reviewer is for the experiment before the user agrees to a lighter rule.

1. Pass those settings in `--policy-candidates` with `--placed-as policy` on `agent assign` and on the initial `task request` so the request record itself carries `placed.code: policy`. Include the source project and the work key.
2. For a one-off trial launch, pass the trial order in `--ai-stack` on `task request` with `--placed-as exception` and a `--placed-note` identifying the trial.
3. For follow-up requests to the same placement, use its stored settings. Record what you did with the previous result using `--decision` as usual.

If a result under the marked rule needs a change of approach, a large part redone, or a missed requirement addressed, add one line to your task report. Include the rule, task and concrete problem. This applies to follow-up requests as well.

> Proposal to restore the previous rule “Small UI fixes” (Opus low) for <task ID>. The layout had to be rebuilt to meet the mobile requirements.

Carry any such line from your children's reports into your own report so it reaches the user. The coordinator asks the user directly about proposals they receive or raise, using the policy history to find the rule from before the mark. After the user agrees, restore the previous wording or remove the rule if the trial introduced it.

## Review the recorded work

1. In a policy review, run `analysis turns --project <project> --from <mark date> --to <end date> --reason placed:policy`, then repeat with `--reason placed:exception`. Use dates in `YYYY-MM-DD`. Follow each list cursor with its original filters. Open each distinct candidate with `analysis turns --turn <turn>` and follow its detail cursor as needed. If any required read fails or a cursor cannot be followed to the end, report what you could read and make no proposal from that review.
2. Count only jobs that meet all four checks. The request record has `placed.code: policy` or has `placed.code: exception` with a `placed.note` identifying this trial. Its corresponding Run's `model` and `effort` match the rule, its words fit the work the rule names, and its turn began on or after the mark date. Match the Run's `request` field to that request record's ID. Exclude follow-ups, work after a handover, jobs whose settings changed during the work, and jobs you cannot verify. Use `analysis turns --turn <turn> --job <request>` to read the complete request when needed.
3. Sort eligible jobs by `request.at` from oldest to newest and take the first ten. Use the latest recorded verdict. Leave jobs without a verdict undecided within those ten. For `fix`, `redo` or `dropped` with cause `shortfall` or `misread`, read the verdict note when present and the next request. Count major rework only when those records show a change of approach, a large part redone, or a missed requirement. Exclude small fixes and new requests.
4. Compare tokens from the `usage` of the job's own Runs (those whose `request` is the job's request ID) in the turn's detail, only for Runs whose `attribution` is assigned and whose `includesEarlier` is false, and only when the total is known. Otherwise report that the job's cost cannot be compared.
5. After assessing the first ten eligible jobs, if the evidence supports keeping the rule, propose ending observation by removing `trial` or `試` while keeping AI provenance. Apply the mark change after the user agrees. Keep observation open while fewer than ten eligible jobs are available or the evidence is inconclusive.

## Record an agreed change

- Mark a rule only when you write it after the user agrees to an AI's proposal. An unmarked rule outside an AI group is human-set.
- Use the policy's language. While observing a rule, end it with `[AI trial YYMMDD]` in English or `[AI試 YYMMDD]` in Japanese. When observation ends, use `[AI YYMMDD]`. Date marks with the last change.
- Group only three or more adjacent AI-proposed rules with at most one under observation. Put them in order as indented bullets under a bullet `- [AI YYMMDD]`, dated with the group's latest change. Give only the rule still under observation its own `[trial YYMMDD]` or `[試 YYMMDD]` suffix. Use standalone suffixes in all other cases. Count the header toward the policy's limits and keep the rule order.
