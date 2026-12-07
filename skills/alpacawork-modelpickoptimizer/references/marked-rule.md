# Trial a project policy rule

## Select a candidate

Read the trial range from its own line in project policy. When the line is absent, use one step from the value the user wrote. A step lowers effort one level on the same model or switches to the next cheaper model in the same agent profile. Use the original value from [the rule's mark](#record-the-original-value) to check the range. Under the default range, an adopted one-step trial has reached the limit. When asking the user to widen the range, agree on how to carry the original value into later trial marks.

Run `node <skill directory>/scripts/models.ts claude:opus:medium` with the current agent, model and effort. Leave the last field empty when the rule omits effort. The script reads effective candidates from `alpacawork config get`. It tries models.dev each time, uses the age-marked copy at `~/.cache/alpacawork/models.json` when the fetch fails and returns no candidates when neither source is available.

- Change one thing per trial. Lower effort for well-specified work with little dependent reasoning, such as reading and straightforward tool calls. Keep effort for work that needs sustained reasoning or long independent execution.
- Change the model for routine work with clear instructions, such as bounded extraction or a small change that follows an existing pattern. Keep the model for broad knowledge, long context, ambiguous judgment or complex tool use. Take only the model from a model-change candidate and use the effort assigned to it in project policy or the policy's minimum if none is assigned, since the script reports the first compatible configured effort for reference.
- Apply the project's other rules to the candidates, including effort floors, fast mode and restrictions on what each model may own. Exclude review and work with outside effects from trials.
- Check estimated name matches before choosing. The base price ratio compares equal input and output token counts at the listed rates. Check `longContext` for higher tiers that the work may reach. An effort change has the same rates and its effect on actual token use is unknown.
- Check [the ledger](#close-a-trial) for an earlier rollback of the candidate on this rule. Wait 30 days after rolling a value back on that rule. After that, propose it again only if the evidence or the work has changed.

## Start a trial

When the user asks to start or when you close a trial, the coordinator proposes the rule and candidate together. Present candidates with a known capability drop in order of smallest drop and state the size when known. The user chooses whether to try the candidate, then the coordinator starts the trial by applying the wording under [the policy editing procedure](../SKILL.md#4-write-model-rules). Owners use the setting already in policy when assigning work. Keep at most two marked rules in trial at once.

Before starting a trial, read the policy line naming the trial reviewer. If the line is missing, ask the user to choose the reviewer first. Suggest the first available entry from [the reviewer table](trial-reviewers.md), and record the user's choice as a policy line. Keep that reviewer for trials until the user changes the line. The reviewer stays outside the trial range.

## Record the original value

Use `YYMMDD` for the date of each change. Put the mark at the end of the rule. Match the policy's language. In Japanese, use `AI試`, `前:`, `元:`, and `なし` for `AI trial`, `was:`, `from:`, and `none`, respectively.

| Situation | Policy wording |
| --- | --- |
| Starting from a user-written rule | Write the trial value with `[AI trial YYMMDD was:<previous value>]`. On adoption use `[AI YYMMDD from:<user's original value>]`. |
| Starting with no matching rule | Add a rule with `[AI trial YYMMDD was:none]`. On adoption use `[AI YYMMDD from:none]`. Use the configured default as the origin of the trial range. |
| The user directly rewrites the value | Clear the mark. The user-written value becomes the origin for any later trial. |

## Place and request the work

Use the trial value on matching work while the trial is open. For the three counted cases, keep the ordinary review and arrange an additional review in a separate conversation with the trial reviewer in policy. Have the reviewer give evidence for any major issue independent of the lighter setting. Place the owner of a task requested directly by the user at the `was:` setting because there is no AI requester to receive and count the result. Use the same previous setting when the reviewer is unavailable or for new requests after the trial deadline. Leave these cases out of the count. For `was:none`, use the configured default and fallbacks for that work.

1. Set the trial value in `--ai-stack` on `agent assign` with `--placed-as policy`. Pass that same `--ai-stack` with `--placed-as lighter` on the first `task request` for the case. Use the same rule name on both commands. Arrange the trial reviewer before launch.
2. Use the placement's stored settings for follow-ups in that conversation. Have the builder handle small fixes. If the trial setting caused major rework, redo the work at the previous setting in a fresh conversation.
3. After receiving and reviewing the result, record the actual verdict with `--decision` on the next instruction or member release. If you are receiving a child's result and have no further instruction, use `alpacawork task decide` on the child. Use `--cause shortfall` or `--cause misread` when applicable and give the concrete problem in `--note`.
4. Once the verdict is recorded, run `alpacawork analysis turns --project <project> --from <mark date> --to <today> --reason placed:lighter` once to check the count. Use `YYYY-MM-DD` for both dates. Report the rule, trial count and the outcome of your case in one line with the request ID and evidence for major rework if any. Carry that line from a child's report into the parent's report so it reaches the user.

> Small UI fixes at Opus low had 1 of 3 passes. Request <request ID> required rebuilding the layout to meet the mobile requirement. Restore the previous rule.

## Act on rule history

Read `alpacawork analysis rules --help` for the counting rules. Run `alpacawork analysis rules --project <project> --rule <name>` to see the counts behind `ruleHistory` in a placement or request reply. Use the row for the same rule, model and effort. An unnamed row or an unknown model cannot identify a policy value. Direct owner rework is for comparison.

When a named value reaches the threshold, check the mark in project policy. Leave review and work with outside effects out of model changes.

- With `was:` or `from:` (`前:` or `元:`), propose restoring the marked previous value. While waiting for the policy edit, use that value for the next placement with `--placed-as exception` and a `--placed-note` giving the rule's recent NG count. Use the same rule name with the exception. With a marked previous value of `none`, use the configured default and fallbacks with `--placed-as default`.
- With no previous value, ask in one question whether to use a one-step stronger value or another value on the same rule. While waiting for the answer, use another value already listed on that rule if it fits the work. Otherwise keep the current value.
- Give the requester one line with the rule, model and effort, the recent OK and NG counts, and what you placed or propose to change. The coordinator quotes the user's answer before editing policy and records the date of any rollback in [the ledger](#close-a-trial).

For an open trial, check for rollback before adoption. Roll back on either one reviewed case of major rework caused by the lighter setting or a rule history threshold reached by that value. Use the trial review to judge whether one case warrants rollback and whether a trial qualifies for adoption. Rule history alone cannot start or adopt a lighter value.

## Review the recorded work

The coordinator checks [rule history](#act-on-rule-history), then makes these checks to decide whether to close the trial.

1. Run `alpacawork analysis turns --project <project> --from <mark date> --to <end date> --reason placed:lighter` with dates in `YYYY-MM-DD`. Follow the list cursor with the same filters. Open each candidate with `alpacawork analysis turns --turn <turn>`. Follow its detail cursor and use `--job <request>` for the full request when needed. If required records are missing, report what you could verify.
2. Match the Run's `request` to a request with `placed.code: lighter`. Verify that the work fits the marked rule and that the Run used its agent, model and effort. Use requests started within 14 calendar days from the mark date and check that the trial review took place. Use the Run's task to identify distinct tasks. Leave out separate follow-up requests, handovers or cases whose settings changed. Use follow-up decisions and review notes as evidence for the original case.
3. Count passes from three distinct tasks, at most one case per task. Use the latest verdict. For `fix`, `redo` or `dropped` due to `shortfall` or `misread`, read the notes and follow-up to establish whether it took a change of approach, rework of a large part or correction of a missed requirement. These are major rework. Small fixes can still pass. Leave cases without a settled verdict out. When the reviewer gives evidence that the cause was independent of the setting, leave that case out and consider the next task.
4. Compare the work, ordinary review and rework with comparable work at the previous setting. Exclude the additional review done for the trial. For token comparisons, use known totals from assigned Runs whose usage excludes earlier work. Report what cannot be compared.

## Close a trial

The coordinator checks marked rules when reading project policy and proposes the applicable edit. Apply it under the [policy editing procedure](../SKILL.md#4-write-model-rules).

- **Adopt** after three passes from distinct tasks and no major rework, if the measured work has not clearly increased. Keep the trial setting and record the original value under `from:` in the adoption mark.
- **Roll back** after one case of major rework caused by the lighter setting, or if the three cases show a clear increase in measured work. Restore the `was:` value and remove the trial mark. For `was:none`, remove the trial line.
- **Leave undecided** if the 14 days expire before three cases pass. Restore the previous policy the same way as on rollback.

Read `addons/alpacawork-modelpickoptimizer/ledger.md` with `alpacawork task file get --task <project> --path <path> --output <file>`. After closing the trial, add one line in the policy's language with the date, rule, candidate, outcome, reason and supporting request IDs. Use the rollback date for the 30-day wait. The 14-day trial deadline measures how long to collect evidence. An undecided trial that expires starts no rollback wait. Save it with `alpacawork task file put --task <project> --path <path> --file <file> --expected-digest <digest>` using the digest read with the file. For a new ledger, omit the digest. On conflict, reread the ledger before adding the entry. If you lack write access (see Access in `alpacawork task file put -h`), ask a task owner in the project to write the entry.
