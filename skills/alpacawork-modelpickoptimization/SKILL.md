---
name: alpacawork-modelpickoptimization
description: An alpacawork add-on that optimizes the choice of model and effort over time. Owners and coordinators use it to consider lighter settings for work reviewed before use, read trial reviews, and propose model rules. Consider a trial when the user has named neither the builder's model nor effort and the applicable rule has yet to adopt a lighter setting. For work under an AI-proposed rule, open it for the rule's trial mark only.
---

# alpacawork-modelpickoptimization (optimize the choice of model and effort)

These rules are added on top of the alpacawork skill. The project policy may list model rules: bullets that map a kind of work to an agent, a model and an effort, read from the top with the first fitting bullet used. This skill is how those rules get cheaper, in model and in effort, without growing. It does not change the alpacawork skill's guardrails, and the scope of approval follows "Approval defaults" there.

For work under an applicable rule with a trial mark, follow [Requesting work under a marked rule (印の行で頼むとき)](references/marked-rule.md). After observation ends, use the approved rule as written.

## 1. Start point

- The start point is the model and effort the work would get without a trial, chosen as [alpacawork's request procedure](../alpacawork/references/request.md) says: what the user named for this work, else the first fitting model rule, else the default AI in the configuration.
- When the policy has no model rules, the default AI is the start point for every piece of work. Trials and proposals below work the same way; the first passing trial proposes the first rule.

## 2. Try lighter, or not

- **Try** one step lighter than the start point when all of these hold. One step is one level lower effort on the same model, or the next cheaper model.
  - The work will be reviewed before anyone uses its result (a build that is reviewed, an investigation whose answer is checked).
  - It can wait for a review and, if that fails, a second run.
  - The user named neither the model nor the effort, and "Which to lower" below finds a step to take.
  - The start point has no AI mark (standalone or inherited from a group) and does not already name a lighter builder and its reviewer. Use an adopted lighter rule as written.
  - No earlier trial of the same kind of work failed on that step, unless the models offered have changed since. Undecided cases leave that step eligible for another case.
- **Do not try** otherwise: use the start point as it is, and write nothing about it.
- **One step, one change.** Lower either the effort or the model, never both at once, so a failed review shows which one was too light.
- **Which to lower.** Take the first that fits; if neither fits, do not try.
  - **The effort**, when it is not already the model's lowest and the work does not lean on reasoning. It keeps the model's knowledge and instruction following, so it is usually the smaller change. It fits work that is well specified, or mostly reading, searching and tool calls. It does not fit work with many dependent reasoning steps (planning, debugging, a design choice) or a long run on its own, where a low effort skips checks, stops early or reports done without verifying.
  - **The model**, when the work is routine and its quality depends on following clear instructions rather than on reasoning or knowledge (sorting, extracting, summarizing within a clear frame, a small change that follows an existing pattern). It does not fit work that needs broad knowledge, a long context, judgment on an ambiguous request, or reliable tool use across many steps. After changing the model, use that model's usual effort, since effort levels are not equivalent across models.
- **How.** Choose the [trial reviewer](#choose-the-trial-reviewer) before running the lighter work. The reviewer checks the result in a separate conversation from the builder's. Ask them to give evidence for any major issue they consider independent of the lighter setting. Have the lighter builder handle small fixes. If the result needs major rework, do the work again at the start point.
- **Judge.** The trial passes when it needs no major rework (a change of approach, rework of a large part, or a missed requirement). A stronger reviewer can find issues that would also affect the start point, such as a gap in the request itself. If the reviewer gives evidence that the major issue is unrelated to the lighter setting, leave the case undecided and try a different case. Otherwise record what the failure points to, such as shallow reasoning for effort or missing knowledge for model choice.
- **Record.** Use `--placed-as lighter` when placing or launching the trial. Record how you took the returned result with `--taken` on your next instruction or release. Read the trial Run’s tools, tests and basis with `run summary --run <ID>`. In the task report, name the builder and reviewer settings, the trial verdict and the evidence behind it.

### Choose the trial reviewer

1. Use the reviewer the user named for this work. Otherwise use the trial reviewer named in the project policy. If the named reviewer you would use is unavailable, for example because of a usage limit or missing configuration, skip the trial and do the work at the start point.
2. When neither names a reviewer, use the first available profile and settings in `references/trial-reviewers.md`, if present. Check the effective agents in `alpacawork config get`. Use the start point for review if the file is absent or no entry is available.
3. If the selected reviewer would use the same model and effort as the lighter builder, use the start point for review.

## 3. Rewrite the model rules

- **Propose, do not write.** After a passing trial, the owner proposes the exact wording of the rule in the report. When the user agrees, the coordinator [writes and marks the rule](references/marked-rule.md#record-an-agreed-change).
- **Describe the work by its nature.** Write a rule by the work's scope, the weight of its judgment and how much it reads, not by a task's title or topic, so it fits the next task of the same kind. Widen an existing rule before adding a new one.
- **Keep the first match right.** Place a rule above any broader rule it overlaps.
- **Stay within the limit.** Keep the rules within the limit the policy states (15 bullets and 1500 characters if it states none). When an addition would exceed it, merge rules of similar nature into one, then drop supporting notes such as why a rule was chosen.
