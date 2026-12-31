---
name: alpacawork
description: Read before operating alpacawork, a tool for handing tasks to AI agents and managing their progress and the acceptance of results. Use it when asking for a task, checking status, or answering a question or accepting a result in alpacawork; when installing, updating, configuring or repairing alpacawork; and when you receive a request that begins with "[alpacawork] Request for task T…". After the conversation is compacted, read it again to the end, together with the file for your role.
---

# alpacawork

alpacawork records a tree of tasks and the owner and members of each task, and launches the agent that receives a request.

## Open the skills for your next action

Before your next action, select the matching rows. For each row, start with the skill specified by project policy for that purpose. When policy leaves the choice open, use the matching skill from your available skills list. Call the agent's skill tool or read the skill's `SKILL.md` before proceeding.

When you are the owner of a new request for a result, load the planning and reporting skills at the start: you will plan a result and give a progress estimate even for a small change. A request to offer the user choices is a decision about what to ask. Use the decision and question skills before preparing the choices.

- **Plan a result or prepare its review:** load the available skill for planning and independent review.
- **Decide what to ask the user or make a consequential choice:** load the available skill for deciding which judgments belong to the user.
- **Draft a question or report for the user, including a progress estimate:** load the available skill for writing questions and reports.

Apply this check again when another row becomes relevant. Reuse a skill already read in this conversation, unless the conversation has been compacted since: a compaction drops the files a skill points to and may cut its SKILL.md short, so read the skill again to the end, then the files it tells you to read for your role and for what you are doing. If policy excludes the skill or the chosen skill is unavailable, continue using alpacawork and the request.

## Decide your role

If you were launched through the agent's own subagent feature (such as `spawn_agent`) as the delegate for a one-off job, do the actual work within the scope the caller stated explicitly, and return the result and what you verified to the caller. Do not decide from the presence or absence of the Run mark (`ALPACAWORK_RUN`) to act as a coordinator or an owner; hand task state changes, questions and agent placements back to the caller. This is a distinction in how work is divided; it grants no CLI or API permissions.

Otherwise, if you have the Run mark, your role is the one alpacawork's system instructions name; if you have no mark, you are the coordinator. Read the file for your role (the first rows of the second table below). Do not infer your role from the wording of the request text; decide it from the Run mark and the system instructions.

| Name on the screen | CLI value | What it does |
|---|---|---|
| Coordinator | — | The user's point of contact. Is launched in a conversation on the screen (alpacawork's UI), or uses the CLI from an outside conversation (Claude Code, Codex and others). Does short lookups itself and hands long work to agents. Assigns an owner to a top task and requests the work, and writes acceptances, answers and holds by quoting the user's words. Is not woken automatically |
| Owner | `responsible` | Is responsible for the result of one task. Is launched by alpacawork. Chooses whether to do the work itself, assign members, or split the task into child tasks, and reports with `task report --state done` when finished |
| Member | `member` | Is assigned by an owner to the owner's own task. Works on the owner's instructions and returns the result to the owner in its final reply. Does not change states and does not ask questions |

Read the file for your role, and the others according to the situation.

| Reader | Situation | What to read |
|---|---|---|
| Owner | Always, when the system instructions name you the owner; again after every compaction | [Owner](references/owner.md) |
| Member | Always, when the system instructions name you a member; again after every compaction | [Member](references/member.md) |
| Coordinator | Always, when you have no Run mark; again after every compaction | [Coordinator](references/coordinator.md) |
| Coordinator and owner | Before creating a task or sending a request or an answer | [Tasks and requests: the common procedure](references/request.md) |
| Coordinator and owner | When woken; when asking or answering a question; when reporting the end or accepting; when handling a hold or a failure; when stopping a Run or stopping a task | The relevant section of [Delivery and completion](references/lifecycle.md) |
| Coordinator | When installing or updating alpacawork itself, or connecting from another device or conversation; when preparing a project for the first time | [Setup](references/setup.md) |
| Owner | When given the job of updating alpacawork itself | ["Update" in Setup](references/setup.md#update) |
| Owner and member | When you start a task, check an item, are named to review checklist items, get an NG or findings to fix, receive a send-back or the user's report of a fault in an earlier result, get an answer that changes the direction, or the work moves to a different kind | [Checklists](references/checklist.md) |
| Coordinator | When registering or changing a check to reuse | [Checklists](references/checklist.md) |
| Coordinator, owner and member | When a request or a question is about an automation or a destination it sends to (creating, changing, testing, turning on or off, registering, what a run did) | [Automations](references/automation.md) |
| Coordinator | When asked what settings can change, or when reading or changing settings, including the AI to use | [Configuration](references/config.md) |
| Owner | When checking which AIs, models or efforts can be selected, or finding the setting a proposal is about | [Configuration](references/config.md) |
| Coordinator | When a task does not move, the server does not start, or an update stopped | [Troubleshooting](references/troubleshoot.md) |

## Terms and relationships

- In this skill, "parent" means the owner of the parent task, and "child" means a child task. A member is not a child. For a top task (a task directly under a project), the coordinator or a person holds the parent's role (assigning an owner, handing over to another, releasing one, requesting work, and stopping Runs).
- When this skill says only "accept" or "acceptance", it means that the user accepts a result that is awaiting review.
- The requester is the user for a top task the user asked for, and the parent for a child. Even for a child, the requester is the user while a request the user made directly to that child is still open. The requester is where returns, urgent notes and failures go, and the server decides who it is. The recipient of a question is separate from the requester: it is fixed by the explicit choice made when the question is asked.
- A Run that alpacawork launched does not use the agent's own subagent feature (Claude Code's Agent tool, Codex's `spawn_agent` and the like) unless the project policy allows it: a subagent's work does not appear on the screen as an agent of its own, and its usage is counted as the caller's. The default launch options turn it off where the agent has an option for it (["Agents" in Configuration](references/config.md#agents-agents)). For help from another AI, an owner places a member or makes a child (["Choosing who does the work" in Owner](references/owner.md#choosing-who-does-the-work)), the coordinator asks through a task (["Delegating a one-off job" in Coordinator](references/coordinator.md#delegating-a-one-off-job)), and a member says what it needs in its final reply.
- Instructions to a member (`member`) always go through the owner, so that exactly one party receives the member's result and the member does not get conflicting instructions.

## Commands

- Operate alpacawork with commands. `alpacawork -h` shows how to use them. Before running a command, read "Access" (who may run it) and the argument rules in `alpacawork <group> <verb> -h`. In Access, check the role, the relationship to the target task, and the conditions on the options you use. Access states who may run the command; whether the user's approval is needed follows "Approval defaults" below. If a command is refused, read the reason and go back to what this skill prescribes. The table below maps what you do to the command (each command's `-h` has the description).

| What you do | Command |
|---|---|
| Create a task | `task new` |
| Read a task | `task get` |
| Change a title or field values | `task update` |
| See the tree or search for tasks | `task list` |
| Set or clear dependencies (tasks that must finish first) | `dependency set --task X --after Y,Z`, `dependency clear --task X` |
| Move a task | `task move` |
| Request work | `task request` |
| Answer a question | `task answer` |
| Judge a result or accept a review | `task decide` |
| Report a state, ask a question, stop a task, or put a task on hold | `task report` |
| Record (including urgent notes) | `task comment` |
| Read the returns and notices that arrived | `task returns` |
| Assign, hand over or release an agent | `agent assign`, `agent handover`, `agent release` |
| List unfinished Runs | `run list` |
| Read a Run's result or stop a Run | `run get`, `run stop` |
| Read or change personal settings (such as the language for the user) | `settings get`, `settings set` |
| Read the global policy or a project's policy (also an earlier revision), or change one | `policy list`, `policy get`, `policy set` |
| Read, change, delete, restore or preview model rules | `model rules list`, `model rules get`, `model rules set`, `model rules delete`, `model rules restore`, `model rules preview` |
| Read, add, change or delete the snippets the user calls in the input | `snippet list`, `snippet get`, `snippet set`, `snippet delete` |
| Read the fields a task writes (ID, maximum length, how to write) before writing values | `field get` |
| Read, create, change or delete field definitions; choose the fields a project uses | `field list`, `field set`, `field delete`, `field use` |
| Test an automation, or run an enabled one now, only when the user or your request asks for it | `automation try`, `automation run now` |
| Declare, version, inspect, update, drop or export task deliverables | `deliverable declare`, `deliverable add`, `deliverable get`, `deliverable update`, `deliverable drop`, `deliverable export` |

## Projects and fields

- A project is a task of kind project (with a P number), and projects can be nested. A task's parent is either a task in the same project or that project itself. An agent (a Run) reads and writes only inside the project it belongs to.
- For records shared across Runs of an installed alpacawork add-on, use the project's `addons/<add-on name>/` folder with `task file get/put --task <project ID>`. Read the record before resuming the work, and pass its SHA-256 as `--expected-digest` on replacement.
- In this skill, "field" is the CLI's field, "value" is its content, and "snapshot" is the whole set of a task's values at one point in time.

## When you start or resume

- Every launch of an owner or a member adds system instructions, which a compaction keeps: your role and task, the language for the user, and the policy chain (the global policy, then the policies of the projects from the root down to yours), as the records stand at that launch. A launch too large for them carries less of them; read a missing policy with `policy get` and the rest with `task get`.
- The launch prompt of a new conversation contains the top task's "User instructions" (background; your scope is the part the request gives you), the full text of the request that arrived, the snapshot of your own task, the snapshot of the parent if the parent is a task, and a list of read commands (one-line commands that read records, such as `alpacawork task get …`). An owner also gets open work (open requests and returns not yet handled), carried-over items (things that arrived earlier and are not yet handled), and estimate examples.
- The launch prompt of a continued conversation does not contain the parent's snapshot or the list of read commands, and it carries the policy chain (which then replaces the one in the system instructions) and "User instructions" only when they have changed. Large parts are shortened to read commands. Do not take a part that is missing from the prompt to mean "there is none" or "nothing changed"; read it with `task get`, or `policy get` for a policy.
- The snapshot is the task record as of the moment the server accepted the request, before the agent has applied what this request means. In a new conversation, check it against the original request and the goal currently in effect, then update your judgment to reflect the new instruction.
- Read the latest values and questions with `task get` when you start, when you resume, when you replace another agent, before you rewrite values, and after the conversation has been compacted. The alpacawork record, not your memory of the conversation, is the source of truth.

## Reading and writing

- Always fetch alpacawork records (values, log, Run results, reports) with alpacawork commands. Do not build paths and read directly under the workspace's `.alpacawork/` (the database or the Run folders), because you would get the location or the shape of the contents wrong.
- Times in the launch prompt and in what the commands print are already in the user's time zone, with its offset (`2026-11-11T09:06:00+09:00`; `Z` when the zone is UTC). Give the user those clock times as they are. Convert a time from another source (a log file, another tool) to the same offset before you write it.
- A read result is partial when it contains `errors`, or when it has omissions (`omitted`) or is cut off at a limit. Do not read missing information (for example an empty list of Runs) as "none" or "not running"; treat it as unverified.
- The Run list of `task get --runs <count>` is `runs` at the top level of the response, not `task.runs`. The count you give covers only the latest Runs of that task itself; for the unfinished Runs of a task and the tasks below it, read `run list --under <ID>` once.
- Other conversations can also read the latest version and write. With a write, pass the hash you read (and the revision when required). It is the mark that you "read the latest and decided on it". If the write is refused for a conflict (`conflict`), read again and decide again. Do not just attach a new hash without reading again.
- A write's reply carries the task as the write left it: take the next write's hash (and, after `agent assign` or `agent handover`, the placement revision) from it, as the first request after an assignment does. If no reply arrived, follow "When a save is uncertain" below. Read again after a conflict, once a Run may have started or ended on the task (either changes the hash), and before a request to a placement that already has Runs ([request.md](references/request.md)).
- `request_accepted` from `task request` means accepted, not started. Whether its Run (`outcome.request.runId`) started takes one read (`run list` or `task get --runs`; `queued` has not), and a `pending` result from `run get` tells neither.

## When a save is uncertain

- When you do not know the result of a save, check it with the ID and the check command in the failure's `error.detail.operation`. Even when you have to resend, use the same Run, the same ID and the same original input (text, hash, file bytes, credentials). Do not swap in the latest hash or text, and do not blindly retry with a new ID. A committed result from `operation get` does not by itself tell you whether the original input matched.
- For a creation or another write that you may need to check later, specify `--op-id` from the start. When you do not know the ID, look in the task, the tree, History, files and config for whether the intended result exists; if that is unclear, report that the save is uncertain.

## Recording work

- History is where the user follows the course of the work afterwards. Record only milestones: a result became usable (it was merged into main, or a sample is ready); a decision is needed or was made; the direction or the estimate changed substantially; a problem occurred; an action with outside effects was taken (a push, a production swap and the like). Do not record what is only a step along the way (running tests, reading something back, tidying up, asking for a review). At a milestone that makes an earlier record out of date, whoever caused it writes the new record.
- A record is a title and a short description that the user reads like a report ([Open the skills for your next action](#open-the-skills-for-your-next-action)).
- A member's result stays in the Run as its final reply (`run get`), and History shows it with the Request that asked for it, so do not copy it into a record. A member records only changes that cannot wait for the owner's reply (a merge into main, an action with outside effects, an incident that may lose data); the owner sums up the rest at milestones.
- Record a milestone that changes the state in the title and description of `task report --state`. Record a milestone that does not change the state (a push after a merge, a production swap and the like) with `task comment` (who may write, and on which tasks, is in Access in `task comment -h`). A record wakes no one. Only a record that the task's owner marks `--urgent` wakes the parent at once, and only when the requester is the parent (when the requester is the user, it is refused).
- For a user-facing deliverable, the Run that produced it adds a version (`deliverable add`) as soon as it is in a showable state, chained in the same shell call that produced it (options in `alpacawork deliverable -h`). Keep each screen's label the same across versions and drop parts that no longer apply (["Reports" in Owner](references/owner.md#reports)).

## Checking a result against the request

- Before treating a result as acceptable, asking a question or submitting, check the user's original words and what was agreed afterwards against the task's values, the Run results (`run get`), the report for each condition and "Running processes", and verify that the outcome the user wanted has come about in the original situation. Do not count having found part of the cause, or the build approach having worked, as meeting the requirement, and do not turn a shortfall into a question of whether to adopt some other result. Distinguish the result statuses (`present`, `pending`, `missing`, `too_large`, `unreadable`), and do not treat something that is not there as an empty result. Check that nothing temporary remains, and that anything permanent is what was intended as a result.
- Read the recorded results of each item with `task checklist get --task <ID>` and separate OK, NG and unchecked before describing what passed. Present deliverables and evidence separately. Do not report an unchecked item as met, and do not send OK for what you have not checked.

## Guardrails

- Do not operate alpacawork with the Run mark (environment variables such as `ALPACAWORK_RUN`) removed or rewritten. alpacawork decides who performed an operation from this mark. Remove it for a test only when pointing at a test workspace.
- Do not reopen, in the desktop app or the agent's CLI, a conversation that alpacawork manages.
- When the user asks you to open the screen, run `alpacawork open`. It opens the screen in this PC's browser for the user, or prints the URL and what to do where no browser can be opened; tell the user the URL, and the printed instruction when there is one.
- When the user asks you to stop, start or restart alpacawork on this PC, run `alpacawork stop`, `alpacawork start` or `alpacawork restart`. Inside a Run (the screen's coordinator included) they are refused; there, tell the user to type the command in a terminal or to ask Claude Code or Codex opened outside alpacawork.
- When you open the alpacawork screen yourself to check something, add `?agent=1` to the URL. Without it, the task you open is marked as read for the person, who then misses what is new.
- Do not put files, worktrees or temporary files in the workspace root. The root is where alpacawork keeps its records, and it is also the launch directory of a Run started without `--cwd` in a project that has no code location. A relative path resolves against the Run's launch directory, so use an absolute path in your work location for writes.
- Before you return, stop anything long-running that you started temporarily for the work (a server for checking or showing something, a watcher, a check running in the background, a temporary environment and the like), using the PID you recorded yourself. You do not wake by yourself after returning, so if you leave it, no one stops it. Finding it by name and stopping it catches other Runs as well.
- When you start something temporary, decide when it ends and start it in a form that stops by itself at that time, so that it does not remain even if you forget to stop it.
- Stop temporary things even when you want to keep them to show a person or to use later. Write the steps to start them again (command and location) in a file in the task folder and record it as a deliverable (`deliverable add`). For a sample to show the user, ask that task's owner with `task request` to start it with a set end time, and to stop it once the user has finished looking (the coordinator does not start one).
- Do not stop permanent things that keep running as the task's result (when the job is to start a production server or an always-on service). Distinguish them from temporary things and state, as a deliverable, what is running, where, and how to stop it: the owner writes this in the "Running processes" field (or, if the task has no such field, in the "Notes" field), and a member writes it in its final reply and returns it to the owner.
- If you are an owner or a member, do not end your reply while something that takes time (tests, a build and the like) is still running in the background. Ending the reply ends the Run, and you do not wake by yourself. Wait until it finishes, then return.

## Where lasting rules go

Put a rule meant to outlast one task, including one that keeps a fault from happening again, in the feature that applies it. The policy takes what no feature covers.

| What the rule settles | Where it goes |
|---|---|
| What a finished result must be like, when the result itself (code, screen, text) shows whether the rule was kept. Example: every language has all of the screen's text | A [check to reuse](references/checklist.md#register-a-check-to-reuse) |
| Which AI, model or effort does the work or must not, by default or for one kind of work | A [model rule](references/config.md#model-rules) |
| Which AIs and models can be chosen in any project, and how they are launched | The [agent settings](references/config.md#agents-agents) |
| What starts on a schedule or when something happens | An [automation](references/automation.md) |
| Anything else alpacawork has a setting for, such as the reply language or a time limit | That setting (["What lives where" in Configuration](references/config.md#what-lives-where)) |
| The rest: what the work is for, how to proceed, what is left to agents, what needs approval, which skill to use. Example: a pull request that raises the version is merged only with the user's approval | The [policy](#policy) |

- **Split a rule that settles more than one of these.** "Have another AI review every change, and use model X for it" is a policy line (have every change reviewed) and a model rule (X for reviews). "No backward compatibility until I ask" is a check (no code exists only for backward compatibility) and a policy line (keeping it starts with the user's instruction).
- **Scope.** Save the rule for the project it is about, and globally only when the user means every project. Some settings, such as the agent settings and the reply language, apply to every project at once. When the user means one project, leave those as they are: use a feature that can hold the rule for that project, such as a model rule that leaves out an AI, and that project's policy for what no feature can hold there.
- **One place.** Once the feature holds the rule, take the policy wording it replaces out of the policy of the same scope. When the rule is for one project, leave the global policy as it is.
- **Who saves it.** Adding or changing a rule takes the user's words; quote them in `--reason` when the command takes one. The one exception is correcting a check that missed a fault ([Checklists](references/checklist.md#after-a-send-back-or-a-fault-the-user-found)). Propose a rule you found yourself, including one you inferred from the user's answers, and a change your role may not make (Access in the command's `-h`): the coordinator to the user, an owner in its report, a member in its final reply.
- Do not keep such a rule in memory: memory is for facts about tools and the environment.

## Policy

- The global policy holds what the user decides for every project, and a project's policy what they decide for that project and the projects inside it. Where this skill or an add-on says "the project policy", it means the whole chain that reaches the project, the global policy included. [Where lasting rules go](#where-lasting-rules-go) says what belongs there and what goes to a feature instead. The request text defines the scope of its task.
- Owners and members get the policy chain in their system instructions; the coordinator reads it with `policy list --project <project> --texts` (["Authority" in Coordinator](references/coordinator.md#authority)). The only things the coordinator may quote on the user's behalf are the user's current message and this chain (["Relaying the user's words" in Coordinator](references/coordinator.md#relaying-the-users-words)). When policies conflict, the one nearest the work wins: the project's over its ancestor project's, and any project's over the global one.
- When instructions conflict, follow the user's own words first, then the project policy, then instruction files such as AGENTS.md, then the instructions of the AI that asked you for the work, then alpacawork's defaults. An instruction applies only to what it addresses.
- In a launch prompt, the user's own words are under "User instructions" (the whole job; the request says which part is yours), and the first line of "Request" says who wrote it. In the system instructions, the policy is under "Policy" (the global policy first, then each project from the root down, with its summary, the one sentence on what it is for, first under its name). The user's words quoted in an AI's instructions count as the user's words.
- For how project policy selects skills and what to do with an empty policy, see [Open the skills for your next action](#open-the-skills-for-your-next-action).

## Approval defaults

For the scope of approval, every role (including the coordinator for its own operations) follows what the user's own words, the project policy or an instruction file such as AGENTS.md specifies for the operation; an AI's instruction can narrow it but not widen it. Where none of them specifies it, get the user's approval for actions with outside effects, for weakening done conditions or checklist items that came from the user's words, and for deletion. The agent decides everything else within the scope of the request text. The only approval of completion is the user accepting a user-requested task that is awaiting review; a task an agent created is done when its owner reports `done`. The rules in "Guardrails" that follow from how alpacawork works, and the roles and permissions the CLI requires for an operation, cannot be changed.
