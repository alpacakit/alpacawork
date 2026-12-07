---
name: alpacawork-modelpickoptimizer
description: Improve model and effort choices through trials of project policy rules. Owners use it when requesting work under a policy rule or when a placement reply reaches the rework threshold. Coordinators use it when choosing candidates, starting or resolving a rule trial, or proposing a model rule. Use the replay procedure when the user asks to survey and replay past work.
---

# Optimize the choice of model and effort

These rules add to the [alpacawork request procedure](../alpacawork/references/request.md). Use the model and effort the user named for the request, otherwise the first fitting model rule in project policy. When no rule fits, use the configured default and fallbacks. When the applicable rule bears a trial mark, follow [the marked rule procedure](references/marked-rule.md).

## 1. Assign work

Set the model and effort once per assignee and conversation. Give work its own assignee when it forms a distinct piece covered by another policy rule, such as building and reviewing. Use a child task for a substantial part whose result can be accepted separately. Keep checks the owner can answer from material already read with the owner. Assign new research to the applicable research rule, even when the question is small. Keep the same assignee across stages when the work still fits the same policy rule.

Read the placement or request reply. If its rule reaches the threshold, [handle the recorded result](references/marked-rule.md#act-on-rule-history) before the next placement.

Proposed policy line: “If a member's result needs major rework twice in a row, ask again with a one-step stronger setting in a fresh conversation and record it as an exception.”

## 2. Review a rule trial

When you read project policy as coordinator, [check the marked rules](references/marked-rule.md#review-the-recorded-work) for three passes, major rework or the 14-day deadline. Use the [trial start procedure](references/marked-rule.md#start-a-trial) for new candidates.

## 3. Optimization run

When the user asks to survey and replay past work, follow [the optimization run procedure](references/run.md). Survey the records, agree on the hypotheses and budget, replay cases in isolation, and report the findings.

## 4. Write model rules

- **Propose the wording.** Describe the work by scope, weight of judgment and amount to read so the rule can apply to future requests. Put a specific rule above any broader rule it overlaps.
- **Apply the wording after agreement.** The coordinator quotes the user's current words when editing policy under the [coordinator's authority](../alpacawork/references/coordinator.md#authority). Use the [trial marks](references/marked-rule.md#record-the-original-value) on rules written for trials.
- **Check the space available.** Follow the project's limit for the model section, or use 15 bullets and 1,500 characters if it has no limit. If a trial would need a new line and the section is full, wait until there is room. Keep the existing rules intact so removing the trial line can restore the prior policy.
