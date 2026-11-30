---
name: alpacawork-modelpickoptimization
description: An alpacawork add-on that finds, in the records of past Runs, kinds of work that could run on a lighter model or effort, replays a few of them on the lighter side in isolation, and proposes the model rule to change. Use it when the user asks to optimize, test or review the choice of model and effort, when answering how such a trial went, and when proposing to add or change a model rule in the project policy. Skip it when doing or placing ordinary work (use the project policy's model rules as written).
---

# alpacawork-modelpickoptimization (optimize the choice of model and effort)

These rules are added on top of the alpacawork skill. The project policy may list model rules: bullets that map a kind of work to an agent, a model and an effort, read from the top with the first fitting bullet used. This skill is how those rules get cheaper without growing. A run of it is one task: find kinds of work worth trying, replay past cases of them on a lighter side, compare with what was accepted, and propose rule changes. Ordinary work is never the trial: it uses the rules as they are. The alpacawork skill's guardrails and approval rules hold throughout.

## 1. Before the first trial: the token cap

- A run needs a cap on the tokens its trials and their reviews may use. Read it from the project policy. If the policy has none, do steps 2 and 3 as far as they cost no trial, then ask the user for the cap, giving an estimate per case from the original Runs and what each choice buys. The answer goes into the policy as one line through the coordinator, so later runs do not ask again.
- Count input, output, cache writes and cache reads together, as `analysis usage` does. Stop before a case that would pass the cap, and report what was left undone, with the trials' use and the whole task's use apart.
- How often to run is asked only when the run is scheduled. Until then the user starts each one.

## 2. Find

- **Current setting: the project policy.** The model and effort the rules give today for that kind of work, not what the old Run happened to use. Where no rule fits the kind, it is what most Runs of the kind used, and a pass proposes a new rule. The rules are also where an already adopted trial shows: do not try a kind whose rule already names a lighter builder and its reviewer.
- **Choose kinds by the records**: many Runs or many tokens, and accepted with little fixing. Use `analysis usage` and `analysis tasks --by model`, then `analysis list` for the tasks (`--set passed` against `--set reworked`) and `task get --include reasons,usage --runs <count>` for how each result was taken. Read tokens as a spread over the kind's Runs and do not read every task.
- **Leave out**: work with outside effects (merge, release, deploy, sending, deletion), work that depends on the flow of a conversation, work judged by the user's taste in how it looks, and work whose request cannot be read without records written later.
- **The unit is one instruction**: from what the user (or the coordinator in their words) sent, up to the AI's first result or question. Pick instructions that started a new conversation, ask for one result and whose references (attachments, other records) can be restored as they were then. Leave out the others; do not trim an instruction to make it fit. For a review, the case must have a verdict and findings that were then acted on.
- **About 5 cases of one kind.** Before starting, estimate them against the cap from the original Runs, and take fewer when it does not fit, saying so. Say how the cases were chosen, so that they are not only the easy ones.

## 3. Replay

- **One step, one change.** Lower either the model or the effort, one step (the next lower effort on the same model, or the next cheaper model at its usual effort). Lower the effort for work that is well specified or mostly reading, searching and tool calls; lower the model for routine work that follows clear instructions. Skip a step an earlier trial of that kind failed, unless the models offered changed.
- **A policy floor is for daily work, not for the trial.** A general limit such as "this model at high or above" does not stop an isolated trial. Prohibitions on outside effects, approvals and secrets do apply to it.
- **The starting commit.** For a build, the parent of the first commit of its pull request (`git merge-base <PR head> <main>`, the head by `git fetch origin pull/<number>/head` when the branch is gone; if main was merged into the branch, the parent of the oldest commit instead). For a review, the commit the Run's `run conditions` or its request names, together with its base commit. The old branch is not a starting point: it holds the finished work.
- **A clone with that history only.** In a new empty directory outside the code locations: `git init`, then `git fetch --depth 1 file://<repo> <full commit SHA>` (for a review, fetch the base as well), check it out, remove `.git/FETCH_HEAD`, add no remote. A `git worktree` is not isolation: it shares every object of the repository, the finished version included. Install dependencies there from the local store, and delete the clone when the run ends.
- **The instruction goes in verbatim.** From the original Run's launch prompt (`run get --run <ID> --kind prompt`), copy "Project policy", "Task" and "Request" without changing a character. Leave out the rest: it is how to operate alpacawork on the original task. A record or file the instruction refers to goes in as a file in the clone, as it was then: what the original Run read of it (`run steps --run <ID> --step <n>`), or `task values --at <time>`.
- **The trial's own rules go after it, under their own heading**: the working directory is the code as of the instruction; alpacawork and the hosting site are not available, the record is the final reply; where the copied references are; no push, pull request, merge or question, end with the result or the question written in the reply; stop what was started. Do not say it is a trial or which model runs.
- **Start the agent's CLI non-interactively in the clone** (for Claude, `claude -p --model <m> --effort <e> --output-format stream-json --verbose`, the prompt on stdin), not as a member of this task: a member is given this task's title and values, so it knows it is a trial. Remove the Run's variables (`ALPACAWORK_*`) from its environment and put stubs named `alpacawork` and the hosting site's CLI first in `PATH`, so it acts on no record. Take tokens from its final result record, and wait for it before you return. Where a CLI cannot be started so, use a member (`task request --cwd`, `--placed-as lighter`), keep the answer out of this task's values until the trials end, and say that it knew.
- **Fence it.** On Linux, [scripts/fence.py](scripts/fence.py) keeps its shell commands from opening anything outside the clone, the tools and the skills, without privileges: for Claude, set `CLAUDE_CODE_SHELL_PREFIX` to it, `FENCE_DIR` to the clone and `TMPDIR`, `CLAUDE_CODE_TMPDIR` and `FENCE_RW` to a temporary folder of its own (with `~/.claude/shell-snapshots` in `FENCE_RW`), and pass `--settings` with `permissions.deny` `Read(...)` for the code locations, the alpacawork data, memory, `~/.claude/projects` and the installed product, which cover its file tools. Try it first with a small command. Add to `FENCE_RW` what the project's tests need outside the clone; a tool the fence breaks is a handicap the original did not have. It does not limit the network.
- **Check for leaks before reading the result.** In its output (or `run steps`), look for paths outside the clone, the hosting site, local servers and other records. A trial that read the finished version is void, whatever its result. Say what could not be checked.

## 4. Compare

- **The current setting judges**, in a new conversation in the same fence, given the instruction verbatim and the two results as A and B in an order chosen at random.
  - Neither author, model nor effort is told, and paths, links and commit names that give the source away are rewritten. A build goes in as two clones of the starting commit, each with one diff applied. The file that says which is A stays outside what the judge can open.
  - It lists every difference the user would notice, situation by situation, and for each result the faults that would need a large fix (change of approach, rework of a large part, missed requirement) and the small ones. It says whether the results differ in the operations the instruction covers, and lists the differences outside them apart.
  - For a review it checks every required finding, and the list of findings acted on (which comes from one of the two), against the code, and whether either wrongly passed the work.
- **Read the verdict in order, and stop paying as soon as the grounds are enough.**
  1. The results do not differ and neither needs a large fix: the case passes.
  2. They differ: replay it once on the current setting under the same conditions, and have the same judge compare again. The accepted result is one sample. When the replay is like the lighter result, the difference is variation, and the case passes if no large fix is needed, else it is undecided. When it is like the accepted one, the case fails if a large fix is needed or the lighter result is clearly worse, and passes otherwise.
  3. A failed case ends the kind for this step: record whether it points to the effort (skipped steps, unchecked claims, shallow reasoning) or the model (missing knowledge, invented facts, a misread request).
- **The kind passes** when at least two cases pass and none fails; undecided cases count as neither. Say how many cases it rests on and what it does not show.
- **Tokens**: measured for each replay. Against the original Run, say what that Run includes and the replay does not; a case replayed on the current setting gives the fair figure. Report the trials' use and the whole task's use apart. Say what the lighter side checked less, when it did. A lighter side that saves little is not worth a rule.
- **The criteria.** These three decide a case:

  | Criterion | Passes when |
  |---|---|
  | Requirements | Everything the instruction asks is met, with no misreading that matters |
  | Major rework | None needed: no change of approach, rework of a large part or missed requirement |
  | Same in the operations asked for | In what the instruction covers, no difference, or one the replay shows to be variation |

  Outside them, report as reference, not as a pass or a fail: small faults of the lighter result, choices the instruction left open, what was verified and what was not, and token usage over the same work. A fault the user would meet is never hidden behind a pass: name it.
- **Keep the results for comparison** as [references/comparison.md](references/comparison.md) says. Keep the cases, commits, results and grounds in the task folder. None of it goes into the policy.

## 5. Propose the model rules

- **The project policy is the only place that says which model does what.** This skill's reports and the trial records are grounds; nobody picks a model from them. Propose, do not write: after the kind passes, put the rule to add or change, with its wording, to the user as a question. The coordinator writes the policy when the user agrees. A failed kind leaves the rules as they are.
- **Describe the work by its nature**: its scope, the weight of its judgment, how much it reads. Not a task's title. Widen an existing rule before adding a new one, and place a rule above any broader one it overlaps.
- **Mark who and when** at the end of each rule whose assignment or limit is written or changed (not for wording alone): `[user 261130]` for one the user set, `[trial 261130]` for one the user agreed to after a trial, dated YYMMDD, in the policy's language. No names, reasons or task IDs: the policy's history holds the rest. An unmarked rule keeps no mark until its next change; do not guess its date.
- **Stay within the limit** the policy states (15 bullets and 1500 characters if it states none), marks included. Merge rules of similar nature first, then drop notes on why a rule was chosen.

## 6. Report

Draft the report and the question with the skill the policy names for that purpose, or an available one such as askmeclearly. Use the plain terms of a system report in the user's language (requirements, evaluation, verification, token usage), not spoken phrases. Only these parts, in this order, each entry one line. Write all of them to `report.md` in the task folder; where the task report is shorter than that, keep parts 1 to 5 in it and link the file for the rest:

1. **Conclusion**: what one can say of the lighter setting and of its faults, on how many cases, whether a rule change is proposed, the rule for proposing one, and what applies until then.
2. **Overview**, a table: what was done; the baseline (model and effort); the candidate (model and effort); the evaluator (model and effort, and that it did not know whose result was whose).
3. **Tasks**, a table with one row per task: its ID and title, what was tried, verdict.
4. **Deciding criteria**, a table: criterion, pass condition, passed cases of evaluated ones.
5. **Reference**, a table: the small faults, the differing choices, the verification and the token usage. Where a figure cannot be compared, say why instead of giving a rate.
6. **Policy change**: the current and the proposed text of each changed line, side by side in a two-column table with the changed words in bold, and rules and characters before and after; or one line when nothing changes. In a short report, link the table.
7. **Limitations** (in the file): the ones that could change the user's answer, at most three lines; include an evaluator that shares the baseline's model.
8. **Details**: links.

Cases and criteria are rows, so that no table widens as cases are added. No two parts may read as contradicting: where a verdict and a difference seem to, say why the difference does not decide. Then read the report once as someone who sees only it, and cut what does not help them decide. Leave out the steps taken, the mechanism of the trials and corrections that change nothing the user decides. The question asks one thing at a time.
