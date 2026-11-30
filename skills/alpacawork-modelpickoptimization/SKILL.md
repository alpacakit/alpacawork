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
- **Pick 2 or 3 cases of one kind** that were accepted, ask for one result, and stay readable on their own (the request text and its attachments, without other records). For a review, the case must have a verdict and findings that were then acted on. Say how the cases were chosen, so that they are not only the easy ones.

## 3. Replay

- **One step, one change.** Lower either the model or the effort, one step (the next lower effort on the same model, or the next cheaper model at its usual effort). Lower the effort for work that is well specified or mostly reading, searching and tool calls; lower the model for routine work that follows clear instructions. Skip a step an earlier trial of that kind failed, unless the models offered changed.
- **A policy floor is for daily work, not for the trial.** A general limit such as "this model at high or above" does not stop an isolated trial. Prohibitions on outside effects, approvals and secrets do apply to it.
- **The starting commit.** For a build, the parent of the first commit of its pull request (`git merge-base <PR head> <main>`, the head by `git fetch origin pull/<number>/head` when the branch is gone; if main was merged into the branch, the parent of the oldest commit instead). For a review, the commit the Run's `run conditions` or its request names, together with its base commit. The old branch is not a starting point: it holds the finished work.
- **A clone with that history only.** In a new empty directory: `git init`, then `git fetch --depth 1 file://<repo> <full commit SHA>` (for a review, fetch the base as well), check it out, remove `.git/FETCH_HEAD`, add no remote. A `git worktree` is not isolation: it shares every object of the repository, the finished version included. Install dependencies there from the local store, and delete the clone when the run ends.
- **Place a member of this task in that directory** (`task request --cwd`), with `--placed-as lighter`. It gets this task's own title, values and project policy, so keep the answer out of them until the trials end. It therefore knows it is a trial, and may work more carefully than on ordinary work.
- **What it is given:**
  - The request part and the user's words from the launch prompt of the original work's first Run (`run get --run <ID> --kind prompt`). `task get` today shows the result, and the rest of that prompt lists ways to read it.
  - Every file the request names, copied in. A line that points to another record: copy in what it said then, or drop the case. Dropping the line changes the work.
  - Only what cannot hold here is reworded: paths, and an end in a merge, a release or a question becomes a result left in the clone.
- **What it may not read**: the repository's hosting site, other clones or worktrees, alpacawork records, memory files, the installed files of the product being built. Leave it everything else the original could use, such as the web and the same skills: a handicap the original did not have shows up as a weaker model.
- **Check for leaks before reading the result.** Filter the listed steps (`run steps`) for paths outside the clone, `gh`, `curl` and `alpacawork` reads of the original task, and read in full (`--step <n>`) those that match, those with `more` above 0, and those as long as the listing's cut (240 characters). A trial that read the finished version is void, whatever its result. Say in the results which steps could not be read in full.

## 4. Compare

- **The current setting judges**, in a new conversation, given the original request and the two results as A and B in an order chosen at random.
  - Neither author, model nor effort is told, and the results are rewritten so that the source cannot be told from paths, links or commit names. A build goes in as two clones of the starting commit, each with one diff applied.
  - The file that says which is A, and the placement records, stay outside every folder the judge is pointed to. The judge may not read what the trial may not, and its steps are checked the same way.
  - Asked for each: does it meet the request, which faults would need a large fix (change of approach, rework of a large part, missed requirement), which are small.
  - A build is judged on its diff and its behavior in the clone. A review is judged on which of the findings that were acted on it also found, on any finding that does not hold, and on whether it wrongly passed the work. The list of findings acted on comes from one of the two, so the judge checks it, and every other required finding, against the code.
- **A case passes** when the lighter result needs no large fix and is not clearly worse than the accepted one. **The kind passes** when at least two cases pass and none fails; an undecided case (below) counts as neither.
- **On a failed case, replay it once on the current setting** under the same conditions, before reading the failure as the lighter side's: the accepted result is one sample too. When that replay falls short in the same way, the case is undecided, neither a pass nor a fail; try another case while the cap allows, and otherwise leave the kind as not yet tried. When it does not, the case fails and ends the kind for this step: record the kind of failure (skipped steps, unchecked claims or shallow reasoning point to the effort; missing knowledge, invented facts or a misread request point to the model).
- **The saving** is measured on one case per kind replayed on the current setting too: an owner's original Run also holds placing members, the pull request and waiting, which a replay does not do. Say what the lighter side checked less, when it did. A lighter side that saves little is not worth a rule.
- Keep the cases, commits, results and grounds in the task folder. None of it goes into the policy.

## 5. Propose the model rules

- **The project policy is the only place that says which model does what.** This skill's reports and the trial records are grounds; nobody picks a model from them. Propose, do not write: after the kind passes, put the rule to add or change, with its wording, to the user as a question. The coordinator writes the policy when the user agrees. A failed kind leaves the rules as they are.
- **Describe the work by its nature**: its scope, the weight of its judgment, how much it reads. Not a task's title. Widen an existing rule before adding a new one, and place a rule above any broader one it overlaps.
- **Mark who and when** at the end of each rule whose assignment or limit is written or changed (not for wording alone): `[user 261130]` for one the user set, `[trial 261130]` for one the user agreed to after a trial, dated YYMMDD, in the policy's language. No names, reasons or task IDs: the policy's history holds the rest. An unmarked rule keeps no mark until its next change; do not guess its date.
- **Stay within the limit** the policy states (15 bullets and 1500 characters if it states none), marks included. Merge rules of similar nature first, then drop notes on why a rule was chosen.
