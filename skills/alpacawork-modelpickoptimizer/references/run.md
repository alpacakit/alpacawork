# Optimization run

A run the user starts: survey past turns, state hypotheses, replay only the turns they need, report, and propose rules as the skill's section 4 says. Its trials are replays only; work in progress is placed as sections 1 and 2 of the skill say.

## Survey: where the effect is

Read the records first; trials are paid for after. If the records alone settle a question, do not replay.

- **Start from the ledger.** Each project keeps what runs found at `addons/alpacawork-modelpickoptimizer/ledger.md` in its folder (`task file get --task <project ID> --path … --output <file>`). Read it first: the period already surveyed, and each hypothesis with its state (open, dropped, tried, adopted, taken back), the reason in one line and the task holding the grounds. Pick up open hypotheses first, then survey only the time after the period. With no ledger, this is the first run: survey the last 28 days. Do not raise a dropped hypothesis again unless what dropped it has changed (the models offered, the policy line, the volume of the kind); say which.
- **Then review marked rules** as [Review the recorded work](marked-rule.md#review-the-recorded-work) says, for every rule under observation.
- **Current setting: the project policy.** The model and effort the rules give today for that kind of work, not what the old Run happened to use. Where no rule fits the kind, it is what most Runs of the kind used, and a pass proposes a new rule. The rules are also where an already adopted trial shows: do not try a kind whose rule already names a lighter builder and its reviewer.
- **Choose by where the tokens are and what could be saved.** Start from `analysis turns` totals (`--by model`, `effort`, `role`, `decision`), then the rows behind the largest. Read tokens as a spread, not every turn. Turns whose result has no recorded verdict count as neither good nor bad; say how many there are.
  - **Few corrections are a hint of excess, not the proof.** Most tasks have none, easy or not, and such work is often small already. Add: how much it uses in total, whether it ended in one Run, and whether a review's findings were later acted on.
  - **Many corrections are a hint the other way.** Read why (an added wish, a misread, findings handed over piece by piece, waiting). Only where misreads by the model are the cause, a heavier setting that gets it right the first time may be the cheaper one. Where they are not, the fix is how the work is run, which no model rule settles: report it.
  - **Describe the kind so that a request alone shows it.** A rule is applied before the work starts. Corrections and tokens, known only afterwards, cannot define the kind.
- **Leave out**: work with outside effects (merge, release, deploy, sending, deletion), work that depends on the flow of a conversation, work judged by the user's taste in how it looks, and work whose request cannot be read without records written later.
- **The unit is one turn**: one message from the user, up to the answer to it. Take it from `analysis turns --turn <ID>`; its words and Runs say what was asked and done. Prefer turns that ran as one Run on today's setting for the kind, so the accepted result is a sample of what is being compared. In a turn with members, the unit may be one request to a member and its reply. Leave out a turn that shares its Run with another message, one whose owner is unknown, and one whose references cannot be restored as they were then. Do not trim the words to make a turn fit. For a review, the case must have a verdict and findings that were then acted on.

## Hypothesis and verification plan

- **Write the hypothesis in six lines** in the task folder (`hypothesis.md`):
  1. Kind: how a request shows it, cases and tokens per month.
  2. Why its current setting looks wrong, from the records, and what that does not show.
  3. Setting to try, and why it should be enough.
  4. Saving per month, counted on the kind as described and not on the larger work around it, and what the trial costs: replays, judging, and the owner's own work.
  5. What a failure in daily use costs and who would catch it; from that, the cases (below).
  6. What ends it: the result at which it is dropped.
- **The setting follows from the reason; it is not one step down for every kind.** Use what "Which to lower" in the skill's section 2 says each change suits, applied to why the hypothesis thinks the current setting is wrong. Start from the cheapest setting that reason supports; when it fails, let how it failed choose the next. At most two settings per kind. A heavier setting is in scope where the records point to it (Survey); propose it as an ordinary rule change, without a trial mark. Weigh the price per token as well when the model changes: tokens alone do not compare two models.
- **The cases follow from the risk.** A replay cannot prove a failure rate: three passes of three still allow a true rate of up to 63%, five of five 45% (95% bound). It shuts out settings that fail often. The rest is checked by the rule's first ten real cases after the user agrees, as [Review the recorded work](marked-rule.md#review-the-recorded-work) says.

  | If the kind fails in daily use | Cases |
  |---|---|
  | A later review catches it and it is undone easily | 3 |
  | The work is itself the safeguard (a review), or is used without one | 5 or more, with about 15 findings that were acted on, counted by finding |
  | It acts outside or cannot be undone | none; the kind is left out |

  Take the hardest first (most tokens, or a correction), and at least two different sub-kinds. Say how they were chosen.
- **Drop what does not pay.** If even the best estimate does not recover the trial's cost in one month of that work, do not try it: a setting is worth about as long as the models offered stay the same.
- **Show the hypotheses to the user, in order of worth, and ask which to try**, together with the cap when it is not set. Trials start after the answer.
- A run needs a cap on the tokens its trials and their reviews may use. Read it from the project policy. If the policy has none, write the hypotheses, then ask the user for the cap, giving an estimate per case from the original Runs and what each choice buys. The answer goes into the policy as one line through the coordinator, so later runs do not ask again.
- Count input, output, cache writes and cache reads together, as `analysis usage` does. Stop before a case that would pass the cap, and report what was left undone, with the trials' use and the whole task's use apart.

## Replay

- **A policy floor holds unless the user lifts it.** A setting below a general limit such as "this model at high or above" is named as such in the hypotheses, and tried only when the user chooses it. Prohibitions on outside effects, approvals and secrets always apply.
- **Verbatim, isolated, unaware.** The instruction goes in without a changed character; the trial cannot open the finished version; it is not told it is a trial or which model runs. How: [replay.md](replay.md).
- **Check for leaks before reading the result.** In its output (or `run steps`), look for paths outside the clone, the hosting site, local servers and other records. A trial that read the finished version is void, whatever its result. Say what could not be checked.

## Compare

- **The current setting judges** (not the daily trial reviewer: the question is whether the lighter result matches what today's setting accepts), in a new conversation in the same fence, given the instruction verbatim and the two results as A and B in an order chosen at random.
  - Neither author, model nor effort is told, and paths, links and commit names that give the source away are rewritten. A build goes in as two clones of the starting commit, each with one diff applied. The file that says which is A stays outside what the judge can open.
  - It lists every difference the user would notice, situation by situation, and for each result the faults that would need a large fix (change of approach, rework of a large part, missed requirement) and the small ones. It says whether the results differ in the operations the instruction covers, and lists the differences outside them apart.
  - For a review it checks every required finding, and the list of findings acted on (which comes from one of the two), against the code, and whether either wrongly passed the work.
- **Read the verdict in order, and stop paying as soon as the grounds are enough.**
  1. The results do not differ and neither needs a large fix: the case passes.
  2. They differ: replay it once on the current setting under the same conditions, and have the same judge compare again. The accepted result is one sample. (For a heavier setting, read "lighter" as the setting tried; it passes only if the corrections the accepted result needed are gone.) When the replay is like the lighter result, the difference is variation, and the case passes if no large fix is needed, else it is undecided. When it is like the accepted one, the case fails if a large fix is needed or the lighter result is clearly worse, and passes otherwise.
  3. A failed case ends this setting for the kind: record whether it points to the effort (skipped steps, unchecked claims, shallow reasoning) or the model (missing knowledge, invented facts, a misread request).
- **The kind passes** when the planned number of cases passed and none failed. An undecided case counts as neither: replace it or leave the kind undecided. Say how many cases it rests on and what it does not show.
- **Tokens**: measured for each replay. Against the original Run, say what that Run includes and the replay does not; a case replayed on the current setting gives the fair figure. Say what the lighter side checked less, when it did.
- **The criteria.** These three decide a case:

  | Criterion | Passes when |
  |---|---|
  | Requirements | Everything the instruction asks is met, with no misreading that matters |
  | Major rework | None needed: no change of approach, rework of a large part or missed requirement |
  | Same in the operations asked for | In what the instruction covers, no difference, or one the replay shows to be variation |

  Outside them, report as reference, not as a pass or a fail: small faults of the lighter result, choices the instruction left open, what was verified and what was not, and token usage over the same work. A fault the user would meet is never hidden behind a pass: name it.
- **Keep the results for comparison** as [comparison.md](comparison.md) says. Keep the cases, commits, results and grounds in the task folder. None of it goes into the policy.

## Report

Draft the report and the question with the skill the policy names for that purpose, or an available one such as alpacawork-betterreport. Use the plain terms of a system report in the user's language (requirements, evaluation, verification, token usage), not spoken phrases. Only these parts, in this order, each entry one line. Write all of them to `report.md` in the task folder; where the task report is shorter than that, keep parts 1 to 5 in it and link the file for the rest:

1. **Conclusion**: what one can say of the lighter setting and of its faults, on how many cases, whether a rule change is proposed, the rule for proposing one, and what applies until then.
2. **Overview**, a table: the hypothesis (aim, expected saving, what would end it); what was done; the baseline (model and effort); the candidate (model and effort); the evaluator (model and effort, and that it did not know whose result was whose).
3. **Tasks**, a table with one row per task: its ID and title, what was tried, verdict.
4. **Deciding criteria**, a table: criterion, pass condition, passed cases of evaluated ones.
5. **Reference**, a table: the small faults, the differing choices, the verification and the token usage. Where a figure cannot be compared, say why instead of giving a rate.
6. **Policy change**: the current and the proposed text of each changed line, side by side in a two-column table with the changed words in bold, and rules and characters before and after; or one line when nothing changes. In a short report, link the table.
7. **Limitations** (in the file): the ones that could change the user's answer, at most three lines; include an evaluator that shares the baseline's model.
8. **Details**: links.

Cases and criteria are rows, so that no table widens as cases are added. No two parts may read as contradicting: where a verdict and a difference seem to, say why the difference does not decide.

## Ledger

- **Update the ledger last**, whether or not a rule changed, with `task file put --expected-digest <digest of the version you read>` (no digest when it is new), in the policy's language: the period now surveyed, and one line per hypothesis touched (state, date, reason, task). A hypothesis left untried (over the cap, or not chosen) stays open. Grounds stay in the task folder; the ledger only points to them. Keep it under about 60 lines by merging hypotheses on the same kind.
