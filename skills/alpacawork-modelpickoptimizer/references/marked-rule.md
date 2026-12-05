# Requesting work under a marked rule

## Place and request the work

A rule with a trial mark is a lighter setting the user approved for observation. For a standalone rule, look for `[AI trial YYMMDD]` in English or `[AI試 YYMMDD]` in Japanese. Inside an AI group, look for `[trial YYMMDD]` or `[試 YYMMDD]` on the rule itself. A plain `[AI YYMMDD]` mark or a group header on its own records provenance. Use the agent, model and effort in the applicable rule.

Before placing the work, [choose the trial reviewer](#choose-the-trial-reviewer). In addition to the usual review, have that reviewer check each result under a marked rule in a conversation separate from the builder's before you accept it. Ask the reviewer whether the result needs a change of approach, a large part redone, or a missed requirement addressed. The trial reviewer may also do the usual review in the same request.

1. Pass the rule's agent, model and effort in `--ai-stack` on `agent assign`, with `--placed-as policy`. The placement supplies the settings for later requests.
2. Pass the same `--ai-stack` on the first `task request` to that placement, with `--placed-as lighter`. The request records the mark on the job.
3. For follow-up requests to the same placement, use its stored settings. Record what you did with the previous result using `--decision` as usual.
4. When you take a result and have no further requests for that placement, use `agent release --decision <verdict>` to release it and record the verdict for the [policy review](#review-the-recorded-work). See `agent release -h` for the verdicts and required arguments.

If a result under the marked rule needs a change of approach, a large part redone, or a missed requirement addressed, add one line to your task report. Include the marked rule as written, the task and the concrete problem. This applies to follow-up requests as well.

> Proposal to restore the rule from before the trial for <task ID>. The marked rule was “Small UI fixes: claude sonnet high [AI trial 251205]”. The layout had to be rebuilt to meet the mobile requirements.

Carry any such line from your children's reports into your own report so it reaches the user. The coordinator asks the user directly about proposals they receive or raise, using the policy history to find the rule from before the mark. After the user agrees, restore the previous wording or remove the rule if the trial introduced it.

## Choose the trial reviewer

Use the reviewer named by the user for this work, then the reviewer named in project policy if the user left it open. If neither names a reviewer, use the first available setting in [Default trial reviewers](trial-reviewers.md). Place the reviewer as a member with its agent, model and effort in `--ai-stack` and `--placed-as policy`.

If no trial reviewer is available (the named reviewer is unconfigured or at a usage limit, or all default reviewers are unavailable), accept the result after the usual review and record in your task report that the trial review was unavailable.

## Review the recorded work

1. In a policy review, run `analysis turns --project <project> --from <mark date> --to <end date> --reason placed:lighter` with dates in `YYYY-MM-DD`. Follow the list cursor with the same filters. Open each candidate with `analysis turns --turn <turn>` and follow its detail cursor as needed. If any required read fails or a cursor cannot be followed to the end, report what you could read and make no proposal from that review.
2. Count only jobs that meet all four checks. The request record has `placed.code: lighter`, its corresponding Run's `model` and `effort` match the rule, its words fit the work the rule names, and its turn began on or after the mark date. Match the Run's `request` field to that request record's ID. Exclude follow-ups, work after a handover, jobs whose settings changed during the work, and jobs you cannot verify. Use `analysis turns --turn <turn> --job <request>` to read the complete request when needed.
3. Sort eligible jobs by `request.at` from oldest to newest and take the first ten. Use the latest recorded verdict. Leave jobs without a verdict undecided within those ten. For `fix`, `redo` or `dropped` with cause `shortfall` or `misread`, read the verdict note when present and the next request. Count major rework only when those records show a change of approach, a large part redone, or a missed requirement. Exclude small fixes and new requests.
4. Compare tokens from the `usage` of the job's own Runs (those whose `request` is the job's request ID) in the turn's detail, only for Runs whose `attribution` is assigned and whose `includesEarlier` is false, and only when the total is known. Otherwise report that the job's cost cannot be compared.
5. After assessing the first ten eligible jobs, if the evidence supports keeping the rule, propose ending observation by removing `trial` or `試` while keeping AI provenance. Apply the mark change after the user agrees. Keep observation open while fewer than ten eligible jobs are available or the evidence is inconclusive.

## Record an agreed change

- Mark a rule only when you write it after the user agrees to an AI's proposal. An unmarked rule outside an AI group is human-set.
- Use the policy's language. While observing a rule, end it with `[AI trial YYMMDD]` in English or `[AI試 YYMMDD]` in Japanese. When observation ends, use `[AI YYMMDD]`. Date marks with the last change.
- Group only three or more adjacent AI-proposed rules with at most one under observation. Put them in order as indented bullets under a bullet `- [AI YYMMDD]`, dated with the group's latest change. Give only the rule still under observation its own `[trial YYMMDD]` or `[試 YYMMDD]` suffix. Use standalone suffixes in all other cases. Count the header toward the policy's limits and keep the rule order.
