---
name: alpacawork-modelpickoptimizer
description: An alpacawork add-on that optimizes the choice of model and effort over time. Owners and coordinators use it when placing work that may run lighter before a review, when requesting work under a rule with a trial mark, when the user asks to survey past turns for settings that cost more than they need and to check a hypothesis by replaying them, and when proposing a model rule. Skip it when the user named the model or effort for this work.
---

# alpacawork-modelpickoptimizer (optimize the choice of model and effort)

These rules are added on top of the alpacawork skill. The project policy may list model rules: bullets that map a kind of work to an agent, a model and an effort, read from the top with the first fitting bullet used. This skill is how those rules get cheaper, in model and in effort, without growing. It does not change the alpacawork skill's guardrails, and the scope of approval follows "Approval defaults" there.

For work under an applicable rule with a trial mark, follow [Requesting work under a marked rule (印の行で頼むとき)](references/marked-rule.md). After observation ends, use the approved rule as written.

Sections 1 and 2 apply while placing ordinary work. Sections 3 to 6 are an optimization run, which the user starts: it surveys past turns, states hypotheses, replays only the turns they need, and reports. Section 7 applies to both.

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

## 3. Survey: where the effect is

Read the records first; trials are paid for after. If the records alone settle a question, do not replay.

- **Start from the ledger.** Each project keeps what this skill found in its folder, at `addons/alpacawork-modelpickoptimizer/ledger.md` (`task file get --task <project ID> --path …`). Read it before any other record: the period already surveyed, and each hypothesis with its state (dropped, tried, adopted, taken back), the reason in one line and the task holding the grounds. Survey only the time after it ends. Do not raise a dropped hypothesis again unless what dropped it has changed (the models offered, the policy line, the volume of the kind); say which.
- **Current setting: the project policy.** The model and effort the rules give today for that kind of work, not what the old Run happened to use. Where no rule fits the kind, it is what most Runs of the kind used, and a pass proposes a new rule. The rules are also where an already adopted trial shows: do not try a kind whose rule already names a lighter builder and its reviewer.
- **Choose by where the tokens are and what could be saved.** Start from `analysis turns` totals (`--by model`, `effort`, `role`, `taken`), then the rows behind the largest. Read tokens as a spread, not every turn. Turns whose result has no recorded verdict count as neither good nor bad; say how many there are.
  - **Few corrections are a hint of excess, not the proof.** Most tasks have none, easy or not, and such work is often small already. Add: how much it uses in total, whether it ended in one Run, and whether a review's findings were later acted on.
  - **Many corrections are a hint the other way.** Read why (an added wish, a misread, findings handed over piece by piece, waiting). Only where misreads by the model are the cause, a heavier setting that gets it right the first time may be the cheaper one. Where they are not, the fix is how the work is run, which no model rule settles: report it.
  - **Describe the kind so that a request alone shows it.** A rule is applied before the work starts. Corrections and tokens, known only afterwards, cannot define the kind.
- **Leave out**: work with outside effects (merge, release, deploy, sending, deletion), work that depends on the flow of a conversation, work judged by the user's taste in how it looks, and work whose request cannot be read without records written later.
- **The unit is one turn**: one message from the user, up to the answer to it. Take it from `analysis turns --turn <ID>`; its words and Runs say what was asked and done. Prefer turns that ran as one Run. In a turn with members, the unit may be one request to a member and its reply. Leave out a turn that shares its Run with another message, one whose owner is unknown, and one whose references cannot be restored as they were then. Do not trim the words to make a turn fit. For a review, the case must have a verdict and findings that were then acted on.
- **Review marked rules first** as [Review the recorded work](references/marked-rule.md#review-the-recorded-work) says, for every rule under observation.

## 4. Hypothesis and verification plan

- **Write the hypothesis in six lines** in the task folder (`hypothesis.md`):
  1. Kind: how a request shows it, cases and tokens per month.
  2. Why its current setting looks wrong, from the records, and what that does not show.
  3. Setting to try, and why it should be enough.
  4. Saving per month, counted on the kind as described and not on the larger work around it, and what the trial costs: replays, judging, and the owner's own work.
  5. What a failure in daily use costs and who would catch it; from that, the cases (below).
  6. What ends it: the result at which it is dropped.
- **The setting follows from the reason; it is not one step down for every kind.** Use what "Which to lower" (section 2) says each change suits, applied to why the hypothesis thinks the current setting is wrong. Start from the cheapest setting that reason supports; when it fails, let how it failed choose the next. At most two settings per kind. A heavier setting is in scope where the records point to it (section 3). Weigh the price per token as well when the model changes: tokens alone do not compare two models.
- **The cases follow from the risk.** A replay cannot prove a failure rate: three passes of three still allow a true rate of up to 63%, five of five 45% (95% bound). It shuts out settings that fail often. The rest is checked by the rules' first real cases, as above.

  | If the kind fails in daily use | Cases |
  |---|---|
  | A later review catches it and it is undone easily | 3 |
  | The work is itself the safeguard (a review), or is used without one | 5 or more, with about 15 findings that were acted on, counted by finding |
  | It acts outside or cannot be undone | none; the kind is left out |

  Take the hardest first (most tokens, or a correction), and at least two different sub-kinds. Say how they were chosen.
- **Drop what does not pay.** If even the best estimate does not recover the trial's cost in one month of that work, do not try it: a setting is worth about as long as the models offered stay the same.
- **Show the hypotheses to the user, in order of worth, and ask which to try**, together with the cap when it is not set. Trials start after the answer.
- A run needs a cap on the tokens its trials and their reviews may use. Read it from the project policy. If the policy has none, do this section, then ask the user for the cap, giving an estimate per case from the original Runs and what each choice buys. The answer goes into the policy as one line through the coordinator, so later runs do not ask again.
- Count input, output, cache writes and cache reads together, as `analysis usage` does. Stop before a case that would pass the cap, and report what was left undone, with the trials' use and the whole task's use apart.
- How often to run is asked only when the run is scheduled. Until then the user starts each one.

## 5. Verification

### Replay

- **A policy floor is for daily work, not for the trial.** A general limit such as "this model at high or above" does not stop an isolated trial. Prohibitions on outside effects, approvals and secrets do apply to it.
- **Verbatim, isolated, unaware.** The instruction goes in without a changed character; the trial cannot open the finished version; it is not told it is a trial or which model runs. How: [references/replay.md](references/replay.md).
- **Check for leaks before reading the result.** In its output (or `run steps`), look for paths outside the clone, the hosting site, local servers and other records. A trial that read the finished version is void, whatever its result. Say what could not be checked.

### Compare

- **The current setting judges**, in a new conversation in the same fence, given the instruction verbatim and the two results as A and B in an order chosen at random.
  - Neither author, model nor effort is told, and paths, links and commit names that give the source away are rewritten. A build goes in as two clones of the starting commit, each with one diff applied. The file that says which is A stays outside what the judge can open.
  - It lists every difference the user would notice, situation by situation, and for each result the faults that would need a large fix (change of approach, rework of a large part, missed requirement) and the small ones. It says whether the results differ in the operations the instruction covers, and lists the differences outside them apart.
  - For a review it checks every required finding, and the list of findings acted on (which comes from one of the two), against the code, and whether either wrongly passed the work.
- **Read the verdict in order, and stop paying as soon as the grounds are enough.**
  1. The results do not differ and neither needs a large fix: the case passes.
  2. They differ: replay it once on the current setting under the same conditions, and have the same judge compare again. The accepted result is one sample. (For a heavier setting, read "lighter" as the setting tried; it passes only if the corrections the accepted result needed are gone.) When the replay is like the lighter result, the difference is variation, and the case passes if no large fix is needed, else it is undecided. When it is like the accepted one, the case fails if a large fix is needed or the lighter result is clearly worse, and passes otherwise.
  3. A failed case ends this setting for the kind: record whether it points to the effort (skipped steps, unchecked claims, shallow reasoning) or the model (missing knowledge, invented facts, a misread request).
- **The kind passes** when the planned number of cases passed and none failed. An undecided case counts as neither: replace it or leave the kind undecided. Say how many cases it rests on and what it does not show.
- **Tokens**: measured for each replay. Against the original Run, say what that Run includes and the replay does not; a case replayed on the current setting gives the fair figure. Report the trials' use and the whole task's use apart. Say what the lighter side checked less, when it did. A lighter side that saves little is not worth a rule.
- **The criteria.** These three decide a case:

  | Criterion | Passes when |
  |---|---|
  | Requirements | Everything the instruction asks is met, with no misreading that matters |
  | Major rework | None needed: no change of approach, rework of a large part or missed requirement |
  | Same in the operations asked for | In what the instruction covers, no difference, or one the replay shows to be variation |

  Outside them, report as reference, not as a pass or a fail: small faults of the lighter result, choices the instruction left open, what was verified and what was not, and token usage over the same work. A fault the user would meet is never hidden behind a pass: name it.
- **Keep the results for comparison** as [references/comparison.md](references/comparison.md) says. Keep the cases, commits, results and grounds in the task folder. None of it goes into the policy.

## 6. Report

Draft the report and the question with the skill the policy names for that purpose, or an available one such as askmeclearly. Use the plain terms of a system report in the user's language (requirements, evaluation, verification, token usage), not spoken phrases. Only these parts, in this order, each entry one line. Write all of them to `report.md` in the task folder; where the task report is shorter than that, keep parts 1 to 5 in it and link the file for the rest:

1. **Conclusion**: what one can say of the lighter setting and of its faults, on how many cases, whether a rule change is proposed, the rule for proposing one, and what applies until then.
2. **Overview**, a table: the hypothesis (aim, expected saving, what would end it); what was done; the baseline (model and effort); the candidate (model and effort); the evaluator (model and effort, and that it did not know whose result was whose).
3. **Tasks**, a table with one row per task: its ID and title, what was tried, verdict.
4. **Deciding criteria**, a table: criterion, pass condition, passed cases of evaluated ones.
5. **Reference**, a table: the small faults, the differing choices, the verification and the token usage. Where a figure cannot be compared, say why instead of giving a rate.
6. **Policy change**: the current and the proposed text of each changed line, side by side in a two-column table with the changed words in bold, and rules and characters before and after; or one line when nothing changes. In a short report, link the table.
7. **Limitations** (in the file): the ones that could change the user's answer, at most three lines; include an evaluator that shares the baseline's model.
8. **Details**: links.

Cases and criteria are rows, so that no table widens as cases are added. No two parts may read as contradicting: where a verdict and a difference seem to, say why the difference does not decide. Then read the report once as someone who sees only it, and cut what does not help them decide. Leave out the steps taken, the mechanism of the trials and corrections that change nothing the user decides. The question asks one thing at a time.

## 7. Rewrite the model rules

- **The project policy is the only place that says which model does what.** This skill's reports and the trial records are grounds; nobody picks a model from them. Propose, do not write: after the kind passes, put the rule to add or change, with its wording, to the user as a question. The coordinator writes the policy when the user agrees. A failed kind leaves the rules as they are.
- **Propose, do not write.** After a passing trial, the owner proposes the exact wording of the rule in the report. When the user agrees, the coordinator [writes and marks the rule](references/marked-rule.md#record-an-agreed-change).
- **Describe the work by its nature.** Write a rule by the work's scope, the weight of its judgment and how much it reads, not by a task's title or topic, so it fits the next task of the same kind. Widen an existing rule before adding a new one.
- **Keep the first match right.** Place a rule above any broader rule it overlaps.
- **Stay within the limit.** Keep the rules within the limit the policy states (15 bullets and 1500 characters if it states none). When an addition would exceed it, merge rules of similar nature into one, then drop supporting notes such as why a rule was chosen.
- **Update the ledger last**, whether or not a rule changed, with `task file put` (the digest of the version you read): the period now surveyed, and one line per hypothesis touched (state, date, reason, task). Grounds stay in the task folder; the ledger only points to them. Keep it under about 60 lines by merging hypotheses on the same kind.
