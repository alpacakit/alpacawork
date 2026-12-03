import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runSummarySchema } from '@alpacawork/contract/run-summary';
import { ControlStore, controlDatabasePath, touch } from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import { RUN_FILES, runFolder } from '@alpacawork/contract/run';
import { commandPath } from '@alpacawork/contract/command-path';
import { analysisAtViewSchema, analysisChecksViewSchema, analysisScopeFindingsViewSchema, analysisUsageViewSchema, analysisUnitValuesSchema, analysisChangesViewSchema, analysisFindingsViewSchema, analysisTraceViewSchema } from '@alpacawork/contract/analysis';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { inertFixtureLaunch } from './helpers/agent-stub.ts';
import { copyWorkspace, createOriginal, profiles, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';

const instant = (second: number) => new Date(Date.UTC(2026, 8, 25, 0, 0, second)).toISOString();

/** One Run of the task gets times, a step journal with its output, and its conditions; the others stay as they are. */
function prepare(root: string, { command = 'pnpm test', end = 60, input = 25 } = {}) {
  const db = new DatabaseSync(controlDatabasePath(root));
  let run: string, task: string, top: string;
  try {
    const row = db.prepare("SELECT id, json_extract(record,'$.task') AS task FROM runs WHERE json_extract(record,'$.task') IS NOT NULL ORDER BY id LIMIT 1").get()!;
    run = 'R' + String(row.id); task = String(row.task);
    const record = JSON.parse(String(db.prepare('SELECT record FROM runs WHERE id=?').get(row.id)!.record));
    Object.assign(record, { state: 'succeeded', reason: null, created_at: instant(0), started_at: instant(1), ended_at: instant(end),
      launch: inertFixtureLaunch('codex', { model: 'example', effort: 'high' }), pids: { agent: 1001, manager: 2001 } });
    record.usage = { includesEarlier: false, conversation: null, run: { input, cacheRead: 75, cacheWrite: 0, output: 5 } };
    db.prepare('UPDATE runs SET record=? WHERE id=?').run(JSON.stringify(record), row.id);
    db.prepare('INSERT INTO run_usage_observations(run_no,evidence) VALUES(?,?)').run(row.id, JSON.stringify({
      observations: [{ unit: 'call', id: 'fixture-call', parentId: null, time: null,
        counters: record.usage.run, final: true, scope: 'run', reason: 'missing_time', stepIds: ['call'] }],
      issues: [],
    }));
    // The top-level Task above it, and a question to the user on each of the two, open while the Run works.
    top = task;
    for (;;) {
      const up = db.prepare("SELECT p.external_id AS id, p.kind FROM tasks t JOIN tasks p ON p.id=t.parent_id WHERE t.external_id=?").get(top)!;
      if (up.kind !== 'task') break;
      top = String(up.id);
    }
    const insert = db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) SELECT ?,t.id,coalesce((SELECT max(ordinal) FROM task_log WHERE task_id=t.id),-1)+1,? FROM tasks t WHERE t.external_id=?');
    insert.run('timeline-doing', JSON.stringify({ id: 'timeline-doing', kind: 'linked', at: instant(2), title: null, description: null,
      actor: { kind: 'human' }, fromState: 'todo', toState: 'doing' }), top);
    for (const [n, owner] of [...new Set([top, task])].entries()) {
      const question = `timeline-question-${n}`, answer = `timeline-answer-${n}`;
      insert.run(question, JSON.stringify({ id: question, kind: 'asked', at: instant(5 + n), askedTo: null, title: 'Synthetic question',
        description: 'A fixture question', decide: [{ decide_question: 'Take the result?', decide_kind: n ? 'choose' : 'accept' }],
        actor: { kind: 'placement', placementId: 'fixture-placement' }, fromState: null, toState: null }), owner);
      insert.run(answer, JSON.stringify({ id: answer, kind: 'answered', at: instant(50 + n * 10), questionId: question, title: null,
        description: null, actor: { kind: 'human' }, fromState: null, toState: null }), owner);
      db.prepare('INSERT INTO task_log_question(log_id,question_log_id) VALUES(?,?)').run(answer, question);
      db.prepare('INSERT INTO log_texts(log_id,text) VALUES(?,?)').run(answer, 'A fixture answer');
    }
  } finally { db.close(); }
  const folder = runFolder(root, run);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, RUN_FILES.stdout), [
    { type: 'item.started', item: { id: 'call', type: 'command_execution', command, status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'call', type: 'command_execution', command, status: 'completed', exitCode: 0, aggregatedOutput: 'ok' } },
  ].map(line => JSON.stringify(line)).join('\n') + '\n');
  writeFileSync(join(folder, RUN_FILES.steps), [
    { event: 'start', line: 0, id: 'call', at: instant(10), source: 'reported', fingerprint: { line: command, bodyDigest: null }, parentId: null },
  ].map(line => JSON.stringify(line)).join('\n') + '\n');
  writeFileSync(join(folder, RUN_FILES.conditions), JSON.stringify({ v: 1, observedAt: instant(1), version: '0.0.0', release: null, source: null,
    cwd: { path: '/fictional', commit: null }, skills: [], instructions: [] }));
  writeFileSync(join(root, '.alpacawork', 'analysis-tally-since'), instant(0));
  return { run, task, top: top! };
}

test('analysis trace, findings and at answer one task\'s timeline over HTTP in their contract shapes', { timeout: 30_000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), 'analysis-timeline-'));
  const root = join(temp, 'workspace');
  let original: string | undefined, rootCreated = false;
  try {
    original = createOriginal({ ...profiles.small, seed: 'analysis-timeline' }, join(temp, 'cache')).root;
    copyWorkspace(original, root);
    rootCreated = true;
    const { run, task, top } = prepare(root);
    const app = await startServer(root, 0);
    try {
      const summaryUrl = new URL(commandPath('run/summary'), app.url);
      summaryUrl.searchParams.set('run', run);
      const getSummary = async () => {
        const response = await fetch(summaryUrl);
        assert.equal(response.status, 200);
        return runSummarySchema.parse(await response.json());
      };
      let summary = await getSummary();
      for (let i = 0; summary.state === 'pending' && i < 100; i++) {
        await delay(30);
        summary = await getSummary();
      }
      assert.equal(summary.state, 'complete');
      assert.deepEqual(summary.outputs, { chars: 2, largest: [{ step: 0, chars: 2 }] });
      assert.deepEqual(summary.tests.map(({ step, state, commit }) => [step, state, commit]), [[0, 'done', null]]);
      const read = async (verb: string, params: Record<string, string>, status = 200) => {
        const url = new URL(commandPath('analysis/' + verb), app.url);
        url.search = new URLSearchParams(params).toString();
        const response = await fetch(url), data = await response.json();
        assert.equal(response.status, status, JSON.stringify(data));
        return data;
      };
      // The output shows the step ended, but the journal has no end yet: its time is unknown, and it is not running.
      const before = analysisTraceViewSchema.parse(await read('trace', { task, timeZone: 'UTC', limit: '1' }));
      assert.ok(before.coverage.steps.unknown.find(item => item.reason === 'missing-step-times')?.runs.includes(run));
      assert.equal(before.breakdown.toolMs, null);
      assert.deepEqual(analysisAtViewSchema.parse(await read('at', { task, at: instant(20) })).runs.map(item => item.current), [[]]);
      // The end is written: the records' version changes and a cursor of the earlier version is refused.
      appendFileSync(join(runFolder(root, run), RUN_FILES.steps),
        JSON.stringify({ event: 'end', line: 0, id: 'call', at: instant(40), source: 'reported', state: 'done', output: null }) + '\n');
      const trace = analysisTraceViewSchema.parse(await read('trace', { task, timeZone: 'UTC' }));
      assert.notEqual(trace.head.version, before.head.version);
      await read('trace', { task, timeZone: 'UTC', limit: '1', cursor: before.cursor! }, 400);
      assert.ok(trace.coverage.steps.known.includes(run));
      assert.ok(trace.coverage.summaries.known.includes(run));
      assert.deepEqual(trace.marks.filter(mark => mark.kind === 'test').map(mark => [mark.run, mark.step, mark.atSource]),
        [[run, 0, 'step']]);
      const step = trace.spans.find(span => span.kind === 'step');
      assert.deepEqual(step && [step.run, step.step, step.from, step.to], [run, 0, instant(10), instant(40)]);
      assert.equal(trace.breakdown.categories.reduce((sum, part) => sum + part.ms, 0), trace.breakdown.wall);
      assert.equal(trace.url, `/?task=${task}&tab=analysis`);
      // Pages follow one another in time order and together hold every span and mark once.
      const ids: string[] = [];
      let cursor: string | null = null, pages = 0;
      do {
        const page = analysisTraceViewSchema.parse(await read('trace', { task, limit: '2', ...cursor ? { cursor } : {} }));
        ids.push(...page.spans.map(span => span.id), ...page.marks.map(mark => mark.id));
        cursor = page.cursor; pages++;
      } while (cursor && pages < 100);
      assert.equal(new Set(ids).size, trace.total);
      await read('trace', { task, cursor: 'xxxxxxxxxxxx.yyyyyyyyyyyy.2' }, 400);
      // A cursor holds to one version of the records, and a page past the end is refused.
      const first = analysisTraceViewSchema.parse(await read('trace', { task, limit: '1' }));
      const [selector, , offset] = first.cursor!.split('.');
      await read('trace', { task, limit: '1', cursor: `${selector}.zzzzzzzzzzzz.${offset}` }, 400);
      await read('trace', { task, limit: '1', cursor: `${selector}.${first.head.version}.${first.total + 1}` }, 400);
      // A period is resolved, then checked; a record at its start is kept.
      await read('trace', { task, from: '2100-01-01T00:00:00Z' }, 400);
      const mark = trace.marks[0]!;
      const atStart = analysisTraceViewSchema.parse(await read('trace', { task, from: mark.at, kinds: mark.kind }));
      assert.ok(atStart.marks.some(item => item.id === mark.id));

      const workspaceFindings = analysisScopeFindingsViewSchema.parse(await read('findings',
        { from: '2026-09-25', to: '2026-09-25', timeZone: 'UTC', rules: 'context-heavy', threshold: 'context-heavy=100' }));
      assert.deepEqual(workspaceFindings.findings.map(item => [item.rule, item.task, item.count]), [['context-heavy', task, 1]]);
      await read('findings', { rules: 'long-wait' }, 400);
      const range = { from: '2026-09-25', to: '2026-09-25', timeZone: 'UTC' };
      const request = analysisUsageViewSchema.parse(await read('usage', { ...range, by: 'request' }));
      const measured = request.breakdown!.rows.find(row => row.context?.measuredCalls);
      assert.deepEqual(measured?.context, { calls: 1, measuredCalls: 1, tokens: 100, meanTokens: 100, observedRuns: 1 });
      assert.equal(measured?.attribution, 'assigned');
      assert.ok(measured?.request);
      const content = analysisUsageViewSchema.parse(await read('usage', { ...range, by: 'content' }));
      const testWork = content.breakdown!.rows.find(row => row.key === 'test');
      assert.equal(testWork?.counts.runMs, 30_000);
      assert.deepEqual(testWork?.counts.tokens, { input: 25, cache: 75, output: 5 });

      const findings = analysisFindingsViewSchema.parse(await read('findings', { task, threshold: 'queue-wait=0.001' }));
      assert.equal(findings.rules.set, 'experimental');
      for (const finding of findings.findings) assert.ok(finding.url.includes(`finding=${encodeURIComponent(finding.id)}`));
      await read('findings', { task, threshold: 'rework=1' }, 400);

      const at = analysisAtViewSchema.parse(await read('at', { task, at: instant(20) }));
      assert.deepEqual(at.runs.map(item => [item.run, item.current.map(current => current.step)]), [[run, [0]]]);
      // The values then are the ones task values --at reads for the same instant.
      const valuesUrl = new URL(commandPath('task/values'), app.url);
      valuesUrl.search = new URLSearchParams({ task, at: instant(20) }).toString();
      const then = await (await fetch(valuesUrl)).json();
      assert.deepEqual([at.values, at.valuesReason], [then.values, then.reason ?? null]);
      await read('at', { task: 'T999999', at: instant(20) }, 404);

      // The trace's waits are the counts' waits: for a top-level task, the same numbers whatever the scope.
      const counted = analysisUnitValuesSchema.parse(await read('task', { task: top, timeZone: 'UTC' }));
      assert.ok(counted.time.review > 0 && counted.waits.away + counted.waits.otherTasks + counted.waits.thisTask > 0);
      for (const scope of ['self', 'subtree']) {
        const traced = analysisTraceViewSchema.parse(await read('trace', { task: top, scope, limit: '1' }));
        assert.deepEqual([traced.time, traced.waits], [{ review: counted.time.review, answer: counted.time.answer }, counted.waits], scope);
      }

      const changes = analysisChangesViewSchema.parse(await read('changes', { period: 'all', timeZone: 'UTC', limit: '1' }));
      assert.ok(changes.runs.recorded >= 1 && changes.runs.launched >= changes.runs.recorded);
      assert.equal(changes.cursor === null, changes.total <= 1);
    } finally { await app.close(); }
  } finally {
    if (original) {
      if (rootCreated) removeWorkspace(root);
      removeWorkspace(original);
    }
    rmSync(temp, { recursive: true, force: true });
  }
});

test('workspace work reads keep large Run step times and reuse ended evidence until it changes', { timeout: 30_000 }, async t => {
  const temp = mkdtempSync(join(tmpdir(), 'analysis-large-run-')), root = join(temp, 'workspace');
  const original = createOriginal({ ...profiles.small, seed: 'analysis-large-run' }, join(temp, 'cache')).root;
  copyWorkspace(original, root);
  try {
    const { run, task } = prepare(root, { command: 'cat notes.txt', end: 620, input: 20_000_000 });
    const folder = runFolder(root, run);
    truncateSync(join(folder, RUN_FILES.stdout), 128 * 1024 * 1024 + 1);
    // Keep this Run outside the background tally so only the test changes its files.
    writeFileSync(join(root, '.alpacawork', 'analysis-tally-since'), instant(621));
    let usageReads = 0;
    const usageEvidence = RunStore.prototype.usageEvidence;
    t.mock.method(RunStore.prototype, 'usageEvidence', function (this: RunStore, id: string) {
      if (id === run) usageReads++;
      return usageEvidence.call(this, id);
    });
    const app = await startServer(root, 0);
    try {
      const read = async (verb: string, extra: Record<string, string>) => {
        const url = new URL(commandPath('analysis/' + verb), app.url);
        const dates = extra.task ? {} : { from: '2026-09-25', to: '2026-09-25' };
        url.search = new URLSearchParams({ ...dates, timeZone: 'UTC', ...extra }).toString();
        const response = await fetch(url), data = await response.json();
        assert.equal(response.status, 200, JSON.stringify(data));
        return data;
      };
      const findings = async () => analysisScopeFindingsViewSchema.parse(await read('findings', { rules: 'read-heavy' }));
      const content = async () => analysisUsageViewSchema.parse(await read('usage', { by: 'content' }));
      const request = async () => analysisUsageViewSchema.parse(await read('usage', { by: 'request' }));
      assert.equal((await findings()).total, 0);
      const afterFirst = usageReads;
      assert.ok(afterFirst > 0);
      assert.equal((await findings()).total, 0);
      assert.equal(usageReads, afterFirst);
      appendFileSync(join(folder, RUN_FILES.steps),
        JSON.stringify({ event: 'end', line: 0, id: 'call', at: instant(610), source: 'reported', state: 'done', output: null }) + '\n');
      assert.deepEqual((await findings()).findings.map(row => [row.rule, row.task, row.durationMs]), [['read-heavy', task, 600_000]]);
      const afterJournal = usageReads;
      assert.ok(afterJournal > afterFirst);
      const reading = (await content()).breakdown!.rows.find(row => row.key === 'read');
      assert.deepEqual([reading?.counts.runMs, reading?.diagnosis], [600_000, 'read-heavy']);
      assert.equal((await request()).breakdown!.rows.find(row => row.context?.measuredCalls)?.diagnosis, 'context-heavy');
      assert.equal(usageReads, afterJournal);
      const individual = analysisFindingsViewSchema.parse(await read('findings', { task, rules: 'read-heavy' }));
      assert.deepEqual(individual.findings.map(row => [row.rule, row.durationMs]), [['read-heavy', 600_000]]);
      const beforeChange = usageReads, store = new ControlStore(root);
      try {
        store.write(db => {
          db.prepare("UPDATE run_usage_observations SET evidence=json_set(evidence,'$.observations[0].counters.input',25) WHERE run_no=?")
            .run(Number(run.slice(1)));
          touch(db, { kind: 'run', id: run });
        });
      } finally { store.close(); }
      assert.equal((await request()).breakdown!.rows.find(row => row.context?.measuredCalls)?.diagnosis, null);
      assert.ok(usageReads > beforeChange);
      const updated = analysisScopeFindingsViewSchema.parse(await read('findings', { rules: 'context-heavy' }));
      assert.equal(updated.total, 0);
    } finally { await app.close(); }
  } finally {
    removeWorkspace(root);
    removeWorkspace(original);
    rmSync(temp, { force: true, recursive: true });
  }
});

test('a child project sees historical wording and the marks of a globally selected check', { timeout: 30_000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), 'analysis-inherited-check-')), root = join(temp, 'workspace');
  const original = createOriginal({ ...profiles.small, seed: 'analysis-inherited-check' }, join(temp, 'cache')).root;
  copyWorkspace(original, root);
  try {
    const commands = new ControlTaskCommands(root, { kind: 'human' });
    const db = new DatabaseSync(controlDatabasePath(root), { enableForeignKeyConstraints: true });
    let project: string, area: string, child: string;
    try {
      project = String(db.prepare("SELECT external_id FROM tasks WHERE kind='project' AND parent_id IS NULL").get()!.external_id);
      area = (await commands.create({ kind: 'project', parentId: project, color: '#39659b', userRequested: false,
        tasks: [{ title: 'Nested project' }] })).tasks[0]!.id;
      child = (await commands.create({ parentId: area, userRequested: true, tasks: [{ title: 'Uses the inherited check' }] })).tasks[0]!.id;
      db.prepare('UPDATE tasks SET created_at=? WHERE external_id=?').run(instant(0), child);
      const check = { path: 'Quality', text: 'Review the result', when: 'When reporting a result', pass: 'Reviewed', how: 'self', from: [] };
      const insert = db.prepare('INSERT INTO check_catalog_events(project_task_id,entry,kind,definition,at,actor) SELECT id,?,?,?,?,? FROM tasks WHERE external_id=?');
      const registered = instant(1 - 4 * 86_400);
      insert.run('K1', 'added', JSON.stringify(check), registered, JSON.stringify({ kind: 'human' }), project);
      insert.run('K2', 'added', JSON.stringify({ ...check, text: 'Review the unused result' }), registered, JSON.stringify({ kind: 'human' }), project);
      const global = { ...check, text: 'Verify the global result' };
      const recordGlobal = db.prepare(`INSERT INTO check_catalog_events(project_task_id,entry,kind,definition,at,actor)
        VALUES(NULL,'K3',?,?,?,?)`);
      const revision = Number(recordGlobal.run('added', JSON.stringify(global), instant(1), JSON.stringify({ kind: 'human' })).lastInsertRowid);
      const select = db.prepare(`INSERT INTO checklist_events(task_id,item,kind,at,run_id,because,detail)
        SELECT id,?,'added',?,NULL,NULL,? FROM tasks WHERE external_id=?`);
      select.run(1, instant(3),
        JSON.stringify({ path: check.path, text: check.text, pass: check.pass, how: check.how,
          source: { kind: 'catalog', check: 'K1', project, revision: 1, catalogRevision: 1 } }), child);
      select.run(2, instant(3),
        JSON.stringify({ path: global.path, text: global.text, pass: global.pass, how: global.how,
          source: { kind: 'catalog', check: 'K3', project: null, revision, catalogRevision: revision, global: { check: 'K3', revision } } }), child);
      recordGlobal.run('changed', JSON.stringify({ ...global, text: 'Verify the updated global result' }), instant(4), JSON.stringify({ kind: 'human' }));
      for (const entry of ['K1', 'K2'])
        insert.run(entry, 'changed', JSON.stringify({ ...check, text: 'Review the updated result' }), instant(86_400), JSON.stringify({ kind: 'human' }), project);
    } finally { db.close(); }
    const app = await startServer(root, 0);
    try {
      const url = new URL(commandPath('analysis/checks'), app.url);
      const read = async (to: string) => {
        url.search = new URLSearchParams({ project: area!, from: '2026-09-25', to, timeZone: 'UTC' }).toString();
        const response = await fetch(url);
        assert.equal(response.status, 200);
        return analysisChecksViewSchema.parse(await response.json());
      };
      const checks = await read('2026-09-25');
      assert.deepEqual(checks.rows.map(row => [row.check, row.project, row.text, row.uses]),
        [['K1', project!, 'Review the result', 1], ['K3', null, 'Verify the updated global result', 1],
          ['K2', project!, 'Review the unused result', 0]]);
      assert.deepEqual(checks.changes.map(mark => [mark.check, mark.project, mark.kind]),
        [['K3', null, 'added'], ['K3', null, 'changed']]);
      const comparison = checks.rows[0]!.comparison;
      assert.equal(comparison?.at, instant(1 - 4 * 86_400));
      assert.equal(comparison?.after.tasks, 1);
      const later = (await read('2026-09-26')).rows.find(row => row.check === 'K1');
      assert.equal(later?.text, 'Review the updated result');
      assert.deepEqual(later?.comparison, comparison);
    } finally { await app.close(); }
  } finally {
    removeWorkspace(root);
    removeWorkspace(original);
    rmSync(temp, { force: true, recursive: true });
  }
});
