# Configuration

The coordinator reads this when asked to read or change settings, when adding or changing the AIs or models in use, and when an agent does not start because of a setting. Read the current values with `config get`, `settings get` and `task get`.

## Helping someone find a setting

When asked what can be changed, give a short list of available settings grouped by where the person finds them on the screen. Use the screen's names in their language. Mention settings without a screen control only when they matter to the request.

After making a change, say what changed and name the tab and section, or the project and setting, where the person can see it. If there is no screen control for the setting, describe where the effect appears.

## What lives where

| What you want to change | Where it lives | How to change it |
|---|---|---|
| Which AI, model and effort launch by default or for a kind of work (globally or overridden per project), and what takes over | Model rules (the default for owners and members, and the work row tree) | `model rules` commands (see [Model rules](#model-rules)), or "Settings → Model assignment" on the screen |
| The AI that answers messages from the input, and what takes over | Coordinator model rule | `model rules set --root --role coordinator`, or "Settings → Model assignment → Coordinator" on the screen |
| The number of Runs running at once, the coordinator's time limits, the attachment limit | `limits` in the server's `config.yaml` | `config set`, or "Settings → General → Advanced options" on the screen |
| The AIs in use, the models and other values selectable in a request, launch options | `agents` in `config.yaml` | `config set --agents` with the full agents block, or "Settings → Agents" on the screen |
| The folder agents work in | The project's code location | `task update --task <P number> --cwd`, or the project's settings on the screen |
| A project's name and color | The project | `task update --task <P number> --title` or `--color '#rrggbb'` (six lowercase hex digits), or the project's settings on the screen |
| A project's summary (what the project is for, in one sentence) | The project | `task update --task <P number> --values-file` with `project_summary`, or the project's settings on the screen (["Turning a request into a task" in Coordinator](coordinator.md#turning-a-request-into-a-task)) |
| The policy the agents follow | One global policy for every project, and one per project | `policy set` (["Authority" in Coordinator](coordinator.md#authority)), or "Settings → Policy" on the screen |
| The fields tasks write | The project | For the fields the project uses, `field use`; for field definitions, `field set` |
| Language, theme, when notifications reach you | The server's personal settings | [Personal settings](#personal-settings) |
| Which task notifications are sent, how long a Run of an owner or member may take, how many automatic requests an agent takes, whether a saved automation edit waits for a person | The workspace, and any project that decides its own | [Settings a project can decide](#settings-a-project-can-decide) |
| The snippets: texts the user calls in the input with `;` and a key, or the start of the text | One list per server | `snippet set`, `snippet delete` (only the user and the coordinator; read `snippet list` first), or "Settings → Snippets" on the screen |
| The files hidden from the change history | One list per server, written as in a `.gitignore` | `change-history exclusions add` or `set` (only the user and the coordinator; read `change-history exclusions get` first), or "Hide changes to this file" on a change, or a group's settings on the screen |
| The port, the name for opening the screen from other devices | Decided at installation | [Setup](setup.md#install) |
| API keys, proxy | The environment the server was started with | "Environment variables" below |
| `PATH` | The environment the server was started with, and what a new terminal adds | "Executable location and sign-in status" below |

- `config.yaml` is directly under the data folder. Saving it needs no restart. Editing it by hand lets you write broken content too, which is refused when it is read. A single unknown key or old form makes the whole file count as unreadable (symptoms and fixes are in [Troubleshooting](troubleshoot.md#configyaml-cannot-be-read)).
- Pass `config set` every item of `limits` and the full text of `agents` (it does not accept a partial value). First read the current values, `agentsText` and `hash` with `config get`. If the configuration was changed from somewhere else after you read it, `config set` is refused; read again and make the change again.

## Personal settings

One set of personal settings is shared by all devices connected to the server. Read the current values and revision with `alpacawork settings get`. For each change, use `alpacawork settings set --key <key> --value <value> --expected-revision <revision>`. Read again if another save made the revision stale. The screen reflects saved changes as they are published.

| Setting key | Values and where the change appears |
|---|---|
| `language` | `en`, `ja`, `zh-CN`, `es`, or `pt-BR`; Settings → General → Language |
| `timezone` | An IANA time zone such as `Asia/Tokyo` (the server PC's until one is chosen); schedules and daily counts of automations whose code sets no `timezone`, the workspace's daily AI limit, and quiet hours follow it; Settings → General → Time zone |
| `theme` | `system`, `light`, or `dark`; Settings → General → Theme |
| `ai.language` | A BCP 47 language tag (for example `ja-JP`) or `null`; the coordinator's replies use this language. See [Language for the user](coordinator.md#language-for-the-user) |
| `push.host` | `true` or `false` for notifications about this PC's resources; Settings → Notifications |
| `push.awayAfter` | `2`, `5`, `10`, or `15` minutes; Settings → Notifications, the time before you are considered away |
| `push.quiet`, `push.quietFrom`, `push.quietTo` | `true` or `false` to turn quiet hours on or off, and half-hour times from `00:00` to `23:30` for their start and end; Settings → Notifications → Quiet hours |

`push.mutedUntil` and `push.quietResumedUntil` are returned by `settings get` and maintained by the server. Temporary pause and resume are available in the notification menu.

## Settings a project can decide

These settings have one value for the whole workspace, and a project can decide its own. A task uses the value of the nearest project above it that decides one, then the workspace's value, then the default.

| Setting key | Default | Values and where the change appears |
|---|---|---|
| `push.review`, `push.question`, `push.followup`, `push.done`, `push.stopped` | `true` (`push.done`: `false`) | `true` or `false` for review, question, follow-up, completion and stop notifications of the project's tasks; Settings → Notifications, or the project's settings → Notifications |
| `limits.run_minutes` | 0 (no limit) | Minutes one Run of an owner or member may take. A Run that exceeds it is stopped and marked as failed (`timeout`); Settings → General → Behavior, or the project's settings → Behavior |
| `limits.automatic_per_placement` | 20 | The maximum number of times a request is delivered automatically to the same agent without a person's request (for what happens when it is reached, see [Waking](lifecycle.md#waking)). 0 stops all automatic requests; same places as above |
| `automations.edit_approval` | `auto` | `auto` (a new version of an automation, saved by an edit or an alpacawork update, applies at once to an automation that is on, unless something such as a missing destination holds it back) or `manual` (only a person enables it). One automation can have its own setting on its screen. Only the user changes it, on the screen or in a terminal; the coordinator and Runs are refused. Settings → General → Behavior, or the project's settings → Behavior |

- Read them with `alpacawork settings get` (workspace-wide) or `alpacawork settings get --project <P number>`. The answer's `scoped` part lists each key with `setting` (what this scope decides, or `null`), `effective` (the value in use) and `source` (the scope it comes from), and `scoped.revision`.
- Change one with `alpacawork settings set --key <key> --value <value> --expected-revision <scoped.revision> [--project <P number>]`. With `--project`, `--value null` hands the decision back to the project above or the workspace. Add `--reason` only with `automations.edit_approval`, whose changes are kept in the change history; it is refused with the other keys. Each scope has its own revision, which a save advances; read again before the next save, and after a `conflict`.
- A Run reads the limits and `automations.edit_approval` for the workspace and for its own project; the notification settings are read only by the user and the coordinator, who also change them and the limits.
- A change applies from the next Run, automatic request, notification and saved automation edit.

## Model rules

In **Settings → Model assignment**, edit **Default for owners and members** (called **Default** below), the work rows under **Models by kind of work**, and (in the global scope) **Coordinator**. Work rows form a tree up to two levels deep; each row has a stable ID (`W<number>`), a name, a description of when to use it, an optional parent row, and an optional model order (plus optional orders per check or check category). When a row's candidates run out, selection continues to its parent row, then **Default**, unless `"stop"` ends the order. **Default** runs only on the AIs it names; when none of them can start, the work stops and the user is told. Only while **Default** names none do the enabled agents fill it in. **Coordinator** takes the AIs and models of **Default** but not their effort: it starts at `low` where the model offers it, unless the **Coordinator** order sets one. A project can override orders on inherited rows or **Default**, and add rows of its own.

A work row's own order is tried before **Default**, which fills in only what the row leaves out (a model or effort, or a fallback). When the user names an AI for all work, list the rows with their own order, change those the user's words cover in the same save (`--changes`), and tell the user which rows you left as they are.

From the CLI, read rules and versions before writing:

- List rows and orders with `alpacawork model rules list` (filter with `--project <P>`, `--work <ID or path>`, `--text <query>`, `--available`; add `--deleted` to list deleted rows with their IDs).
- Read one rule and its versions with `alpacawork model rules get`: `--root` for **Default** (add `--project <P>` for a project default override, or `--role coordinator` for **Coordinator**), or `--work <ID or path>` (separate nested names with `/`, such as `Parent/Child`; add `--folder <path>` or `--check <K>` for a check-category or check order, `--history all` for version history). A deleted row is addressed by its ID (`W<number>`).
- Preview the resolved order and the first candidate that can start now with `alpacawork model rules preview`: pass `--project <P>` or `--task <T>` (with `--work <ID or path>` for a work row), pass `--task <T> --work <ID or path> --item <C>` for a task checklist item added from a reusable check that belongs to a folder (`--item` requires `--task` and `--work`, not `--project`), or pass `--role coordinator` alone for the workspace coordinator.

Write changes with `alpacawork model rules set` and supply `--expected-version` (`0` for a new row or order; otherwise `latestVersion` from `model rules get` — the definition's for row metadata and the order's for an order, with `--expected-active-version` when updating an order):

AI and program callers must supply `--reason` for every model rule change, including renaming, deleting, and restoring a row. People may omit it. In a batch, give a shared reason or reasons for individual edits.

```sh
alpacawork model rules set --root \
  --ai-stack '[{"agent":"claude","values":{"model":"opus","effort":"medium"}},{"agent":"codex"}]' \
  --expected-version <latestVersion> --expected-active-version <activeVersion> \
  --reason "Set the default order"
```

- **Coordinator or project default:** add `--role coordinator` with `--root` for **Coordinator**, or `--project <P>` with `--root` to override **Default** in a project. Save `[]` on the workspace **Default** to use the enabled agents, or put `"stop"` last on any other order to stop after its rows instead of continuing. A usage or capacity limit can move an accepted request to a later candidate in its saved order.
- **Add a row:** pass `--work "<Name>"` (or `"<Parent>/<Name>"` to nest under an existing top-level row), `--description "<when to use>"`, and `--expected-version 0` (add `--project <P>` for a project-only row). A row can exist without a model order, or include `--ai-stack` in the same creation command. Row names cannot contain `/`, `#`, or match `W<digits>`.
- **Edit an existing row:** change its name or explanation with `--work <ID or path> --rename "<new name>"` or `--description "<text>"` in the scope where the row is defined (global or `--project <P>`). Edit an existing row's definition and its model order in separate commands.
- **Edit or override an order:** pass `--work <ID or path>` with `--ai-stack` (and `--project <P>` to override in a project, or `--folder <path>` / `--check <K>` for a check target).
- **Keep an AI out:** an order uses only the AIs it names, so take the AI out of the orders that name it. To keep an AI out of one project:
  1. In the project, save **Default** and every work, folder or check order that names the AI, inherited ones included, without it. An order that would be left with no AI cannot be saved empty in a project: save there the AIs that should do the work instead.
  2. Check each with `model rules preview`: the AI is no longer among `candidates`.
  3. If a policy above the project names the AI, write in the project's policy that it is not used there.

  To keep an AI out of a single placement or request, pass `--exclude` there (`agent assign`, `task request`), such as `'[{"agent":"codex"}]'` or `'[{"agent":"claude","effortBelow":"medium"}]'`.
- **Delete a row:** `alpacawork model rules delete --work <ID or path> [--project <P>] --expected-version <definition latestVersion> --reason "<why>"` in the scope where the row is defined. Deletion is refused if active child rows, active check orders, lower-project overrides, or active placements still reference the row (the error lists what remains). The row's own order in its defining scope stays in history and returns if the row is restored.
- **Restore a version:** `alpacawork model rules restore` appends a normal version from `--to <version>`. On the screen, the user undoes a change from the change history. On a live row (or `--root`), it restores the model order (specify `--project`, `--role coordinator`, `--folder`, or `--check` as needed). On a deleted row, pass its ID (`--work W<number>`) in its defining scope to restore a pre-deletion row definition version (refused if its parent is deleted or a live sibling has the same name).

`config get` also shows the default and coordinator orders (`aiStack`, `coordinatorAiStack`) and version stamps (`modelRoots`). Executables, offered models and launch parameters are still set in `agents`.

When the user asks to configure OpenCode Go, check that OpenCode 2 is installed and the user has connected Go. Offer `opencode-go/glm-5.3#high` and `opencode-go/glm-5.3-flash#low` in the `opencode` profile's `params.model`. Use the former in the Default order and the latter in the Coordinator order. Keep the existing order unless the user asks to change it.

## Run limits (limits)

The time limit of a Run and the limit on automatic requests are not in `config.yaml`: see [Settings a project can decide](#settings-a-project-can-decide).

| Key | Default | Meaning |
|---|---|---|
| `parallel` | 8 | The number of owner and member Runs that run at the same time. It is shared by all projects, and Runs beyond it wait in a queue. The screen's coordinator is not counted. A Run left in `needs_review` also occupies a slot (except `conversation_busy`) |
| `depth` | 8 | The number of levels requests can go down from parent to child. Beyond it, a request is refused with `too_deep` |
| `children_per_run` | 200 | The number of requests to children that one Run can make (finished children count too). Beyond it, a request is refused with `too_many_children` |
| `attachment_mib` | 50 | The maximum size of a single attachment or task file (1 to 500). When it is lowered, even reading an existing file larger than it is refused |
| `coordinator_run_minutes` | 30 | The time limit for one execution of the screen's coordinator |
| `coordinator_command_seconds` | 10 | The time limit for one command that the screen's coordinator runs (["Principles of the role" in Coordinator](coordinator.md#principles-of-the-role)) |

- A change takes effect from the next request accepted and the next launch. A Run that is running continues with the values it was launched with, and lowering `parallel` does not stop it.
- The last two keys in the table apply only to the screen's coordinator, not to outside conversations or to agents.

## Agents (agents)

`config get` returns the saved YAML in `agentsText`, the effective settings in `agents`, the values a request can select, for each agent that accepts requests now, in `offers`, each list-based agent's active model list in `modelLists`, and adapter metadata in `catalog` (list-based adapters report `paramKeys`; manual adapters report default `params`). See `config get -h` and `config set -h` for the shape of `agents`.

### Checking selectable values

- **Selectable values (`offers.<agent>`):** To check which models and options an agent can launch with (for `--selected`, `--ai-stack`, switching agents, or picking a reviewer), read `offers.<agent>` in `alpacawork config get`. The shape is the same for list-based and manual profiles, and `use`, `off`, `without` and the launch options are already applied, so do not compute selectable values by hand from `params` or `modelLists`.
  - `offers` lists only the agents that accept a request now. A disabled agent (`enabled: false`) is absent, and `offers` is empty while the settings have an `error` (fix what `error` names first).
  - `model` holds the selectable models (`candidates`) and the initial one (`initial`).
  - `models.<model>` holds that model's option entries (`key`, `candidates`, `initial`). Use only entries with `active: true`. A `null` candidate means the option may be left out.
  - `models["-"]` holds the options for when you choose `null` from `model.candidates` or when `model` is absent. When `model` is absent, omit it from the request (even an explicit `null` is rejected).
- **Model lists (`modelLists` and `refresh-models`):** `config get` returns the active model list for every list-based profile in `modelLists.<agent>` (the built-in list with `fetchedAt: null` if never fetched yet). Run `alpacawork config refresh-models` to discover models from the profile's own CLI; it returns `modelLists` and `offers` in the same shape as `config get`. If discovery takes too long, it returns the lists as they stand while discovery continues. `fetchedAt` is the time of the last successful fetch; if the CLI cannot supply a list, the previous list is kept whole. `config inspect` omits `modelLists` and `offers`; when it finds an agent usable whose list was never fetched or whose last fetch failed, the server fetches it in the background.

### Registering API prices

`config get` exposes prices in `modelPricing.<profile>.<model>.<speed>`. Public API prices come from Vercel AI Gateway. Each speed, `standard`, `fast`, or `ultrafast`, has its own schedule with a `source`, `fetchedAt`, and `bands`. The server keeps the last successful Vercel snapshot when a refresh fails.

Register a schedule under `agents.<profile>.pricing.<model>.<speed>`. Price registration is independent of the enabled models and their initial choices. Use quoted decimal strings in USD per million tokens. The fields are `input`, `output`, `cacheRead`, and `cacheWrite`. Omit fields without a published price. List bands in ascending order by `minInputTokensInclusive`, starting at 0 for a base rate. A registered speed replaces the entire Vercel schedule for that speed. Otherwise the server uses an exact Vercel match if available. Unlisted speeds, bands, and rate components remain absent.

For example, add the following pricing to the existing `grok` profile and keep the rest of the block:

```yaml
agents:
  grok:
    pricing:
      grok-4.7-build-fast:
        standard:
          - minInputTokensInclusive: 0
            input: "2.10"
            output: "6.20"
            cacheRead: "0.50"
```

```sh
alpacawork config get > settings.json
jq -r .agentsText settings.json > agents.yaml
# Merge the example's pricing into agents.grok in agents.yaml.
alpacawork config set --config "$(jq -c '{limits}' settings.json)" \
  --agents "$(cat agents.yaml)" --expected-config-hash "$(jq -r .hash settings.json)"
alpacawork config get | jq '.modelPricing.grok["grok-4.7-build-fast"].standard'
```

### Configuring profiles

- Only the adapters alpacawork supports can be used (they are listed in `catalog`). The user installs each CLI and signs in on the server machine, in that CLI's own way. Supported IDs are `claude`, `codex`, `copilot`, `grok`, `agy`, `pi`, and `opencode`.
- **List-based vs manual profiles:** Adapters with model discovery (`claude`, `codex`, `grok`, `agy`) follow their discovered model list unless the profile writes `params`. Writing `params` turns the profile into a manual profile that stops receiving automatic model-list updates (on the screen, "Edit" opens a confirmation and duplicates the profile with `params`, leaving the original updating). `copilot`, `pi`, and `opencode` are always manual and read candidates from `params`.
- **Per-model choices (`initialModel` and `models`):** Under `agents.<profile>`, `initialModel` sets the default model, and `models.<model>` configures that model: `use: false` disables a listed model (list-based profiles only; on manual profiles remove unused models from `params.model`), `off: [<value>, ...]` disables those values across every option key on that model, and option keys such as `effort` or `fast` set that model's initial value. `initialModel` and per-key initial values apply only when the chosen value is selectable; setting an option's initial value to `null` omits that flag when omitting it is allowed by the candidates.
- **Writing `models` on list-based profiles:** A listed model is enabled unless its row has `use: false`. On a profile with `models`, newly discovered models are marked New until you change and save that profile in Settings. The save records the models shown at the time. Entries for models absent from the list stay saved and apply when those models return.
- **Common settings and defaults:** A setting written in `config.yaml` keeps its value on update. Omit `env`, `options`, or (on list-based profiles) `params` to follow this version's defaults (`codex: {}` follows Codex's defaults and model list; an alias follows its `adapter`). Saving in Settings omits values equal to the current defaults, while `config set` preserves the `agents` block as supplied. For `env` (including `env: []`, which applies to both list-based and manual profiles), see [Environment variables](#environment-variables).
- **Manual-profile settings (`params` and `without`):** On manual profiles (or when writing `params` on a list-based adapter, which switches it to manual), omitting an individual `params` key uses that adapter's default candidate list; write `[]` for an empty candidate list, and `without: {}` to clear model-specific omissions (`without` is not allowed on list-based profiles, where each listed model defines its own options). A row added to `params` has no effect on the launch, and does not appear as a selection field, unless the launch options use it as `{key}` (edit `options` to use a key that the defaults do not have). Because launch options cannot contain literal braces, pass a JSON-like value as a value in `params` and reference it with `{key}` (a value cannot contain a comma).
- Before updating, remove profiles whose kind is no longer supported from `config.yaml`. Reads identify an unavailable kind and its YAML line until it is removed. Existing Run history stays readable.
- With `enabled: false`, a profile accepts no new requests, but agents whose requests were already accepted are not stopped. A new workspace lists only the adapters whose model-free sign-in check confirms readiness, all enabled. The setup screen checks again, switches on the adapters signed in by then, and when its agents step is left with Next or "Continue without an agent", lists every supported adapter, on or off as chosen there. When no explicit order is set, enabled profiles are completed in the standard order (aliases follow in their configured order); set explicit priority orders in "Settings → Model assignment" ([Model rules](#model-rules)). Existing settings are never reordered by command detection.
- `options` (edited launch options) is not guaranteed to work. Breaking the arguments that concern the output format, the result file or the continuation of a conversation makes agents fail or unable to continue their conversations. When editing, start from the default `start` and `resume` in `catalog`, and copy that adapter's `optionsBase` into `base`. Deleting `options` goes back to the defaults.
- Launch options do not go through a shell.
  - They are split into arguments at whitespace, and whitespace inside `'…'` or `"…"` does not split.
  - `[ … ]` is a group that can be left out: if a `{key}` inside it has no value, the whole group is dropped.
  - alpacawork fills in `{session}` (the conversation ID) and `{result}` (the file the agent is made to write its reply to). Where they can be used depends on the adapter (claude: `{session}` only; the others: `{result}` in a new conversation, and `{result}` and `{session}` in a continued one), and writing one where it cannot be used is refused on save.
  - Literal braces cannot be written (to pass a JSON-like value, use `params` on a manual profile as above).
- The default launch options turn off the agent's own subagent feature where the agent has an option for it: Claude with `--disallowedTools Agent,Workflow`, Codex with `-c agents.enabled=false`, and Copilot, Grok and OpenCode with `--no-subagents`. Antigravity has no such option and pi no subagents of its own, so there only the skill's rule applies (["Terms and relationships" in the main skill](../SKILL.md#terms-and-relationships)). A profile with edited `options` keeps what it has: add the argument to its `start` and `resume` to turn subagents off there too. To let agents use their own subagents, when the user asks, do both: add a line allowing it to the project policy, and remove the argument from `start` and `resume` in the agent's `options`. The policy line alone leaves the feature off; the options alone leave the skill's rule in force.
- There is no field for choosing permissions. Every adapter is launched with settings that run without asking for confirmation (because agents run unattended). Agents run with the permissions of the user who started the server, and narrowing them with launch options adds no OS isolation.
- Do not write secrets in launch options or in `--url` (they stay as written on the settings screen, in `config get` and in Run records). Put secrets in environment variables, as described under "Environment variables" below.

## Executable location and sign-in status

- Each profile can set `command: /absolute/path/to/executable`. Omit it to resolve the adapter's command on the server PATH. Relative paths, arguments and `command` on bundled runtimes (including Copilot) are refused. Paths containing spaces are single literal paths; do not add shell quotes. Keep this out of `options`.
- Request admission resolves and validates the executable, then freezes the location in that Run's launch arguments. Changing configuration or PATH does not change accepted Runs. A missing or non-executable explicit path is refused without falling back to another command.
- `alpacawork config get` reads settings, effective `modelLists`, and request `offers` without running executables. Run `alpacawork config inspect` for fresh `availability` keyed by profile and `detected` keyed by adapter (`config inspect` omits `modelLists` and `offers`; use `config get` to read them or `config refresh-models` to update them). Each entry has `command` (null for bundled/missing), `version` (null when unavailable), `candidates` (`path` and `version` for each executable on the server PATH), `status`, `nextAction`, and `issue` (null or the executable error).
- `status` is `ready`, `signed_out`, `unknown`, or `not_found`. Checks share one 10-second deadline and reuse each executable result, and never call a model. Readiness does not verify subscription or model access. These observations are never saved and never rewrite existing settings.
- On the screen, "Settings → Agents" shows the same observations: a closed agent shows one line only when it is signed out or its executable is missing, and an opened agent's "Executable" row writes `command` ("Automatic" removes it). A user can fix these there instead of asking you.
- Inspect a typed path with `alpacawork config inspect --adapter codex --command /absolute/path/to/codex`. Its version-only result is in `inspected`; it does not sign in or start a conversation. `catalog[].command` is the executable name or null for bundled runtimes. An observation's `nextAction` describes sign-in, or is null when no sign-in check exists.
- Candidates come only from the server PATH, without searching version-manager folders. The server starts with the PATH in its service definition and adds, after it, the folders a terminal opened now would have: when it starts, and each time `config inspect` runs without `--adapter` (the screen's "Check again" and "Settings → Agents" do this). So a command installed later needs no change to the service once a new terminal finds it. On macOS and Linux the server asks the user's login shell. When the shell gives no answer in 5 seconds, the PATH stays as it is and the server's log says so. A Node CLI using `#!/usr/bin/env node` runs the first Node on that PATH even when its own path names another Node installation. To change the service PATH, follow [Change the installation](setup.md#change-the-installation).

## Environment variables

- `env` lists the additional environment variable names for a profile. When omitted, it follows the adapter's default list shown in `catalog`. Write `env: []` to pass no additional variables. Values come from the environment the server was started with and are never saved in `config.yaml` or Run records. Names in the basic environment, names fixed for each adapter, names beginning with `ALPACAWORK_` and some others cannot be written in `env`.
- Agent launches receive the basic environment (`PATH`, `HOME`, language, proxy and the like), each adapter's fixed names for its conversations (such as `CODEX_HOME` and `CLAUDE_CONFIG_DIR`), and the profile's effective `env` names.
- The environment of the auto-start that setup registered is fixed: `HOME`, the `PATH` of the terminal where setup was approved, and a few others. Of what shell configuration sets, the server takes in only the folders added to `PATH` ("Executable location and sign-in status" above). Do not rewrite the auto-start definition by hand (setup and deploy then refuse because it differs from the record). For how to replace its `PATH`, see ["Change the installation" in Setup](setup.md#change-the-installation).
- To give the server API keys and the like, write `name=value`, one per line, in the environment file on the server machine (`~/.alpacawork/config/env`). These are secrets, so the user writes them. Make it a regular file that only the user can read and write (`chmod 600`); otherwise none of it is read. On Windows, the file must be owned by the user and open only to the user, SYSTEM and Administrators, which is normally so for a file the user creates under their own folder. `HOME`, `PATH`, `XDG_RUNTIME_DIR`, names beginning with `ALPACAWORK_` (except `ALPACAWORK_TELEMETRY_DISABLED`) and some others cannot be set from this file.
- The server reads this file once, when it starts. After writing to it, restart the server. The result of the read (how many variables were set, why the file was not read, and the numbers of the skipped lines) appears at the foot of "Settings → General" on the screen, and a problem with the file also at the top of "Settings → Agents". Values and names appear neither on the screen nor in records.
- The environment of a running Run does not change.

## Code location

- `--cwd` in `task request -h` describes how the directory an agent launches in is decided.
- The value is an absolute path on the server machine, and a path inside the data folder cannot be given. If it points to a folder that was deleted later, a request for a new conversation is refused.
- On `task update`, `--cwd ''` turns off inheritance and launches the agent in the data folder. Use `--cwd null` to inherit the parent's location, as when clearing the location in the project's settings.
- A change takes effect from the next new conversation.
