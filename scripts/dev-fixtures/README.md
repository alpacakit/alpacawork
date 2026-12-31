# Shared synthetic development workspaces

These helpers create workspaces from fictional text, fixed timestamps, and ended, inert Runs without reading production data. They are separate from product code and existing test entry points. They require Node 24.16 or later, this checkout's dependencies, and built packages. Before first use, build the required packages and backend from the repository root in this checkout. Do not build while generating or serving fixtures in the same checkout.

Do not invoke `pnpm` in an isolated HOME. Even `pnpm install --offline` first fetches pnpm from the public registry if Corepack's cache lacks it. Build with the existing cache in the original HOME and pass `COREPACK_ENABLE_NETWORK=0` to child processes. On 2026-11-04, running `COREPACK_ENABLE_NETWORK=0 corepack install -g --cache-only pnpm@11.6.0` with an isolated HOME and empty `COREPACK_HOME` confirmed that the registry tarball fetch is refused when networking is disabled (pnpm itself never started).

## Create, use, and remove

Run from the repository root. Each command prints JSON.

```sh
# Create cached originals. Matching source, counts, and seed validate and reuse an existing original.
node scripts/dev-fixtures/fixture.ts create --profile small
node scripts/dev-fixtures/fixture.ts create --profile perf

# Customize counts: tasks includes project rows; logs is the total number of task_log rows.
node scripts/dev-fixtures/fixture.ts create --profile perf --tasks 1000 --logs 50000 --runs 20000 --seed trial-1

# Use the root printed above as source. The destination must not exist; its parent must exist.
node scripts/dev-fixtures/fixture.ts copy --source /absolute/cache/key --dest /tmp/my-fixture-run

# Serve a copy with the development backend. Use another terminal; stop with Ctrl-C.
node apps/backend/dist/backend.js --workspace /tmp/my-fixture-run workspace serve --port 0

# Home list with active Runs. This process holds the active Runs and ends after --hold-seconds.
# Serve the same root from another terminal.
node scripts/dev-fixtures/list-scene.ts --dest /tmp/my-list-scene --hold-seconds 1800

# A parent working row with activity below: child only; parent, children, and grandchild;
# no active Runs; parent only. Use it like list-scene.
node scripts/dev-fixtures/child-working-scene.ts --dest /tmp/my-child-scene --hold-seconds 1800

# One turn of a parent's work in the working card: a child reports as asked after asking its member, one goes on after
# your answer and takes in the parent's next request while it runs, one works on since your answer, one fails and reports
# when asked again. Open T300 and its card's flow row. Use it like list-scene.
node scripts/dev-fixtures/flow-scene.ts --dest /tmp/my-flow-scene --hold-seconds 1800

# Agent model settings with available, unused, newly discovered and missing models, plus custom profiles.
# This script serves its own copy on a free loopback port. Open its printed URL and choose Settings → Agents.
# Press Ctrl-C before removing the destination with fixture.ts remove.
node scripts/dev-fixtures/agent-model-scene.ts /absolute/cache/key /tmp/my-agent-model-scene

# Reports with diffs: this repository's previous commit vs HEAD (override with --base/--head);
# two document-only branches; no changed files; absolute code paths; and added/removed code and documents.
# The code-path sample registers git and worktree directories in config.yaml beside the fixture at <dest>-code,
# since application data is not read as code. Remove <dest>-code when removing the fixture.
# Diffs use the CLI's own processing. Serve the root after generation, as above.
node scripts/dev-fixtures/diff-scene.ts --dest /tmp/my-diff-scene

# Automations of every way a run starts: by the clock (daily, weekly, every ten minutes for two months), calls from
# outside with some still waiting, what happens to tasks, and by hand; one that failed and recovered, one off and a
# draft. For the automations' list, results and calendar. Serve the root after generation, as above. Saved versions
# are read-only: chmod -R u+w the root before removing it.
node scripts/dev-fixtures/automation-scene.ts --dest /tmp/my-automation-scene

# The analysis at scale: user-requested Tasks finished over a long record, many ended Runs with usage, and Run
# outputs for the tally (a few of several MB). Defaults: 30000 Tasks, about 300000 Runs, 450 days up to now,
# outputs for 3% of the Runs and 12 of 4 MB. It writes the root directly (no cached original); remove it with rm -r
# after stopping its server. Serve it with a larger heap (--max-old-space-size) at the default sizes.
node scripts/dev-fixtures/analysis-scene.ts --dest /tmp/my-analysis-scene [--tasks N --runs N --days N --outputs FRACTION --large N --large-mb MB]

# Stop the server before removing its copy.
node scripts/dev-fixtures/fixture.ts remove --root /tmp/my-fixture-run

# Remove an unneeded cached original by its exact root.
node scripts/dev-fixtures/fixture.ts remove --root /absolute/cache/key
```

Originals default to `~/.cache/alpacawork-fixtures/<key>/`; override with `create --cache /absolute/path`. The key depends on generator and schema/contract sources, counts, and seed. Generation uses a private temporary directory and publishes the completed original, so concurrent creation yields one original per key. Old keys are not overwritten. Explicitly remove only versions no longer needed.

Originals record per-file SHA-256 hashes and counts in `.dev-fixture.json` and are stored read-only. Do not pass an original directly to the backend. Only offline reads without side effects can share one. Ordinary serving writes the database, read markers, connection details, and other state, so use a copy. Copies are independent ordinary files; they do not rely on hardlinks, symlinks, or CoW. Run working directories and workspace identifiers are adjusted to the destination. Stop serving before removal. When investigating a failure, preserve the copy and required logs first.

`copy` refuses even existing empty directories. `remove` accepts only an exact root marked by this script; a writer lease blocks removal of an active copy. There is no command to delete the whole shared cache or another developer's roots in bulk. Originals with modified files are not reused.

## Analysis overview and task timeline

```sh
node scripts/dev-fixtures/analysis-trace-scene.ts --dest /tmp/my-analysis-trace-scene
node apps/backend/dist/backend.js --workspace /tmp/my-analysis-trace-scene workspace serve --port 0
```

Open Analysis and choose 28 days or 7 days. The scene includes 30 accepted tasks over 28 days, change marks,
labelled fixes, and review and answer waits of different ages, including a held review. Daily counts of answers, acceptances, send-backs, stops and holds vary.
The generator prints `showcaseTask` for the task to open
in the timeline, and `overnightAt` and `runAt` for inspecting a 9-hour review wait and concurrent Runs.
All saved Runs have ended and use inert launches. Stop the server before running
`node scripts/dev-fixtures/fixture.ts remove --root /tmp/my-analysis-trace-scene`.

## Counts and uses

| Profile | Task rows (including projects) | History | Runs | Use |
|---|---:|---:|---:|---|
| small | 14 | 19 | 7 | Small inputs for development screens and APIs |
| perf | 290 | 14798 | 5792 | Performance comparisons with new synthetic inputs |

The small profile is fictional data specific to these helpers, separate from existing E2E samples. It covers tree depth, states, holds, archives, long bodies and prompts/results, dense history, simultaneous timestamps, and requests/returns. All Runs have ended; saved launches target `/usr/bin/false`. Agent settings use the current format generated from the product's `resolveAgentSetting`, with `enabled: false` to prevent launches. It does not start real providers, measure active agent performance, or exactly reproduce historical production measurements. Each Run has one request, so perf has 5792 requests. Questions/answers, images, videos, active Runs, database fragmentation, and large journals are outside these profiles; use the corresponding specialized fixtures. Matching counts alone does not establish production-equivalent load.

New samples use the current settings and Run contracts. Do not reuse old cache entries as samples of a new schema; copy from an original with a new key. Rehearse migrations from older releases in a fixed checkout of that release, rather than restoring its old DSL in this generator.

The seed affects IDs. Identical source, counts, and seed produce identical logical data. Workspace identifiers differ per generation/copy, so database files need not be byte-identical.

## Rehearse a migration with production data

Use this procedure only with approved production data to rehearse a migration in an isolated copy without modifying production or letting rehearsal automations, notifications, or agents reach outside systems.

1. **Check out the target version to rehearse and build it.**
   Check out the new revision you want to rehearse (the one containing `scripts/dev-fixtures/rehearsal-control-copy.ts`) and build the packages and backend from the repository root with `pnpm build` (which builds `dist` and `apps/backend/test-dist`).
   To check what production currently runs, run `alpacawork version` (not listed in `alpacawork -h`; unlike `alpacawork --version`, which prints only the version number, `alpacawork version` prints JSON with `version`, `source` as the 40-character Git commit SHA, `format`, and `schema`) or read `current/SOURCE` inside the `releases` directory recorded in `${XDG_CONFIG_HOME:-~/.config}/alpacawork/installation.json`.
   `rehearsal-control-copy.ts` accepts a production database at the same schema or an earlier migration prefix of this checkout, and refuses a database containing migrations unknown to this checkout (for example, when production is newer).

2. **Wait for Runs to finish, then stop production.**
   A copy taken while Runs are unfinished cannot be migrated (step 6 refuses it). Run `alpacawork run list` and wait until its `runs` list is empty, then run `alpacawork stop` and confirm it is stopped with `alpacawork status`.
   `rehearsal-control-copy.ts` only reads the source control database (`mode=ro`) and never modifies production files.

3. **Create a private rehearsal directory and copy only needed non-database files.**
   Find the production data directory (`/absolute/stopped-source` below) from `workspace` in `${XDG_CONFIG_HOME:-~/.config}/alpacawork/installation.json` (the default installation path is `~/alpacawork`). Create a separate directory outside it (`mkdir -m 0700 /absolute/private-rehearsal`) and copy only the non-database files your rehearsal needs:
   - Copy as needed: `tasks/` (task files and attachments), `.alpacawork/runs/` (past Run outputs), `.alpacawork/coordinator/` (coordinator attachments), and optionally `.alpacawork/personal-settings.json`, `.alpacawork/snippets.json`, `.alpacawork/notice-state.json`, and `.alpacawork/coordinator-read.json`.
   - Do **not** copy:
     - `config.yaml` (write a separate rehearsal config in step 6)
     - `.alpacawork/alpacawork.sqlite`, `.alpacawork/alpacawork.sqlite-wal`, `.alpacawork/alpacawork.sqlite-shm`, `.alpacawork/alpacawork.sqlite-journal` (step 4 refuses if any exist)
     - `.alpacawork/host.sqlite` and its `-wal`, `-shm`, `-journal` sidecars
     - Lock files: `.alpacawork/writer.lock`, `.alpacawork/lock`, `.alpacawork/alpacawork.sqlite.lock`
     - Connection, push, credential, execution, and release files: `.alpacawork/connection.json`, `.alpacawork/push.json`, `.alpacawork/run-credential.key`, `.alpacawork/execution-identity.json`, `.alpacawork/local-stops/`, `.alpacawork/release-location.json`, `.alpacawork/restore-identity.json`
     - Release/recovery backups under the installation's `releases` directory (`backups/`, `recovery-evidence/`)

4. **Export a sanitized control database.**
   From the target checkout built in step 1, run:

   ```sh
   node scripts/dev-fixtures/rehearsal-control-copy.ts /absolute/stopped-source /absolute/private-rehearsal
   ```

   This reads `/absolute/stopped-source/.alpacawork/alpacawork.sqlite` read-only and writes an independent `/absolute/private-rehearsal/.alpacawork/alpacawork.sqlite` (`0600`) with a new workspace identity. When the source already has automation tables, it also disables all automations, settles running automation runs (`skipped` or `stopped`), clears pending signals, marks running automation operations failed, and empties `automation_secrets` and `automation_destination_secrets`. It writes `.rehearsal-copy.json` beside it, which names the copy as a rehearsal. When migrating from an older release that does not have automation tables yet, it copies the database as-is with only a new workspace identity. It refuses if the destination already contains a control database or its sidecars.

5. **Restart production.**
   Once steps 3 and 4 succeed, production is no longer needed for the rehearsal. Restart it right away with `alpacawork start` and confirm with `alpacawork status`.

6. **Configure, migrate, and serve the rehearsal off the production VPN address.**
   - Create `/absolute/private-rehearsal/config.yaml` with no enabled agents:

   ```yaml
   agents: {}
   ```

   This line is a complete config. Only profiles explicitly listed under `agents:` exist (omitted built-in profiles are not enabled by default), so `agents: {}` disables every agent profile.
   - From the target checkout built in step 1, check the copy first. In the JSON output, `unfinishedRuns` must be `[]`:

   ```sh
   node apps/backend/dist/backend.js --workspace /absolute/private-rehearsal workspace maintenance --mode inspect
   ```

   If it lists Runs, the copy was taken while they were unfinished and the migration will refuse it. Remove the rehearsal directory and start again from step 2.
   - Migrate, then start the server against the rehearsal directory only:

   ```sh
   node apps/backend/dist/backend.js --workspace /absolute/private-rehearsal workspace maintenance --mode migrate
   node apps/backend/dist/backend.js --workspace /absolute/private-rehearsal workspace serve --port 0
   ```

   Between the two commands, turn automatic requests off in the migrated copy (the workspace's limit becomes 0 and every project's own limit is cleared). The command only writes a copy, which it recognizes by the `.rehearsal-copy.json` that step 4 wrote with the copy's new workspace identity, and only while no server holds it:

   ```sh
   node scripts/dev-fixtures/fixture.ts stop-automatic --root /absolute/private-rehearsal
   ```

   Tasks awaiting review do not wake agents on their own, and `agents: {}` with the automatic requests turned off prevents any new or automatic AI launch once served.
   Passing `--port 0` and omitting `--public-host` (without registering it in `tailscale serve`) binds only to a free loopback port on `127.0.0.1` and keeps the rehearsal off the production VPN address; `workspace serve` prints the chosen URL (`{"url":"http://127.0.0.1:<port>",...}`) to stdout in that terminal. Because `workspace serve` loads `${XDG_CONFIG_HOME:-~/.config}/alpacawork/env` on startup, set `XDG_CONFIG_HOME` to an empty temporary directory when starting `serve` if you also want to keep API keys in that file out of the rehearsal process.

7. **Clean up after the rehearsal.**
   Stop the rehearsal server with Ctrl-C, then remove the rehearsal directory with `rm -rf /absolute/private-rehearsal` (and any temporary `XDG_CONFIG_HOME` directory you created). Do not use `fixture.ts remove`, which only accepts synthetic fixtures marked with `.dev-fixture.json`.

## Measurements on this PC (2026-10-28)

Measured three times per operation using Node v24.16.0, local storage, built packages, and a warm OS cache. Times cover the full script operation, including original validation and post-copy consistency checks; they exclude Node startup/imports, builds, and server startup. MB is decimal.

| Profile | Original contents | Original generation, three runs | Copy contents | Copy preparation, three runs |
|---|---:|---|---:|---|
| small | 491748 B (0.492 MB) | 12.2 / 14.2 / 16.4 ms | 491748 B | 5.3 / 5.9 / 6.1 ms |
| perf | 39731428 B (39.731 MB) | 0.783 / 0.823 / 1.924 s | 39739620 B (39.740 MB) | 0.360 / 0.367 / 0.692 s |

Sizes in the table include the database and config, excluding the small manifest and filesystem allocation differences. Including the manifest and other files, allocated space was about 0.500 MB for small, 39.74 MB for the perf original, and 39.75 MB for its copy. Copies grow slightly because of working directory/identifier rewrites. One full CLI run reusing an original, including Node startup/imports, took 253 ms for small and 300 ms for perf. Under these measurement conditions, the previous targets were met: originals below 80 MB, generation below 10 seconds, and copy preparation below 1 second. These values do not guarantee results on other PCs, with cold caches, or with production-equivalent I/O.

## Validation

Run helper tests explicitly; they are not added to existing test commands.

```sh
node scripts/testing/queue.ts node -- node --import ./e2e/perf/guard.mjs --test scripts/dev-fixtures/fixture.test.ts scripts/dev-fixtures/server.test.ts
node node_modules/typescript/bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --allowImportingTsExtensions --skipLibCheck scripts/dev-fixtures/fixture.ts scripts/dev-fixtures/fixture.test.ts scripts/dev-fixtures/server.test.ts
```

The server test uses the built development backend and Playwright Chromium to check the API, history pagination, and rendered screens, and stops the server in `finally`. When invoking the queue directly, include the Node 24 bin directory and `node_modules/.bin` in PATH.

Run conversation unread-link checks explicitly through the E2E queue with `node --import ./e2e/perf/guard.mjs --test scripts/dev-fixtures/coordinator-read.test.ts`. They synthesize 133 exchanges in an independent small-profile copy and check marking all read, excluding new arrivals, save failures, reloads, and body position at desktop and 390px widths. Set `COORDINATOR_READ_EVIDENCE` to choose the evidence directory.
