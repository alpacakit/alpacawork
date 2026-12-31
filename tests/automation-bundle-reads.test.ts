import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import {
  automationCalendarSchema, automationLatestResultsViewSchema, automationProgramListResultSchema, automationProgramRunsViewSchema, automationProgramInputs, automationProgramRunViewSchema, automationRunResultsViewSchema, automationRunWorkSchema,
  automationProgramViewResultSchema, type ProgramAutomationEvent,
} from '@alpacawork/contract/automation-program';
import { errorBody } from '@alpacawork/core';
import { addAutomationStats, keepControlChanges, touch } from '@alpacawork/db';
import { bundleCalendar } from '@alpacawork/backend/test-dist/automations/bundle-calendar.js';
import { bundleCommands } from '@alpacawork/backend/test-dist/automations/bundle-commands.js';
import { recentMarks } from '@alpacawork/backend/test-dist/automations/recent-marks.js';
import { bundleRunScope } from '@alpacawork/backend/test-dist/automations/bundle-run-scope.js';
import {
  appendBundleSignal, bundleAutomationView, bundleLimit, enqueueBundleRun, pruneBundleHistory, settleBundleRun,
} from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { bundleNowWrite } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import {
  automationLocalDay, bundleLifecycle, createBundleAutomation, prepareAutomationVersion, readBundleAutomation, runnableConfig,
  type BundleAutomation,
} from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { automationNotices } from '@alpacawork/backend/test-dist/automations/push.js';
import { systemChangeReason } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { comment } from '@alpacawork/backend/test-dist/control/task-questions.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { createPersonSettings, savedTimeZone } from '@alpacawork/backend/test-dist/receiver/person-state.js';
import { callerWorkspace } from './coordinator-caller.fixture.ts';
import { assignResponsible } from './helpers/control-fixture.ts';
import { DECIDE, taskFlow } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;
const when = (at: string) => new Date(at);
const now = when('2026-01-08T12:00:00Z');

async function fixture(t: TestContext, options: { destinations?: string[] } = {}) {
  const { root, project } = await taskFlow(t);
  const prepared = prepareAutomationVersion(root, [{
    path: 'main.ts', source: `
      export const config = { on: { event: 'signal' }, timezone: 'Asia/Tokyo', limits: { perDay: 5 },
        uses: { destinations: ${JSON.stringify(options.destinations ?? [])} } };
      /** Record a synthetic result. */
      export function run() { return { summary: 'Recorded' }; }
    `,
  }]);
  const write = <T>(work: (db: DatabaseSync) => T) => bundleNowWrite(root, work);
  const create = (db: DatabaseSync, name: string) =>
    createBundleAutomation(db, project, name, prepared, human, '2025-12-31T00:00:00Z', 'Synthetic setup').automation;
  return { root, project, write, create };
}

function admit(db: DatabaseSync, root: string, automation: BundleAutomation, ref: string, date: string, mode: 'live' | 'trial' = 'live') {
  const at = when(date).toISOString();
  const event: ProgramAutomationEvent = { kind: 'signal', ref, at, manual: true, count: 1, firstAt: at, lastAt: at, items: [] };
  return enqueueBundleRun(db, root, automation, automation.latest, event, mode, when(date), null, null, { kind: 'user' });
}

test('an automation names the projects that keep its files, only those its reader can open', async t => {
  const { root, project, write, create } = await fixture(t);
  const [one, other] = await write(db => [create(db, 'Keeps notes'), create(db, 'Keeps none')]);
  const kept = (automation: string, caller: Parameters<typeof bundleCommands['automation/get']['run']>[2] = { actor: human, caller: () => human }) =>
    automationProgramViewResultSchema.parse(bundleCommands['automation/get'].run(root, { automation }, caller)).automation.folderProjects;
  assert.deepEqual(kept(one.id), []);
  const elsewhere = (await new ControlTaskCommands(root, human).create({ kind: 'project', color: '#39659b', parentId: null, userRequested: null, tasks: [{ title: 'Other project' }] })).tasks[0]!;
  for (const each of [project, elsewhere.id]) {
    const folder = join(root, 'tasks', each, 'automations', one.id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'memo.md'), 'Synthetic note');
  }
  assert.deepEqual(kept(one.id).sort(), [project, elsewhere.id].sort());
  assert.deepEqual(kept(other.id), []);
  const task = (await new ControlTaskCommands(root, human).create({ parentId: project, userRequested: true, tasks: [{ title: 'Reader' }] })).tasks[0]!;
  const placement = await assignResponsible(root, task, 'fake');
  assert.deepEqual(kept(one.id, { actor: { kind: 'placement', placementId: placement.id },
    caller: () => ({ kind: 'run', runId: 'R1', role: 'owner', responsible: true, taskId: task.id, placementId: placement.id }) }), [project]);
});

test('enabling names the same missing destinations shown before enabling', async t => {
  const { root, write, create } = await fixture(t, { destinations: ['alerts', 'updates'] });
  const draft = await write(db => create(db, 'Missing destinations'));
  const context = { actor: human, caller: () => human };
  const expected = ['alerts', 'updates'];
  const { automation } = automationProgramViewResultSchema.parse(
    bundleCommands['automation/get'].run(root, { automation: draft.id }, context));
  assert.deepEqual(automation.latest.missingDestinations, expected);
  const { automations } = automationProgramListResultSchema.parse(bundleCommands['automation/list'].run(root, {}, context));
  assert.equal(automations.find(row => row.id === draft.id)?.latest.hasDestinations, true);
  await assert.rejects(
    async () => bundleCommands['automation/enable'].run(root, {
      automation: draft.id, expectedHash: draft.hash, reason: 'Synthetic enable',
    }, context),
    error => {
      const result = errorBody(error).error;
      assert.equal(result.code, 'invalid_input');
      assert.equal(result.retry, 'fix');
      assert.deepEqual(result.reason, { kind: 'automation_destination_missing', names: expected });
      return true;
    },
  );
});

test('the overview summarizes an earlier failure and leaves its payload to the run detail', async t => {
  const { root, write, create } = await fixture(t);
  const error = { code: null, message: 'Synthetic failure', file: 'main.ts', line: 4 };
  const report = 'Synthetic report';
  const nested = (depth: number) => {
    let value: unknown = 0;
    for (let index = 0; index < depth; index++) value = [value];
    return value;
  };
  const input = { to: 'alerts', method: 'POST', body: nested(64) };
  const result = { status: 503, body: 'Synthetic response', detail: nested(65) };
  const { id, number } = await write(db => {
    const draft = create(db, 'Synthetic delivery');
    const a = bundleLifecycle(db, root, draft, { kind: 'enabled' }, 'Synthetic setup', human, now);
    const failedAt = '2026-01-08T12:00:01.000Z';
    const failed = admit(db, root, a, 'failure', failedAt);
    db.prepare(`INSERT INTO automation_operations(id,project_task_id,automation_id,run_number,ordinal,name,at,local_day,workspace_day,outcome)
      VALUES ('failed-send',?,?,?,1,'destinations.send',?,'2026-01-08','2026-01-08','failed')`).run(a.projectUuid, a.uuid, failed.number, failedAt);
    db.prepare("INSERT INTO automation_operation_data(operation_id,data) VALUES ('failed-send',?)").run(JSON.stringify({ input, result }));
    settleBundleRun(db, root, a, failed.number, when('2026-01-08T12:00:02Z'), { state: 'failed', kind: 'program_failed', error, report });
    const later = admit(db, root, a, 'later', '2026-01-08T12:00:03Z');
    settleBundleRun(db, root, a, later.number, when('2026-01-08T12:00:04Z'), { state: 'skipped', kind: 'daily_limit' });
    return { id: a.id, number: failed.number };
  });
  const context = { actor: human, caller: () => human };
  const raw = bundleCommands['automation/get'].run(root, { automation: id }, context);
  const { automation } = automationProgramViewResultSchema.parse(raw);
  assert.equal(automation.lastRun?.state, 'skipped');
  assert.equal(automation.attention.find(item => item.kind === 'failed')?.run, number);
  assert.deepEqual(automation.failureDetails, { digest: automation.latest.digest, error, httpStatus: 503, destinationFailed: true, aiAlias: null });
  assert.doesNotMatch(JSON.stringify(raw), /Synthetic (report|payload|response)/);
  const { runs } = automationProgramRunsViewSchema.parse(bundleCommands['automation/run/list'].run(root, { automation: id }, context));
  assert.equal(runs.find(run => run.number === number)?.httpStatus, 503);
  const { run, event } = automationProgramRunViewSchema.parse(bundleCommands['automation/run/get'].run(root, { automation: id, number }, context));
  assert.equal(run.report, report);
  assert.equal(event?.ref, 'failure');
  assert.deepEqual(run.operations.map(item => [item.input, item.result]), [[input, result]]);
  assert.deepEqual(run.operations[0]?.input, input);
});

test('shared automation reads show only execution evidence from the caller’s project', async t => {
  const flow = await taskFlow(t);
  const { root, project } = flow;
  const other = (await flow.commands.create({ kind: 'project', color: '#39659b', parentId: project, userRequested: null,
    tasks: [{ title: 'Nested project' }] })).tasks[0]!.id;
  const own = await flow.work(await flow.task('Own task'));
  const foreign = await flow.plan('Nested task', { parentId: other });
  const end = new Date(), start = new Date(end.getTime() - 60_000), at = start.toISOString();
  const { id, scheduledId, ownRun, foreignRun, unknownRun } = await bundleNowWrite(root, db => {
    function create(owner: string | null, name: string, eventSpec: string) {
      const version = prepareAutomationVersion(root, [{ path: 'main.ts', source: `
        export const config = { on: ${eventSpec}, timezone: 'UTC', limits: { perDay: 5 } };
        /** Record a synthetic result. */
        export function run() { return { summary: 'Recorded' }; }
      ` }]);
      const reason = systemChangeReason('synthetic_setup');
      const draft = createBundleAutomation(db, owner, name, version, { kind: 'system' }, at, reason).automation;
      return bundleLifecycle(db, root, draft, { kind: 'enabled' }, reason, { kind: 'system' }, start);
    }
    const a = create(null, 'Shared task automation', "{ event: 'task', where: { action: 'done' } }");
    const record = (taskId: string, number: number, state: 'done' | 'failed') => {
      const time = new Date(start.getTime() + number * 1000), recordedAt = time.toISOString();
      const run = enqueueBundleRun(db, root, a, a.latest, {
        kind: 'task', ref: String(number), at: recordedAt, manual: false, action: 'done', change: { from: 'doing', to: 'done' }, by: { kind: 'user' },
        task: { id: taskId, title: '', state: 'done', userRequested: true, origin: null, projectId: 'P1', parentId: null }, title: '',
        description: 'Event content', descriptionTruncated: false,
      }, 'live', time);
      settleBundleRun(db, root, a, run.number, time, { state, report: `Report ${number}`,
        ...(state === 'failed' ? { reason: 'Nested failure', error: { code: null, message: 'Nested failure', file: null, line: null } }
          : {}) });
      return run.number;
    };
    const ownRun = record(own.id, 1, 'done'), foreignRun = record(foreign, 2, 'failed');
    const operation = db.prepare(`INSERT INTO automation_operations
      (id,automation_id,run_number,ordinal,name,at,local_day,workspace_day,outcome)
      VALUES (?,?,?,1,?,?,?,?,'done')`);
    const day = at.slice(0, 10);
    operation.run('own-create', a.uuid, ownRun, 'tasks.create', at, day, day);
    operation.run('nested-create', a.uuid, foreignRun, 'tasks.create', at, day, day);
    operation.run('nested-comment', a.uuid, foreignRun, 'tasks.comment', at, day, day);
    const scheduled = create(null, 'Shared schedule', "{ event: 'schedule', where: { cron: '* * * * *' } }");
    const unknown = enqueueBundleRun(db, root, scheduled, scheduled.latest, { kind: 'schedule', ref: at, at, manual: false, scheduledAt: at }, 'live', start);
    settleBundleRun(db, root, scheduled, unknown.number, start, { state: 'done' });
    return { id: a.id, scheduledId: scheduled.id, ownRun, foreignRun, unknownRun: unknown.number };
  });
  const person = { actor: human, caller: () => human };
  const actor = { kind: 'placement', placementId: own.placementId } as const;
  const scoped = { actor, caller: () => ({ ...own, kind: 'run', role: 'owner', responsible: true, taskId: own.id } as const) };
  const overview = (context: typeof person | typeof scoped) => automationProgramViewResultSchema.parse(
    bundleCommands['automation/get'].run(root, { automation: id }, context)).automation;
  const ownView = overview(scoped);
  assert.equal(ownView.project, null);
  assert.equal(ownView.lastRun?.number, ownRun);
  assert.equal(ownView.failureDetails, null);
  assert.deepEqual(ownView.attention, []);
  assert.equal(ownView.day.failed, 0);
  assert.equal(ownView.day.tasks, 1);
  assert.equal(ownView.week.matched, 1);
  assert.equal(ownView.week.done, 1);
  assert.deepEqual(ownView.week.operations, ['report']);
  assert.equal(ownView.stats, null);
  assert.equal(overview(person).stats?.calls, 2);
  assert.equal(overview(person).day.tasks, 2);
  assert.equal(overview(person).failureDetails?.error?.message, 'Nested failure');
  const directory = automationProgramListResultSchema.parse(bundleCommands['automation/list'].run(root, {}, scoped));
  assert.equal(directory.automations.find(row => row.id === id)?.lastRun?.number, ownRun);
  assert.equal(directory.automations.find(row => row.id === scheduledId)?.lastRun, null);
  for (const automation of [id, undefined]) {
    const page = automationProgramRunsViewSchema.parse(bundleCommands['automation/run/list'].run(root, { automation, limit: 1 }, scoped));
    assert.deepEqual(page.runs.map(run => run.number), [ownRun]);
    assert.equal(page.nextCursor, null);
  }
  const otherHistory = automationProgramRunsViewSchema.parse(
    bundleCommands['automation/run/list'].run(root, { under: other }, scoped));
  assert.deepEqual(otherHistory, { runs: [], nextCursor: null });
  const runDetail = (automation: string, number: number, context: typeof person | typeof scoped) =>
    automationProgramRunViewSchema.parse(bundleCommands['automation/run/get'].run(root, { automation, number }, context));
  assert.equal(runDetail(id, ownRun, scoped).run.report, 'Report 1');
  assert.equal(runDetail(id, foreignRun, person).run.report, 'Report 2');
  // The runs on either side are the ones the reader can see.
  const beside = (number: number, context: typeof person | typeof scoped) => { const { newer, older } = runDetail(id, number, context); return { newer, older }; };
  assert.deepEqual([beside(Math.min(ownRun, foreignRun), person).newer, beside(Math.max(ownRun, foreignRun), person).older], [Math.max(ownRun, foreignRun), Math.min(ownRun, foreignRun)]);
  assert.deepEqual(beside(ownRun, scoped), { newer: null, older: null });
  assert.throws(() => runDetail(id, foreignRun, scoped), error => errorBody(error).error.code === 'not_found');
  assert.throws(() => runDetail(scheduledId, unknownRun, scoped), error => errorBody(error).error.code === 'not_found');
  const window = { start: at, end: new Date(end.getTime() + 120_000).toISOString() };
  const entries = (context: typeof person | typeof scoped) => automationCalendarSchema.parse(
    bundleCommands['automation/calendar'].run(root, window, context)).entries.filter(entry => entry.automationId === scheduledId);
  assert.ok(entries(person).some(entry => entry.outcome === 'quiet'));
  assert.ok(entries(scoped).length > 0);
  assert.ok(entries(scoped).every(entry => entry.outcome === 'scheduled'));
  // A month in whole weeks is read to its last day, and nothing longer is.
  const days = (count: number) => ({ start: window.start, end: new Date(Date.parse(window.start) + count * 86_400_000).toISOString() });
  const month = automationCalendarSchema.parse(bundleCommands['automation/calendar'].run(root, days(42), person));
  const last = [...month.entries.map(entry => entry.at.slice(0, 10)), ...month.busyDays.map(row => row.day)].sort().at(-1)!;
  assert.ok(last >= new Date(Date.parse(days(42).end) - 86_400_000).toISOString().slice(0, 10), last);
  assert.equal(automationProgramInputs.calendar.safeParse(days(43)).success, false);
  // Turned off, it has nothing ahead, unless what is off is asked for too.
  await bundleNowWrite(root, db => bundleLifecycle(db, root, readBundleAutomation(db, scheduledId), { kind: 'disabled' }, 'Not needed', human, new Date()));
  const ahead = (disabled?: boolean) => automationCalendarSchema.parse(bundleCommands['automation/calendar'].run(root, { ...days(7), disabled }, person))
    .busyDays.some(row => row.automationId === scheduledId && row.count === 0);
  assert.deepEqual([ahead(), ahead(true)], [false, true]);
});

test('weekly counts use local days and count runs independently of trials and folded signals', async t => {
  const { root, write, create } = await fixture(t);
  const week = await write(db => {
    const draft = create(db, 'Weekly signal totals');
    const a = bundleLifecycle(db, root, draft, { kind: 'enabled' }, 'Synthetic setup', human, when('2025-12-31T00:00:00Z'));
    const start = (number: number, date: string) =>
      db.prepare('UPDATE automation_runs SET run_started_at=? WHERE automation_id=? AND number=?')
        .run(when(date).toISOString(), a.uuid, number);
    // This older match is outside the cohort, but its start still counts against the daily limit.
    const older = admit(db, root, a, 'older', '2026-01-01T14:59:00Z');
    start(older.number, '2026-01-01T15:00:00Z');
    settleBundleRun(db, root, a, older.number, when('2026-01-01T15:01:00Z'), { state: 'done' });

    const failed = admit(db, root, a, 'failed', '2026-01-01T15:02:00Z');
    start(failed.number, '2026-01-01T17:02:00Z');
    settleBundleRun(db, root, a, failed.number, when('2026-01-01T17:03:00Z'), { state: 'failed', reason: 'Synthetic failure' });

    const rejected = appendBundleSignal(db, root, a, 'signal', 'folded-deliveries', {
      at: '2026-01-08T01:00:00.000Z', by: human, key: 'first', data: null,
    }, when('2026-01-08T01:00:00Z'));
    appendBundleSignal(db, root, a, 'signal', 'coalesced-delivery', {
      at: '2026-01-08T01:01:00.000Z', by: human, key: 'second', data: null,
    }, when('2026-01-08T01:01:00Z'));
    const skip = { state: 'skipped', kind: 'daily_limit', reason: 'Daily limit' } as const;
    settleBundleRun(db, root, a, rejected.number, when('2026-01-08T01:01:00Z'), skip);
    const next = admit(db, root, a, 'another-skip', '2026-01-08T02:00:00Z');
    settleBundleRun(db, root, a, next.number, when('2026-01-08T02:00:01Z'), skip);
    const oldSkip = admit(db, root, a, 'previous-week-skip', '2026-01-01T14:59:00Z');
    settleBundleRun(db, root, a, oldSkip.number, when('2026-01-08T02:05:00Z'), skip);

    const later = admit(db, root, a, 'later', '2026-01-08T03:00:00Z');
    start(later.number, '2026-01-08T03:00:01Z');
    settleBundleRun(db, root, a, later.number, when('2026-01-08T03:00:02Z'), { state: 'done' });
    const stopped = admit(db, root, a, 'stopped', '2026-01-08T04:00:00Z');
    start(stopped.number, '2026-01-08T04:00:01Z');
    settleBundleRun(db, root, a, stopped.number, when('2026-01-08T04:00:02Z'), { state: 'stopped' });
    const trial = admit(db, root, a, 'trial', '2026-01-08T05:00:00Z', 'trial');
    start(trial.number, '2026-01-08T05:00:01Z');
    settleBundleRun(db, root, a, trial.number, when('2026-01-08T05:00:02Z'), { state: 'failed' });
    return bundleAutomationView(db, root, a, now).week;
  });
  assert.deepEqual(week, { matched: 5, started: 3, done: 1, skipped: 2, failed: 1, stopped: 1, busiestDay: 2,
    skippedBy: [{ reason: 'daily_limit', count: 2 }], operations: [] });
});

test('the all-automation runs command pages by time with stable ties', async t => {
  const { root, project, write, create } = await fixture(t);
  const [first, second] = await write(db => {
    const first = create(db, 'First automation'), second = create(db, 'Second automation');
    admit(db, root, second, 'earliest', '2026-01-08T01:00:00Z');
    admit(db, root, first, 'first tie', '2026-01-08T02:00:00Z');
    admit(db, root, second, 'other tie', '2026-01-08T02:00:00Z');
    admit(db, root, second, 'second tie', '2026-01-08T02:00:00Z');
    admit(db, root, first, 'newest', '2026-01-08T03:00:00Z');
    return [first, second];
  });
  const page = (cursor?: string, filters: { automation?: string; under?: string } = {}) => automationProgramRunsViewSchema.parse(
    bundleCommands['automation/run/list'].run(root, { limit: 2, cursor, ...filters }, { actor: human, caller: () => human }));
  const firstPage = page();
  assert.ok(firstPage.nextCursor);
  await write(db => admit(db, root, first, 'new arrival', '2026-01-08T04:00:00Z'));
  const secondPage = page(firstPage.nextCursor);
  assert.ok(secondPage.nextCursor);
  const thirdPage = page(secondPage.nextCursor);
  assert.equal(thirdPage.nextCursor, null);
  assert.deepEqual([...firstPage.runs, ...secondPage.runs, ...thirdPage.runs].map(run => [run.automationId, run.number]),
    [[first.id, 2], [second.id, 3], [second.id, 2], [first.id, 1], [second.id, 1]]);
  const ownPage = page(undefined, { automation: first.id });
  assert.deepEqual(ownPage.runs.map(run => [run.automationId, run.number]), [[first.id, 3], [first.id, 2]]);
  assert.ok(ownPage.nextCursor);
  assert.deepEqual(page(ownPage.nextCursor, { automation: first.id }).runs.map(run => run.number), [1]);
  const filtered = page(undefined, { under: project, automation: second.id });
  assert.deepEqual(filtered.runs.map(run => [run.automationId, run.number]), [[second.id, 3], [second.id, 2]]);
  assert.ok(filtered.nextCursor);
  assert.deepEqual(page(filtered.nextCursor, { under: project, automation: second.id }).runs.map(run => run.number), [1]);
});

test('the runs of a task are those its events started and those that made or asked it, the tasks below it included', async t => {
  const flow = await taskFlow(t);
  const { root, project } = flow;
  const parent = await flow.task('Parent task'), child = await flow.plan('Child task', { parentId: parent.id });
  const other = await flow.task('Other task');
  const prepared = prepareAutomationVersion(root, [{ path: 'main.ts', source: `
    export const config = { on: { event: 'task', where: { action: 'done' } }, timezone: 'UTC', limits: { perDay: 9 } };
    /** Record a synthetic result. */
    export function run() { return { summary: 'Recorded' }; }
  ` }]);
  const automation = await bundleNowWrite(root, db => {
    const a = createBundleAutomation(db, project, 'Task automation', prepared, human, '2025-12-31T00:00:00Z', 'Synthetic setup').automation;
    for (const [index, task] of [parent.id, child, other.id].entries()) {
      const at = new Date(now.getTime() + index * 1000);
      enqueueBundleRun(db, root, a, a.latest, { kind: 'task', ref: task, at: at.toISOString(), manual: false,
        action: 'done', change: { from: 'doing', to: 'done' }, by: { kind: 'user' }, task: { id: task, title: '', state: 'done', userRequested: true, origin: null, projectId: 'P1', parentId: null }, title: '',
        description: '', descriptionTruncated: false }, 'live', at);
    }
    admit(db, root, a, 'made a task', '2026-01-08T13:00:00Z');
    const asked = admit(db, root, a, 'asked a task', '2026-01-08T14:00:00Z');
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
      VALUES('asked-by-automation',?,?,1,'synthetic','continue','Do the work','instruction',?,'2026-01-08T14:00:00Z','recorded_unconfirmed')`)
      .run(other.id, other.placementId, JSON.stringify({ kind: 'automation', automationId: a.id, runNumber: asked.number }));
    return a;
  });
  const made = withControlWrite(root, tx => ControlTaskCommands.createAutomationTask(tx, { project, title: 'Made task', awaitReview: false,
    origin: { automationId: automation.id, revision: automation.revision, runNumber: 4, digest: automation.latest, name: automation.name } }));
  const of = (taskTree: string) => automationProgramRunsViewSchema.parse(
    bundleCommands['automation/run/list'].run(root, { taskTree }, { actor: human, caller: () => human })).runs.map(run => run.number);
  assert.deepEqual(of(parent.id), [2, 1]);
  assert.deepEqual(of(child), [2]);
  assert.deepEqual(of(made.id), [4]);
  assert.deepEqual(of(other.id), [5, 3]);
});

test('each automation answers what it last came to, however long ago and whatever quiet checks or runs under way came after', async t => {
  const { root, project, write, create } = await fixture(t);
  const [checking, quiet, skipping, failing, mended, stopped, tried] = await write(db => {
    const checking = create(db, 'Checking automation'), quiet = create(db, 'Quiet automation'), skipping = create(db, 'Skipping automation'),
      failing = create(db, 'Failing automation'),
      mended = bundleLifecycle(db, root, create(db, 'Automation turned on anew after a failure'), { kind: 'enabled' }, 'Turn on', human, when('2026-01-03T00:00:00Z'));
    const stopped = bundleLifecycle(db, root, create(db, 'Automation turned off after a failure'), { kind: 'enabled' }, 'Turn on', human, when('2026-01-02T00:00:00Z')),
      tried = create(db, 'Automation only tried');
    create(db, 'Automation that never ran');
    const failed = { state: 'failed', kind: 'program_failed', reason: 'Synthetic failure' } as const;
    const ran = (automation: BundleAutomation, at: string, settled: Parameters<typeof settleBundleRun>[4], mode?: 'trial') => {
      const run = admit(db, root, automation, at, at, mode);
      settleBundleRun(db, root, automation, run.number, when(at), settled);
      return run.number;
    };
    ran(checking, '2025-11-08T01:00:00Z', { state: 'done', notify: true });
    for (const day of ['05', '06', '07']) ran(checking, `2026-01-${day}T05:00:00Z`, { state: 'done' });
    const going = admit(db, root, checking, 'going', '2026-01-08T07:00:00Z');
    db.prepare("UPDATE automation_runs SET state='running' WHERE automation_id=? AND number=?").run(checking.uuid, going.number);
    ran(quiet, '2026-01-07T01:00:00Z', { state: 'done' });
    ran(quiet, '2026-01-07T02:00:00Z', { state: 'done' });
    ran(quiet, '2026-01-08T03:00:00Z', { state: 'skipped', kind: 'condition_rejected', reason: 'No match' });
    ran(skipping, '2026-01-08T06:00:00Z', { state: 'skipped', kind: 'condition_rejected', reason: 'No match' });
    ran(failing, '2026-01-06T01:00:00Z', failed);
    ran(mended, '2026-01-04T01:00:00Z', failed);
    bundleLifecycle(db, root, mended, { kind: 'disabled' }, 'Turn off', human, when('2026-01-04T02:00:00Z'));
    const again = bundleLifecycle(db, root, readBundleAutomation(db, mended.id), { kind: 'enabled' }, 'Turn on again', human, when('2026-01-04T03:00:00Z'));
    ran(again, '2026-01-05T01:00:00Z', { state: 'done' });
    ran(stopped, '2026-01-03T01:00:00Z', { state: 'done', notify: true });
    ran(stopped, '2026-01-03T02:00:00Z', failed);
    bundleLifecycle(db, root, stopped, { kind: 'disabled' }, 'Turn off', human, when('2026-01-03T03:00:00Z'));
    ran(tried, '2026-01-02T01:00:00Z', { state: 'done', notify: true }, 'trial');
    ran(tried, '2026-01-02T02:00:00Z', failed, 'trial');
    return [checking, quiet, skipping, failing, mended, stopped, tried];
  });
  const read = (input: { under?: string }) => automationLatestResultsViewSchema.parse(
    bundleCommands['automation/run/latest'].run(root, input, { actor: human, caller: () => human })).results.map(row => [row.automationId, row.run.number, row.outcome, row.running]);
  const expected = [[skipping.id, 1, 'skipped', false], [quiet.id, 2, 'quiet', false], [failing.id, 1, 'failed', false], [mended.id, 2, 'quiet', false],
    [stopped.id, 2, 'failed', false], [tried.id, 2, 'failed', false], [checking.id, 1, 'result', true]];
  assert.deepEqual(read({}), expected);
  assert.deepEqual(read({ under: project }), expected);
});

test('the directory checkpoint returns changed rows and deletions, with a full read after an unknown write', async t => {
  const { root, write, create } = await fixture(t);
  const journal = keepControlChanges(root);
  t.after(journal.close);
  const [first, second] = await write(db => [create(db, 'First automation'), create(db, 'Second automation')]);
  const read = (cursor?: string) => automationProgramListResultSchema.parse(
    bundleCommands['automation/list'].run(root, { cursor }, { actor: human, caller: () => human }));
  const original = read();
  assert.ok(original.cursor);
  assert.deepEqual(original.automations.map(automation => automation.id), [first.id, second.id]);
  assert.deepEqual(read(original.cursor), { automations: [], aiLimit: null, removed: [], cursor: original.cursor });

  await write(db => {
    admit(db, root, first, 'recorded', '2026-01-08T03:00:00Z');
    touch(db, { kind: 'task', id: 'T1' });
    bundleLifecycle(db, root, second, { kind: 'deleted' }, 'Synthetic delete', human, now);
  });
  const changed = read(original.cursor);
  assert.deepEqual(changed.automations.map(automation => [automation.id, automation.lastRun?.number]), [[first.id, 1]]);
  assert.deepEqual(changed.removed, [second.id]);
  assert.equal(changed.counts, undefined);
  assert.equal(changed.today, undefined);
  journal.log.appendUnknown();
  const full = read(changed.cursor);
  assert.equal(full.removed, undefined);
  assert.equal(full.counts?.draft, 1);
  assert.deepEqual(full.automations.map(automation => automation.id), [first.id]);
});

test('automation stats aggregate live runs, agent.run tokens, and descendant task runs, and refresh when a descendant run finishes', async t => {
  const flow = await taskFlow(t);
  const { root, project, store, task, request } = flow;
  const journal = keepControlChanges(root);
  t.after(journal.close);
  const prepared = prepareAutomationVersion(root, [{
    path: 'main.ts', source: `
      export const config = { on: { event: 'signal' }, timezone: 'Asia/Tokyo', limits: { perDay: 5 } };
      /** Record a synthetic result. */
      export function run() { return { summary: 'Recorded' }; }
    `,
  }]);
  const a = await bundleNowWrite(root, db => {
    const draft = createBundleAutomation(db, project, 'Stats target', prepared, human, '2025-12-31T00:00:00Z', 'Synthetic setup').automation;
    const live = bundleLifecycle(db, root, draft, { kind: 'enabled' }, 'Synthetic setup', human, when('2025-12-31T00:00:00Z'));

    // 1. Live done run (5s own duration) + live agent.run (100 in + 50 out = 150 tokens) + trial/preview agent.run (ignored)
    const run1 = admit(db, root, live, 'live-1', '2026-01-08T01:00:00Z');
    db.prepare('UPDATE automation_runs SET started_at=?,run_started_at=? WHERE automation_id=? AND number=?')
      .run('2026-01-08T01:00:00.000Z', '2026-01-08T01:00:01.000Z', live.uuid, run1.number);
    settleBundleRun(db, root, live, run1.number, when('2026-01-08T01:00:05Z'), { state: 'done' });
    addAutomationStats(db, { uuid: live.uuid }, { tokens: 150 });

    // 2. Folded skipped runs 8 hours apart (1s each -> 2s total, NOT 8h!) + trial run (ignored) + waiting signal (ignored)
    const skip = { state: 'skipped', kind: 'daily_limit', reason: 'Daily limit' } as const;
    const skip1 = admit(db, root, live, 'skip-1', '2026-01-08T02:00:00Z');
    db.prepare('UPDATE automation_runs SET started_at=? WHERE automation_id=? AND number=?')
      .run('2026-01-08T02:00:00.000Z', live.uuid, skip1.number);
    settleBundleRun(db, root, live, skip1.number, when('2026-01-08T02:00:01Z'), skip);
    const skip2 = admit(db, root, live, 'skip-2', '2026-01-08T10:00:00Z');
    db.prepare('UPDATE automation_runs SET started_at=? WHERE automation_id=? AND number=?')
      .run('2026-01-08T10:00:00.000Z', live.uuid, skip2.number);
    settleBundleRun(db, root, live, skip2.number, when('2026-01-08T10:00:01Z'), skip);
    const trial = admit(db, root, live, 'trial-1', '2026-01-08T02:02:00Z', 'trial');
    db.prepare('UPDATE automation_runs SET started_at=? WHERE automation_id=? AND number=?')
      .run('2026-01-08T02:02:00.000Z', live.uuid, trial.number);
    settleBundleRun(db, root, live, trial.number, when('2026-01-08T02:02:30Z'), { state: 'done' });
    appendBundleSignal(db, root, live, 'signal', 'waiting-sig', {
      at: '2026-01-08T02:05:00.000Z', by: human, key: 'w', data: null,
    }, when('2026-01-08T02:05:00Z'));
    return live;
  });
  const waitingIn = (rows: { run?: { state: string } | null; received?: number | null }[]) => rows.filter(row => row.run?.state === 'waiting').map(row => row.received);
  const reader = { actor: human, caller: () => human };
  assert.deepEqual(waitingIn(automationRunResultsViewSchema.parse(
    bundleCommands['automation/run/results'].run(root, { automation: a.id, timezone: 'UTC' }, reader)).days.flatMap(day => day.rows)), [1]);
  assert.deepEqual(waitingIn(automationCalendarSchema.parse(bundleCommands['automation/calendar'].run(root,
    { automation: a.id, timezone: 'UTC', start: '2026-01-08T00:00:00Z', end: '2026-01-09T00:00:00Z' }, reader)).entries), [1], 'the calendar counts what waits as the results do');

  // 3. Automation-created live task (run with 10s & 1000 tokens) + trial task (ignored)
  const makeOriginTask = async (title: string, runNumber: number, trial: boolean) => {
    const created = withControlWrite(root, tx => ControlTaskCommands.createAutomationTask(tx, {
      project, title, awaitReview: false,
      origin: { automationId: a.id, revision: a.revision, runNumber, digest: a.latest, name: a.name, ...(trial ? { trial: true } : {}) },
    }));
    const placementId = (await assignResponsible(root, created, 'fake')).id;
    return { id: created.id, placementId };
  };
  const liveCreated = await makeOriginTask('Live task', 1, false);
  const trialCreated = await makeOriginTask('Trial task', 3, true);
  const finishWithUsage = (runId: string, startedAt: string, endedAt: string, input: number, output: number, cacheRead: number, cacheWrite: number, withAgent = true) =>
    store(runs => {
      runs.write(tx => {
        const current = tx.get(runId)!;
        tx.update({ ...current, state: 'running', started_at: startedAt, pids: { ...current.pids, agent: withAgent ? 12345 : null } });
      });
      runs.write(tx => {
        const current = tx.get(runId)!;
        const counts = { input, output, cacheRead, cacheWrite };
        tx.finish({
          ...current,
          state: 'succeeded',
          ended_at: endedAt,
          usage: { run: counts, conversation: counts, includesEarlier: false },
        }, { state: 'present', text: 'done' });
      });
    });
  const liveSeat = await request(liveCreated);
  const trialSeat = await request(trialCreated);
  finishWithUsage(liveSeat.runId, '2026-01-08T01:01:00.000Z', '2026-01-08T01:01:10.000Z', 400, 300, 200, 100);
  finishWithUsage(trialSeat.runId, '2026-01-08T02:03:00.000Z', '2026-01-08T02:04:00.000Z', 5000, 5000, 0, 0);

  // Also add a non-agent ended run on the live task's child (must be excluded)
  const childTask = await task('Child task', { parentId: liveCreated.id });
  const childNoAgent = await request(childTask);
  finishWithUsage(childNoAgent.runId, '2026-01-08T01:02:00.000Z', '2026-01-08T01:02:20.000Z', 777, 0, 0, 0, false);

  const readList = (cursor?: string) => automationProgramListResultSchema.parse(
    bundleCommands['automation/list'].run(root, { cursor }, { actor: human, caller: () => human }));
  const readOne = () => automationProgramViewResultSchema.parse(
    bundleCommands['automation/get'].run(root, { automation: a.id }, { actor: human, caller: () => human })).automation;

  const before = readList();
  assert.deepEqual(before.automations.find(row => row.id === a.id)?.stats, {
    calls: 3, durationMs: 17_000, tokens: 1_150,
  });
  assert.deepEqual(readOne().stats, { calls: 3, durationMs: 17_000, tokens: 1_150 });

  // 4. Finishing an agent run on a child task touches the origin automation and updates incremental list cursor
  const childAgent = await request(childTask);
  finishWithUsage(childAgent.runId, '2026-01-08T01:03:00.000Z', '2026-01-08T01:03:07.000Z', 100, 50, 25, 25);

  const delta = readList(before.cursor);
  assert.equal(delta.automations.length, 1);
  assert.equal(delta.automations[0]!.id, a.id);
  assert.deepEqual(delta.automations[0]!.stats, {
    calls: 3, durationMs: 24_000, tokens: 1_350,
  });

  // 5. Pruning old automation runs never shrinks canonical cumulative stats
  await bundleNowWrite(root, db => pruneBundleHistory(db, when('2026-06-01T00:00:00Z')));
  assert.deepEqual(readOne().stats, { calls: 3, durationMs: 24_000, tokens: 1_350 });
});

test('a result is listed until opened, and only an urgent one the person has not opened yet notifies', async t => {
  const { root, project, write, create } = await fixture(t);
  const context = { actor: human, caller: () => human };
  let minute = 0;
  const settle = (id: string, outcome: Partial<Parameters<typeof settleBundleRun>[5]>, mode: 'live' | 'trial' = 'live') => write(db => {
    const at = `2026-01-08T12:${String(++minute).padStart(2, '0')}:00Z`, automation = readBundleAutomation(db, id);
    const { number } = admit(db, root, automation, `result-${minute}`, at, mode);
    settleBundleRun(db, root, automation, number, when(at), { state: 'done', summary: `Result ${number}`, ...outcome });
    return number;
  });
  const { id } = await write(db => bundleLifecycle(db, root, create(db, 'Synthetic results'), { kind: 'enabled' }, 'Synthetic setup', human, now));
  const read = () => automationProgramViewResultSchema.parse(bundleCommands['automation/get'].run(root, { automation: id }, context)).automation;
  const delivery = (number: number) => automationProgramRunViewSchema.parse(
    bundleCommands['automation/run/get'].run(root, { automation: id, number }, context)).run.delivery;
  const notified = () => write(db => automationNotices(db, 'en').map(item => item.payload.url));
  const url = (number: number) => `/?automation=${id}&automationTab=log&automationRun=${number}`;
  const open = (number: number) => bundleCommands['automation/result/read'].run(root, { automation: id, number }, context);
  const choose = (choice: 'urgent' | 'list' | 'history') => bundleCommands['automation/result/set'].run(root, { automation: id, choice }, context);
  const { hash } = read();

  // Nothing to read: a summary alone, a trial and a failure stay in the history.
  for (const [outcome, mode] of [[{}, 'live'], [{ report: 'Body', notify: true }, 'trial'],
    [{ state: 'failed', kind: 'program_failed', report: 'Body', notify: true }, 'live']] as const) {
    assert.equal(delivery(await settle(id, outcome, mode)), null);
  }
  assert.deepEqual(read().results, { choice: 'urgent', unread: 0, latest: null });

  const report = await settle(id, { report: 'Body' });
  assert.equal(delivery(report), 'list');
  assert.deepEqual([read().results.unread, read().results.latest?.run], [1, report]);

  const first = await settle(id, { notify: true }), second = await settle(id, { notify: true });
  assert.equal(delivery(first), 'urgent');
  assert.deepEqual([read().results.unread, read().results.latest?.run], [3, second]);
  assert.deepEqual((await notified()).filter(item => item.includes('automationRun')), [url(first)]);
  await open(second);
  assert.equal(read().results.unread, 0);
  assert.deepEqual((await notified()).filter(item => item.includes('automationRun')), []);
  await open(report);
  assert.equal(read().results.unread, 0, 'opening an older result does not make a newer one unread');

  await choose('list');
  await settle(id, { notify: true });
  assert.equal(read().results.unread, 1);
  assert.deepEqual((await notified()).filter(item => item.includes('automationRun')), []);
  await choose('history');
  assert.deepEqual([read().results.unread, read().results.latest], [0, null]);
  await choose('urgent');
  assert.equal(read().results.unread, 0, 'results that came while kept off the list are not news');
  assert.equal(read().hash, hash, 'reading and choosing do not disturb an edit in progress');

  // A task that was only created has no work under way that would end in a review, so the run still tells its own result.
  const at = '2026-01-08T13:00:00Z';
  const number = await write(db => admit(db, root, readBundleAutomation(db, id), 'created-only', at).number);
  const made = withControlWrite(root, tx => ControlTaskCommands.createAutomationTask(tx, { project, title: 'To review', awaitReview: true,
    origin: { automationId: id, revision: 1, runNumber: number, digest: read().latest.digest, name: 'Synthetic results' } }));
  await write(db => settleBundleRun(db, root, readBundleAutomation(db, id), number, when(at), { state: 'done', notify: true }));
  assert.equal(delivery(number), 'urgent');
  assert.deepEqual(read().results.latest?.tasks, [{ id: made.id, title: 'To review', state: 'todo' }]);
});

test('the list says the workspace has used up its AI calls for the day, also to a reader who asks only for what changed', async t => {
  const { root, write } = await fixture(t);
  const journal = keepControlChanges(root);
  t.after(journal.close);
  const context = { actor: human, caller: () => human };
  const list = (cursor?: string) => automationProgramListResultSchema.parse(bundleCommands['automation/list'].run(root, { cursor }, context));
  const at = new Date(), day = (time: Date) => automationLocalDay(savedTimeZone(root), time);
  const call = (from: number, to: number) => write(db => {
    const add = db.prepare(`INSERT INTO automation_operations(id,ordinal,name,at,local_day,workspace_day,outcome,call_id)
      VALUES (?,1,'agent.run',?,?,?,'done',?)`);
    for (let n = from; n <= to; n++) add.run(`call-${n}`, at.toISOString(), day(at), day(at), `call-${n}`);
  });
  await call(1, 199);
  const before = list();
  assert.equal(before.aiLimit, null);
  await call(200, 200);
  const { aiLimit } = list(before.cursor);
  assert.equal(aiLimit?.calls, 200);
  assert.equal(day(when(aiLimit!.until)) > day(at), true);
});

test('the daily run limit of an automation that names no time zone counts the days of the setting', async t => {
  const { root, project, write } = await fixture(t);
  const prepared = prepareAutomationVersion(root, [{ path: 'main.ts', source: `
    export const config = { on: { event: 'signal' }, limits: { perDay: 1 } };
    /** Record a synthetic result. */
    export function run() { return { summary: 'Recorded' }; }
  ` }]);
  const settings = createPersonSettings(root);
  const refusedAfterMidnightInTokyo = async (timezone: string) => {
    await settings.save({ timezone }, null);
    return write(db => {
      const a = createBundleAutomation(db, project, timezone, prepared, human, '2025-12-31T00:00:00Z', 'Synthetic setup').automation;
      const run = admit(db, root, a, 'first', '2026-01-08T14:00:00Z');
      db.prepare('UPDATE automation_runs SET run_started_at=? WHERE automation_id=? AND number=?')
        .run('2026-01-08T14:00:00.000Z', a.uuid, run.number);
      return bundleLimit(db, a, runnableConfig(root, prepared.config), when('2026-01-08T16:00:00Z'))?.kind;
    });
  };
  assert.equal(await refusedAfterMidnightInTokyo('UTC'), 'daily_limit');
  assert.equal(await refusedAfterMidnightInTokyo('Asia/Tokyo'), undefined);
});

test('a task created from a follow-up on a result is news of the automation and listed with that result, to a reader of the task\'s project', async t => {
  const w = callerWorkspace(t), { root, project } = w;
  const prepared = prepareAutomationVersion(root, [{ path: 'main.ts', source: `
    export const config = { on: { event: 'signal' }, timezone: 'UTC', limits: { perDay: 5 } };
    /** Record a synthetic result. */
    export function run() { return { summary: 'Recorded' }; }
  ` }]);
  const [id, asked] = await bundleNowWrite(root, db => {
    const draft = createBundleAutomation(db, project, 'Synthetic digest', prepared, human, '2025-12-31T00:00:00Z', 'Synthetic setup').automation;
    const automation = bundleLifecycle(db, root, draft, { kind: 'enabled' }, 'Synthetic setup', human, now);
    return [draft.id, ...['2026-01-08T12:01:00Z', '2026-01-08T12:02:00Z'].map(at => {
      const { number } = admit(db, root, automation, at, at);
      settleBundleRun(db, root, automation, number, when(at), { state: 'done', report: 'Body' });
      return number;
    })] as const;
  });
  const context = { actor: human, caller: () => human };
  const results = (reader: Parameters<typeof bundleCommands['automation/run/list']['run']>[2] = context) => automationProgramRunsViewSchema.parse(
    bundleCommands['automation/run/list'].run(root, { automation: id }, reader)).runs.map(run => [run.number, run.tasks]);
  const say = async (title: string, about: { automation: string; automationRun?: number }, parentId = project) => {
    const { conversation, requestId } = w.screenRun({ words: title, session: null, running: false, about });
    const commands = new ControlTaskCommands(root, { kind: 'main', provider: 'screen', conversationId: conversation, message: requestId });
    return (await commands.create({ parentId, userRequested: true, tasks: [{ title }] })).tasks[0]!;
  };
  const journal = keepControlChanges(root);
  t.after(journal.close);
  const list = (cursor?: string) => automationProgramListResultSchema.parse(bundleCommands['automation/list'].run(root, { cursor }, context));
  const { cursor } = list();
  await say('Change its hour', { automation: id });
  assert.deepEqual(list(cursor).automations, []);
  const followed = await say('Look into it', { automation: id, automationRun: asked });
  assert.deepEqual(list(cursor).automations.map(automation => automation.id), [id]);
  const own = { id: followed.id, title: 'Look into it', state: 'todo' };
  assert.deepEqual(results(), [[asked + 1, []], [asked, [own]]]);

  const other = (await new ControlTaskCommands(root, human).create({ kind: 'project', color: '#39659b', parentId: null, userRequested: null, tasks: [{ title: 'Other project' }] })).tasks[0]!;
  const elsewhere = await say('Tell the other project', { automation: id, automationRun: asked }, other.id);
  const placement = await assignResponsible(root, followed, 'claude');
  const scoped = { actor: { kind: 'placement', placementId: placement.id } as const,
    caller: () => ({ kind: 'run', runId: 'R1', role: 'owner', responsible: true, taskId: followed.id, placementId: placement.id } as const) };
  assert.deepEqual(results().at(-1), [asked, [own, { id: elsewhere.id, title: 'Tell the other project', state: 'todo' }]]);
  assert.deepEqual(results(scoped).at(-1), [asked, [own]]);
});

test('a run speaks through one record of its task, the same in its row and on its page, and a result sent back gives way to what came after', async t => {
  const flow = await taskFlow(t), { root, project } = flow;
  const prepared = prepareAutomationVersion(root, [{ path: 'main.ts', source: `
    export const config = { on: { event: 'signal' }, timezone: 'UTC', limits: { perDay: 5 } };
    /** Hand on synthetic work. */
    export function run() {}
  ` }]);
  const at = '2026-01-08T12:00:00Z';
  const [automation, number] = await bundleNowWrite(root, db => {
    const draft = createBundleAutomation(db, project, 'Hand on', prepared, human, '2025-12-31T00:00:00Z', 'Synthetic setup').automation;
    const a = bundleLifecycle(db, root, draft, { kind: 'enabled' }, 'Synthetic setup', human, now);
    return [a, admit(db, root, a, at, at).number] as const;
  });
  const { id } = withControlWrite(root, tx => ControlTaskCommands.createAutomationTask(tx, { project, title: 'Synthetic work', awaitReview: true,
    origin: { automationId: automation.id, revision: 1, runNumber: number, digest: automation.latest, name: automation.name } }));
  await bundleNowWrite(root, db => settleBundleRun(db, root, automation, number, when(at), { state: 'done' }));
  await flow.commands.update({ id, values: DECIDE, expectedTaskHash: (await flow.get(id)).hash });
  const context = { actor: human, caller: () => human };
  /** What the page of the run says of the task, and what its row says once the task waits or is over. */
  const said = () => {
    const [task] = automationRunWorkSchema.parse(bundleCommands['automation/run/work'].run(root, { automation: automation.id, number }, context)).tasks;
    const [row] = automationRunResultsViewSchema.parse(bundleCommands['automation/run/results'].run(root, { automation: automation.id, run: number, timezone: 'UTC' }, context)).days[0]!.rows;
    assert.deepEqual([task!.id, task!.made], [id, []]);
    return [task!.words && [task!.words.as, task!.words.title], row!.reported];
  };
  const note = async (title: string) => {
    const expectedTaskHash = (await flow.get(id)).hash;
    withControlWrite(root, tx => comment(tx, { actor: human, runId: null, taskId: id, opId: title, expectedTaskHash, title }));
  };
  assert.deepEqual(said(), [null, null]);
  const seat = await flow.work({ id, placementId: (await assignResponsible(root, await flow.get(id), 'fake')).id });
  await note('Halfway');
  assert.deepEqual(said(), [['progress', 'Halfway'], null]);
  const question = await flow.ask(seat, 'user');
  assert.deepEqual(said(), [['question', 'Which way?'], 'Which way?']);
  await flow.withdraw(seat, question);
  assert.deepEqual(said(), [['progress', 'Halfway'], null], 'a question no longer asked is not what the task says');
  await flow.report(seat, 'done');
  assert.equal(await flow.state(id), 'waiting');
  await note('One more remark');
  assert.deepEqual(said(), [['result', 'done report'], 'done report'], 'a remark on a result does not stand in for it');
  flow.end(seat);
  await flow.work(seat);
  await note('Doing it over');
  assert.deepEqual(said(), [['progress', 'Doing it over'], null]);
});

test('a day of many runs is a row for each thing they came to, and what came of a run is never folded into the rest', async t => {
  const { root, project, write } = await fixture(t);
  const prepared = prepareAutomationVersion(root, [{ path: 'main.ts', source: `
    export const config = { on: { event: 'schedule', where: { cron: '*/10 * * * *' } }, timezone: 'UTC', limits: { perDay: 200 } };
    /** Watch a synthetic service. */
    export function run() {}
  ` }]);
  const automation = await write(db => {
    const draft = createBundleAutomation(db, project, 'Watch', prepared, human, '2025-12-31T00:00:00Z', 'Synthetic setup').automation;
    const a = bundleLifecycle(db, root, draft, { kind: 'enabled' }, 'Synthetic setup', human, when('2026-01-07T00:00:00Z'));
    const run = (at: string, end: Parameters<typeof settleBundleRun>[5], mode: 'live' | 'trial' = 'live') => {
      const { number } = enqueueBundleRun(db, root, a, a.latest, { kind: 'schedule', ref: at + mode, at, manual: false, scheduledAt: at }, mode, when(at));
      settleBundleRun(db, root, a, number, when(at), end);
      return number;
    };
    const day = (date: string, hours: number) => {
      for (let hour = 0; hour < hours; hour++) run(`${date}T${String(hour).padStart(2, '0')}:00:00.000Z`, { state: 'done', summary: `All ${hour} checks passed` });
    };
    day('2026-01-07', 10);
    day('2026-01-08', 10);
    run('2026-01-08T10:00:00.000Z', { state: 'done', summary: 'Stopped for 3 minutes', report: 'What happened' });
    run('2026-01-08T10:10:00.000Z', { state: 'done', summary: 'Stopped for 5 minutes', report: 'What happened' });
    run('2026-01-08T10:20:00.000Z', { state: 'failed', failedPhase: 'run', reason: 'No answer', error: { code: null, message: 'No answer', file: null, line: null } });
    run('2026-01-08T10:30:00.000Z', { state: 'done', summary: 'All 1 checks passed' });
    run('2026-01-08T10:40:00.000Z', { state: 'failed', failedPhase: 'run', reason: 'No answer', error: { code: null, message: 'No answer', file: null, line: null } });
    for (const minute of ['50', '51', '52']) run(`2026-01-08T10:${minute}:00.000Z`, { state: 'skipped', kind: 'daily_limit', reason: 'Daily limit' });
    run('2026-01-08T10:55:00.000Z', { state: 'done', summary: 'All 2 checks passed' }, 'trial');
    return a;
  });
  const context = { actor: human, caller: () => human };
  const read = (input: { show?: 'all' | 'result' | 'failed'; days?: number; cursor?: string } = {}) => automationRunResultsViewSchema.parse(
    bundleCommands['automation/run/results'].run(root, { automation: automation.id, timezone: 'UTC', ...input }, context));
  const first = read({ days: 1 });
  assert.deepEqual(first.days.map(({ day, rows }) => [day, rows.map(row => [row.outcome, row.run.mode, row.count, row.run.recoveredAt !== null])]), [['2026-01-08', [
    ['quiet', 'trial', 1, false], ['skipped', 'live', 3, false], ['failed', 'live', 1, false], ['quiet', 'live', 11, false],
    ['failed', 'live', 1, true], ['result', 'live', 1, false], ['result', 'live', 1, false]]]]);
  assert.deepEqual(first.counts, { all: 29, result: 2, failed: 2 });
  assert.deepEqual(read({ cursor: first.nextCursor! }).days.map(({ day, rows }) => [day, rows.map(row => row.runs.length)]), [['2026-01-07', [10]]]);
  assert.deepEqual(read({ show: 'result' }).days.flatMap(day => day.rows.map(row => row.run.summary)), ['Stopped for 5 minutes', 'Stopped for 3 minutes']);

  const failed = first.days[0]!.rows.find(row => row.outcome === 'failed' && row.run.recoveredAt === null)!.run.number;
  const madeBy = (runNumber: number) => withControlWrite(root, tx => ControlTaskCommands.createAutomationTask(tx, { project, title: 'Made by a run', awaitReview: false,
    origin: { automationId: automation.id, revision: automation.revision, runNumber, digest: automation.latest, name: automation.name } }));
  madeBy(failed);
  const calendar = await write(db => bundleCalendar(db, root, { automation, scope: null, timezone: 'UTC', now: when('2026-01-08T11:00:00Z'),
    start: '2026-01-07T00:00:00Z', end: '2026-01-10T00:00:00Z' }));
  assert.deepEqual(calendar.busyDays.map(row => [row.day, row.count, row.failed, row.unresolved]),
    [['2026-01-08', 15, 2, 1], ['2026-01-07', 10, 0, 0], ['2026-01-09', 0, 0, 0]]);
  assert.deepEqual(calendar.entries.map(entry => [entry.at.slice(11, 16), entry.outcome, entry.run?.recoveredAt != null]),
    [['10:00', 'result', false], ['10:10', 'result', false], ['10:20', 'failed', true], ['10:40', 'failed', false]]);
  assert.equal(calendar.entries.at(-1)!.text, 'No answer', 'a failure is told by why it failed, not by the task it made first');
  const recent = () => write(db => recentMarks(db, bundleRunScope(null))(automation, 'UTC'));
  assert.deepEqual(await recent(), { by: 'day', marks: ['quiet', 'failed'], running: false, asked: [] });
  madeBy(1);
  assert.deepEqual((await recent()).marks, ['result', 'failed'], 'one run that came to something speaks for its day');
});

test('days in a row that came to the same one thing share a row, which any of its runs leads back to', async t => {
  const { root, project, write } = await fixture(t);
  const prepared = prepareAutomationVersion(root, [{ path: 'main.ts', source: `
    export const config = { on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone: 'UTC', limits: { perDay: 20 } };
    /** Check a synthetic service once a day. */
    export function run() {}
  ` }]);
  const automation = await write(db => {
    const draft = createBundleAutomation(db, project, 'Daily check', prepared, human, '2025-12-31T00:00:00Z', 'Synthetic setup').automation;
    const a = bundleLifecycle(db, root, draft, { kind: 'enabled' }, 'Synthetic setup', human, when('2026-01-01T00:00:00Z'));
    const run = (date: string, hour: string, summary: string, byHand = false) => {
      const at = `${date}T${hour}:00:00.000Z`;
      const { number } = enqueueBundleRun(db, root, a, a.latest, { kind: 'schedule', ref: at, at, manual: byHand, scheduledAt: at }, 'live', when(at), undefined, null, byHand ? { kind: 'user' } : null);
      settleBundleRun(db, root, a, number, when(at), { state: 'done', summary });
    };
    // Saturday and Sunday, Monday to Wednesday, and after a day without a run Friday, once more by hand.
    for (const [date, count] of [['2026-01-03', 4], ['2026-01-04', 12], ['2026-01-05', 3], ['2026-01-06', 1204], ['2026-01-07', 5], ['2026-01-09', 5]] as const) {
      run(date, '09', `Checked ${count}`);
    }
    run('2026-01-09', '10', 'Checked 5', true);
    return a;
  });
  const context = { actor: human, caller: () => human };
  const read = (input: { days?: number; cursor?: string; run?: number } = {}) => automationRunResultsViewSchema.parse(
    bundleCommands['automation/run/results'].run(root, { automation: automation.id, timezone: 'UTC', ...input }, context));
  const sections = ({ days }: ReturnType<typeof read>) => days.map(({ day, from, rows }) => [day, from, rows.map(row => row.runs.map(([number]) => number))]);
  const all = [['2026-01-09', '2026-01-09', [[7], [6]]], ['2026-01-07', '2026-01-05', [[5, 4, 3]]], ['2026-01-04', '2026-01-03', [[2, 1]]]];
  assert.deepEqual(sections(read()), all);
  assert.deepEqual(read().days.flatMap(day => day.rows.map(row => [row.alike, row.count])), [[true, 1], [true, 1], [false, 3], [false, 2]]);
  const first = read({ days: 1 });
  assert.deepEqual([sections(first), sections(read({ cursor: first.nextCursor! }))], [all.slice(0, 1), all.slice(1)]);
  for (const number of [3, 4, 5]) assert.deepEqual(sections(read({ run: number })), [all[1]]);

  withControlWrite(root, tx => ControlTaskCommands.createAutomationTask(tx, { project, title: 'Look into it', awaitReview: false,
    origin: { automationId: automation.id, revision: automation.revision, runNumber: 5, digest: automation.latest, name: automation.name } }));
  const recent = await write(db => recentMarks(db, bundleRunScope(null))(automation, 'UTC'));
  assert.deepEqual([recent.by, recent.marks], ['run', ['quiet', 'quiet', 'quiet', 'quiet', 'result', 'quiet', 'quiet']], 'only the run that made a task has the mark of a result');
});
