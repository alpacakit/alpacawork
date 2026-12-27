---
name: alpacawork-modelpickoptimizer
description: An alpacawork add-on that optimizes the choice of model and effort over time. Owners and coordinators use it when placing work that may run lighter before a review, when requesting work under a model order being observed, when the user asks to survey past turns for settings that cost more than they need and to check a hypothesis by replaying them, and when proposing a model rule. Skip it when the user named the model or effort for this work.
---

# alpacawork-modelpickoptimizer (optimize the choice of model and effort)

Use model rules to lower the cost of reviewed work. This add-on preserves the alpacawork guardrails. Follow “Approval defaults” in the alpacawork skill's `SKILL.md`.

| When | Read |
|---|---|
| Placing work under observation, reviewing its first ten jobs or recording an agreed change | [Orders under observation](references/observation.md) |
| Choosing a reviewer when none was specified | [Trial reviewers](references/trial-reviewers.md), if present |
| Surveying past work at the user's request | [Optimization run](references/run.md) |
| Replaying a case | [Replay](references/replay.md) |
| Saving the results for comparison | [Comparison](references/comparison.md) |

## 1. Start point

Use the AI, model and effort the work would get without a trial. Follow “Sending requests” in the alpacawork skill's `references/request.md`. Check the effective order with `model rules preview` for the matching work and check, including inherited defaults.

## 2. Try lighter, or not

- **Try** one step lighter than the start point when all of these hold. One step is one level lower effort on the same model, or the next cheaper model.
  - The work will be reviewed before anyone uses its result (a build that is reviewed, an investigation whose answer is checked).
  - It can wait for a review and, if that fails, a second run.
  - The user named neither the model nor the effort, and "Which to lower" below finds a step to take.
  - The applicable order is neither an approved AI proposal (`origin: approved`) nor a trial, and no lighter builder and reviewer have already been adopted for this work.
  - No earlier trial of the same kind of work failed on that step (in the task records and, when present, the project's ledger, `addons/alpacawork-modelpickoptimizer/ledger.md`), unless the models offered have changed since. Undecided cases leave that step eligible for another case.
- **Do not try** otherwise: use the start point as it is, and write nothing about it.
- **One step, one change.** Lower either the effort or the model, never both at once, so a failed review shows which one was too light.
- **Which to lower.** Take the first that fits; if neither fits, do not try.
  - **The effort**, when it is not already the model's lowest and the work does not lean on reasoning. It keeps the model's knowledge and instruction following, so it is usually the smaller change. It fits work that is well specified, or mostly reading, searching and tool calls. It does not fit work with many dependent reasoning steps (planning, debugging, a design choice) or a long run on its own, where a low effort skips checks, stops early or reports done without verifying.
  - **The model**, when the work is routine and its quality depends on following clear instructions rather than on reasoning or knowledge (sorting, extracting, summarizing within a clear frame, a small change that follows an existing pattern). It does not fit work that needs broad knowledge, a long context, judgment on an ambiguous request, or reliable tool use across many steps. After changing the model, use that model's usual effort, since effort levels are not equivalent across models.
- **How.** Choose the [trial reviewer](#choose-the-trial-reviewer) before running the lighter work. The reviewer checks the result in a separate conversation from the builder's. Ask them to give evidence for any major issue they consider independent of the lighter setting. Have the lighter builder handle small fixes. If the result needs major rework, do the work again at the start point.
- **Judge.** The trial passes when it needs no major rework (a change of approach, rework of a large part, or a missed requirement). A stronger reviewer can find issues that would also affect the start point, such as a gap in the request itself. If the reviewer gives evidence that the major issue is unrelated to the lighter setting, leave the case undecided and try a different case. Otherwise record what the failure points to, such as shallow reasoning for effort or missing knowledge for model choice.
- **Record.** Use `--placed-as exception` with a short `--placed-note` when placing or launching a one-off trial. Record how you took the returned result with `--decision` on your next instruction or release. Read the trial Run’s tools, tests and basis with `run summary --run <ID>`. In the task report, name the builder and reviewer settings, the trial verdict and the evidence behind it.

### Choose the trial reviewer

1. Use the reviewer the user named for this work. Otherwise follow “Sending requests” in the alpacawork skill's `references/request.md` for any rule or policy choice specific to trial reviews. If the specified reviewer is unavailable, skip the trial and use the start point.
2. When no reviewer is specified, use the first available profile and settings in `references/trial-reviewers.md`, if present. Check `agents` and `offers.<agent>` in `alpacawork config get` ("Checking selectable values" in the alpacawork skill's `references/config.md`). Use the start point for review if the file is absent or no entry is available.
3. If the selected reviewer would use the same model and effort as the lighter builder, use the start point for review.

## 3. Optimization run

When the user asks to survey past work for settings that cost more than they need, follow [references/run.md](references/run.md): it reads the project's ledger first, surveys turns with `analysis turns`, writes hypotheses and the turns each needs, replays them in isolation, reports, and updates the ledger.

## 4. Propose a model rule

After a passing daily trial, the owner proposes the change in one line of the task report. After an optimization run, show the current and proposed settings and ask the user. A failed trial leaves the rules unchanged.

- Name the scope, work row and model order. Reuse a matching row. Describe new work by its scope, the judgment it needs and how much it reads so the next request can be classified before it starts.
- Keep within the limits the user set. Check what the change would affect, including work that inherits the order.
- For a lighter order, include the review of its first ten eligible jobs in the proposal.
- Only after the user agrees does the coordinator [record the change](references/observation.md#record-an-agreed-change). Keep the evidence in the report and trial records.
