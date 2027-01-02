import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { ControlStore } from '@alpacawork/db';
import { RUN_FILES, runFolder, type RunConditions } from '@alpacawork/contract/run';
import { CHANGE_STATES, type ChangeDatesView, type ChangeResultsView, type SettingKind } from '@alpacawork/contract/change-results';
import { AnalysisReader } from '@alpacawork/backend/test-dist/analysis/reads.js';
import { measureChange, changeRecords } from '@alpacawork/backend/test-dist/analysis/change-results.js';
import { settingSources, type SettingRead } from '@alpacawork/backend/test-dist/analysis/change-result-sources.js';
import { TaskRepository } from '@alpacawork/backend/test-dist/control/task-store.js';
import { initialControlDocument } from '@alpacawork/raw';
import { initializeControlFixture, seedFixtureTask } from './helpers/control-fixture.ts';

const DAY = 86_400_000;
/** A day of November 2026, which every source test counts from day 30. */
const day = (n: number, hour = 0) => new Date(Date.UTC(2026, 10, n, hour)).toISOString();
const NOW = Date.parse(day(30));

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-change-result-sources-'));
  const project = initializeControlFixture(root);
  const store = new ControlStore(root, { busyTimeoutMs: 1_000 });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const db = store.connection;
  // The rows stand for what many writers made; their parents are not seeded.
  db.exec('PRAGMA foreign_keys=OFF');
  return { root, project, store, db };
}

const insert = (db: DatabaseSync, table: string, row: Record<string, SQLInputValue>) =>
  Number(db.prepare(`INSERT INTO ${table}(${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`)
    .run(...Object.values(row)).lastInsertRowid);
const uuidOf = (db: DatabaseSync, id: string) => String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(id)!.id);

/** A reading that counts every project. */
function reading(db: DatabaseSync, over: Partial<SettingRead> = {}): SettingRead {
  const every = { ids: new Set(db.prepare("SELECT external_id AS id FROM tasks WHERE kind='project'").all()
    .map(row => String(row.id))), global: true };
  return { db, nodes: new Map(), units: [], launches: [], counted: every, reaching: every, automationRuns: () => [],
    conditions: () => null, ...over };
}

/** One kind's changes and the cases placed around them, each case named by `name`. */
function counts(read: SettingRead, kind: SettingKind, name: (ref: any) => string = ref => ref.task) {
  const source = settingSources.find(each => each.kind === kind)!, opened = source.open(read);
  const records = opened.timelines.flatMap(timeline => changeRecords(source, timeline));
  const cases = [...opened.cases(new Map(opened.timelines.map(timeline => [timeline.target.id, [{ from: 0, to: NOW }]])))];
  const of = (target: string) => cases.filter(entry => entry.target === target);
  return {
    records, of,
    change(id: string) {
      const record = records.find(each => each.points.some(point => point.id === id))!;
      const measured = measureChange(record, of(record.timeline.target.id), NOW).confirm(run => !read.conditions(run));
      return { record, comparison: measured.comparison,
        placed: measured.placed.map(each => `${name(each.entry.ref)} ${each.side} ${each.bin}`).sort() };
    },
  };
}

function checkEvent(db: DatabaseSync, project: string | null, entry: string, kind: string, detail: unknown, at: string) {
  return insert(db, 'check_catalog_events', { project_task_id: project === null ? null : uuidOf(db, project), entry, kind,
    definition: JSON.stringify(detail), at, actor: '{"kind":"human"}' });
}
const definition = (pass: string, path = 'Quality') => ({ path, text: 'Build passes', when: 'Code', pass, how: 'self', from: [] });
function checkItem(db: DatabaseSync, task: string, item: number, at: string, verdict: 'ok' | 'ng' | null,
  source: { check: string; revision: number; global?: { check: string; revision: number } }) {
  const add = (kind: string, time: string, detail: unknown) => insert(db, 'checklist_events',
    { task_id: uuidOf(db, task), item, kind, at: time, run_id: null, because: null, detail: JSON.stringify(detail) });
  add('added', at, { text: 'Build passes', pass: 'Green', how: 'self', path: null,
    source: { kind: 'catalog', project: 'P1', catalogRevision: source.revision, ...source } });
  if (verdict) add(verdict, at, { version: 1, generation: 0, note: 'Checked' });
}

test('a global check change counts the items of the checks that follow it, and a move is no change', t => {
  const { root, project, db } = workspace(t);
  const task = seedFixtureTask(root, project, 'Checked work').id;
  const global = checkEvent(db, null, 'K1', 'added', definition('Green'), day(1));
  const follow = checkEvent(db, project, 'K2', 'followed', { global: 'K1', how: 'self' }, day(2));
  const own = checkEvent(db, project, 'K3', 'added', definition('Green'), day(2));
  const changed = checkEvent(db, null, 'K1', 'changed', definition('Green on every system'), day(20));
  const moved = checkEvent(db, project, 'K3', 'changed', definition('Green', 'Release'), day(22));
  checkItem(db, task, 1, day(15), 'ok', { check: 'K2', revision: follow, global: { check: 'K1', revision: global } });
  checkItem(db, task, 2, day(23), 'ng', { check: 'K2', revision: follow, global: { check: 'K1', revision: changed } });
  checkItem(db, task, 3, day(23), 'ok', { check: 'K3', revision: moved });

  const checks = counts(reading(db), 'check', ref => ref.item);
  assert.deepEqual(checks.change(`check:${changed}`).placed, ['C1 before counted', 'C2 after counted']);
  // The follower shows its own start alone: what it took from the global check is that check's change.
  assert.deepEqual(checks.records.filter(record => record.timeline.target.id === 'K2').map(record => record.id), [`check:${follow}`]);
  assert.deepEqual(checks.records.filter(record => record.timeline.target.id === 'K3').map(record => record.id), [`check:${own}`]);
  assert.deepEqual(checks.of('K3').map(entry => entry.version), [{ state: 'known', id: String(own) }]);
});

test('a policy change counts the tasks it reaches; a parent project\'s policy is its own change', t => {
  const { project, db } = workspace(t);
  const policy = (place: string, revision: number, at: string) => insert(db, 'policy_versions',
    { project: place, revision, text: `Policy ${place} ${revision}`, created_at: at });
  policy(project, 1, day(1));
  policy('P1', 1, day(1));
  const changed = policy(project, 2, day(20));
  const parent = policy('P1', 2, day(21));
  const unit = (id: string, requested: string, passed: boolean) => ({
    node: { id, project, requested: true, state: 'done' }, launches: [],
    outcome: { requestedAt: requested, acceptedAt: requested, passed },
  }) as unknown as SettingRead['units'][number];

  const policies = counts(reading(db, { units: [unit('T1', day(15), false), unit('T2', day(22), true)] }), 'policy');
  assert.deepEqual(policies.change(`policy:${changed}`).placed, ['T1 before counted', 'T2 after counted']);
  assert.deepEqual(policies.change(`policy:${parent}`).placed, ['T1 before counted', 'T2 after counted']);
});

function modelRequest(db: DatabaseSync, project: string, id: string, at: string,
  key: { work: string; check?: string }, candidates: { version: number | null; model: string; source?: string; named?: boolean }[],
  runs: string[], code: string | null) {
  const target = key.check ? { kind: 'check', project, check: key.check, folder: 'quality' } : null;
  insert(db, 'requests', { id, task_id: 'T1', placement_id: 'placed', placement_revision: 1, task_hash: 'hash', mode: 'new', body: '',
    purpose: 'instruction', author: '{"kind":"human"}', submitted_at: at, delivery_state: 'recorded_unconfirmed',
    model_pick: JSON.stringify({ project, key: { coordinator: false, work: key.work, target }, workVersion: null, rootVersion: null,
      candidates: candidates.map(({ version, model, source = 'work', named = false }, rank) =>
        ({ agent: 'claude', effective: { model }, source, rank, version, project, named })),
      excluded: [], selected: null, summary: '', inputs: { request: {}, requestSelected: null, userNamed: false, automation: false, placement: null } }) });
  const numbers = runs.map(model => {
    const number = Number(db.prepare('SELECT coalesce(max(id),0)+1 AS id FROM runs').get()!.id);
    insert(db, 'runs', { id: number, record: JSON.stringify({ id: `R${number}`, role: 'owner', task: 'T1', placementId: 'placed',
      requestId: id, attempt: runs.indexOf(model), state: 'joined', agent: 'claude', launch: { values: { model } }, started_at: at }) });
    return number;
  });
  if (code) insert(db, 'result_decisions', { id: `decision-${id}`, task_id: 'T1', source_id: id, at, origin: 'standalone',
    actor_kind: 'user', subject_request_id: id, subject_run_id: numbers.length === 1 ? numbers[0]! : null, code, aspects: '[]' });
}
function modelRule(db: DatabaseSync, project: string | null, work: string | null, version: number, at: string,
  { check, content = { prefix: [{ agent: 'claude', values: { model: `model-${version}` } }], preferTo: [] }, expires }:
    { check?: string; content?: unknown; expires?: string } = {}) {
  return insert(db, 'model_rule_versions', { kind: 'order', project, coordinator: 0, work,
    target: check ? JSON.stringify({ kind: 'check', project, check, folder: 'quality' }) : null, version, content: JSON.stringify(content),
    state: expires ? 'temporary' : 'normal', expires_at: expires ?? null, return_version: expires ? version - 1 : null,
    origin: 'user', change_id: `change-${version}`, created_at: at });
}
const workRow = (db: DatabaseSync, work: string, parent: string | null) => insert(db, 'model_rule_versions', {
  kind: 'row', project: null, coordinator: 0, work, target: null, version: 1,
  content: JSON.stringify({ name: `Work ${work.slice(1)}`, parent, description: '', deleted: false }), state: 'normal', origin: 'user', change_id: work,
  created_at: day(1) });

test('a model rule counts the requests it could apply to, by the version their Runs used', t => {
  const { project, db } = workspace(t);
  workRow(db, 'W5', null);
  workRow(db, 'W6', 'W5');
  insert(db, 'placements', { id: 'placed', task_id: 'T1', agent_id: 'agent', profile_key: 'profile', responsible: 1,
    revision: 1, started_at: day(1) });
  const oneCheck = modelRule(db, project, 'W5', 1, day(10), { check: 'K1' });
  const changedCheck = modelRule(db, project, 'W5', 2, day(20), { check: 'K1' });
  const work = modelRule(db, project, 'W5', 1, day(10));
  const changedWork = modelRule(db, project, 'W5', 2, day(20));
  const by = (version: number | null, model: string, over = {}) => [{ version, model, ...over }];
  modelRequest(db, project, 'one-before', day(15), { work: 'W5', check: 'K1' }, by(oneCheck, 'a'), ['a'], 'adopted');
  modelRequest(db, project, 'one-after', day(21), { work: 'W5', check: 'K1' }, by(changedCheck, 'a'), ['a'], 'fix');
  modelRequest(db, project, 'other-check', day(15), { work: 'W5', check: 'K2' }, by(work, 'a'), ['a'], 'adopted');
  modelRequest(db, project, 'child-work', day(21), { work: 'W6' }, by(changedWork, 'a'), ['a'], 'adopted');
  modelRequest(db, project, 'named', day(21), { work: 'W5' }, by(null, 'b', { source: 'request', named: true }), ['b'], 'adopted');
  modelRequest(db, project, 'two-candidates', day(21), { work: 'W5' },
    [{ version: changedWork, model: 'a' }, { version: null, model: 'b', source: 'request' }], ['a', 'b'], null);

  // Before the first rule: a request no rule decided counts for having none, one that named its AI does not.
  modelRequest(db, project, 'no-rule', day(8), { work: 'W5' }, by(null, 'a', { source: 'root' }), ['a'], 'adopted');
  modelRequest(db, project, 'named-with-no-rule', day(8), { work: 'W5' }, by(null, 'b', { named: true }), ['b'], 'adopted');

  // With no Run, or a verdict naming a Run that is not there, no candidate tells which version was used.
  modelRequest(db, project, 'unrun', day(21), { work: 'W5' },
    [{ version: null, model: 'b', source: 'request' }, { version: changedWork, model: 'a' }], [], null);
  modelRequest(db, project, 'judged-gone', day(21), { work: 'W5' }, by(changedWork, 'a'), ['a'], null);
  insert(db, 'result_decisions', { id: 'decision-gone', task_id: 'T1', source_id: 'gone', at: day(22), origin: 'standalone',
    actor_kind: 'user', subject_request_id: 'judged-gone', subject_run_id: 999, code: 'adopted', aspects: '[]' });

  const rules = counts(reading(db), 'model-rule', ref => ref.request);
  assert.deepEqual(rules.change(`model-rule:${work}`).placed.filter(each => each.includes('no-rule')),
    ['named-with-no-rule before bypassed', 'no-rule before counted']);
  assert.deepEqual(rules.change(`model-rule:${changedCheck}`).placed, ['one-after after counted', 'one-before before counted']);
  assert.deepEqual(rules.change(`model-rule:${changedWork}`).placed, ['child-work after counted', 'judged-gone after unknownVersion',
    'named after bypassed', 'one-after after bypassed', 'one-before before bypassed', 'other-check before counted',
    'two-candidates after unknownVersion', 'unrun after unknownVersion']);
});

test('a model rule stands at its own version until it expires or is removed, then at the rule above', t => {
  const { project, db } = workspace(t);
  workRow(db, 'W5', null);
  const above = modelRule(db, null, 'W5', 1, day(2));
  const first = modelRule(db, project, 'W5', 1, day(5));
  const temporary = modelRule(db, project, 'W5', 2, day(10), { expires: day(12) });
  const removed = modelRule(db, project, 'W5', 3, day(15), { content: { cleared: true, prefix: [] } });
  const source = settingSources.find(each => each.kind === 'model-rule')!;
  const timeline = source.open(reading(db)).timelines.find(each => each.target.project === project && each.spans.length)!;
  assert.deepEqual(timeline.spans.map(span => [span.from, span.version, span.cause.by]), [
    [Date.parse(day(2)), String(above), 'inherited'], [Date.parse(day(5)), String(first), 'edit'],
    [Date.parse(day(10)), String(temporary), 'edit'], [Date.parse(day(12)), String(first), 'expiry'],
    [Date.parse(day(15)), String(above), 'edit'],
  ]);
  assert.equal(timeline.edits.at(-1)!.id, `model-rule:${removed}`);
  // These rows were saved with no change history, and are still named as it would name them.
  assert.equal(timeline.target.title, 'Work 5');
});

test('saving an automation changes nothing until it is enabled', t => {
  const { db } = workspace(t);
  insert(db, 'automations', { id: 'automation', number: 1, name: 'Nightly', latest_digest: 'c', revision: 5 });
  const change = (revision: number, kind: string, digest: string, at: string) => insert(db, 'automation_changes',
    { automation_id: 'automation', revision, kind, actor: 'human', digest, at });
  change(1, 'created', 'a', day(1));
  change(2, 'enabled', 'a', day(1));
  change(3, 'saved', 'b', day(18));
  change(4, 'enabled', 'b', day(20));
  change(5, 'saved', 'c', day(24));
  const run = (number: number, activation: number, state: string, at: string) => insert(db, 'automation_runs', {
    automation_id: 'automation', number, digest: 'a', activation_revision: activation, mode: 'live', trigger_kind: 'schedule',
    trigger_ref: 'x', state, at, last_at: at, finished_at: at });
  run(1, 2, 'done', day(19));
  run(2, 4, 'failed', day(21));

  const automations = counts(reading(db), 'automation', ref => `run ${ref.number}`);
  const enabled = automations.change('automation:A1:3');
  assert.equal(enabled.record.id, 'automation:A1:4');
  assert.deepEqual(enabled.record.points.map(point => [point.id, point.changedVersion]), [['automation:A1:3', false], ['automation:A1:4', true]]);
  assert.deepEqual(enabled.placed, ['run 1 before counted', 'run 2 after counted']);
  assert.equal(automations.change('automation:A1:5').record.row, 'not-in-effect');
});

test('a save that enables itself keeps the save\'s and the activation\'s own reason and history entry', t => {
  const { db } = workspace(t);
  insert(db, 'automations', { id: 'automation', number: 1, name: 'Nightly', latest_digest: 'b', revision: 4 });
  for (const [revision, kind, digest, at] of [[1, 'created', 'a', day(1)], [2, 'enabled', 'a', day(1)],
    [3, 'saved', 'b', day(10)], [4, 'enabled', 'b', day(10)]] as const)
    insert(db, 'automation_changes', { automation_id: 'automation', revision, kind, actor: 'human', digest, at });
  const entry = (action: string, reason: number) => insert(db, 'change_history',
    { at: Date.parse(day(10)), kind: 'automation', target_id: 'A1', title: 'Nightly', action, after_version_id: reason,
      reason_id: reason });
  const activated = entry('activated', 2), saved = entry('updated', 1);

  const points = counts(reading(db), 'automation').change('automation:A1:4').record.points;
  assert.deepEqual(points.map(point => [point.id, point.historySeq, point.reasonId]),
    [['automation:A1:3', saved, 1], ['automation:A1:4', activated, 2]]);
});

test('a skill changes when its readable content does, and only its own folder\'s use is counted', t => {
  const { db } = workspace(t);
  const folder = '/home/someone/.agents/skills';
  const conditions = new Map<string, RunConditions>();
  const launches: any[] = [];
  const run = (id: string, at: string, personal: string | null | undefined, project?: string, own = folder) => {
    launches.push({ id, task: 'T1', agent: 'codex', model: null, effort: null, started: Date.parse(at), live: false });
    conditions.set(id, { skills: [
      { scope: 'personal', folder: own, items: personal === undefined ? [] : [{ name: 'ask', digest: personal }] },
      ...project === undefined ? [] : [{ scope: 'project', folder: '/work/.agents/skills', items: [{ name: 'ask', digest: project }] }],
    ], instructions: [], version: '1' } as unknown as RunConditions);
  };
  run('R1', day(15), 'first');
  run('R2', day(16), null);
  run('R3', day(17), 'first');
  run('R4', day(20), 'second');
  run('R7', day(19), null);
  run('R5', day(22), 'second', 'theirs');
  run('R6', day(23), undefined, 'theirs', '/home/someone/.claude/skills');
  // R9 has no conditions record; its transcript still tells that it used the skill.
  for (const id of [...launches.map(run => run.id), 'R9']) insert(db, 'analysis_run_skills',
    { run_id: Number(id.slice(1)), parser_version: 3, state: 'complete', names: '["ask"]', observed_at: 0 });
  const unit = (id: string, at: string, runs: string[]) => ({
    node: { id, project: 'P1', requested: true, state: 'done' }, launches: runs.map(run => ({ id: run })),
    outcome: { requestedAt: at, acceptedAt: at, passed: true },
  }) as unknown as SettingRead['units'][number];
  const units = [unit('before', day(16), ['R1']), unit('after', day(21), ['R4']), unit('partly-unrecorded', day(21), ['R4', 'R9']),
    unit('two-contents', day(22), ['R5']), unit('project-only', day(23), ['R6'])];

  const skills = counts(reading(db, { units, launches, conditions: id => conditions.get(id) ?? null }), 'skill');
  assert.deepEqual(skills.records.map(record => record.id), [`skill:.agents/skills:ask@${Date.parse(day(20))}`]);
  assert.deepEqual(skills.change(skills.records[0]!.id).placed,
    ['after after counted', 'before before counted', 'partly-unrecorded after unknownVersion', 'two-contents after unknownVersion']);
  // The last Run that read the earlier content, not a later one that could not read it.
  assert.equal(skills.records[0]!.points[0]!.previousSeenAt, Date.parse(day(17)));
});

test('a skill an agent reads from its own folder is told apart from the shared folder\'s', t => {
  const { db } = workspace(t);
  const launches = ['first', 'second'].map((digest, index) => ({ id: `R${index + 1}`, task: 'T1', agent: 'grok', model: null, effort: null,
    started: Date.parse(day(index + 1)), live: false, digest })) as unknown as (SettingRead['launches'][number] & { digest: string })[];
  const conditions = (id: string) => ({ skills: [
    { scope: 'personal', folder: '/home/someone/.agents/skills', items: [{ name: 'shared', digest: 'same' }] },
    { scope: 'personal', folder: '/home/someone/.grok/skills', items: [{ name: 'ask', digest: launches.find(run => run.id === id)!.digest }] },
  ], instructions: [], version: '1' }) as unknown as RunConditions;
  const skills = counts(reading(db, { launches, conditions }), 'skill');
  assert.deepEqual(skills.records.map(record => record.id), [`skill:.grok/skills:ask@${Date.parse(day(2))}`]);
});

test('a skill that returns after it was gone is seen again once it can be read', t => {
  const { db } = workspace(t);
  const conditions = new Map<string, RunConditions>();
  const launches = ['first', undefined, null, 'second'].map((digest, index) => {
    const id = `R${index + 1}`, items = digest === undefined ? [] : [{ name: 'ask', digest }];
    conditions.set(id, { skills: [{ scope: 'personal', folder: '/home/someone/.agents/skills', items }],
      instructions: [], version: '1' } as unknown as RunConditions);
    return { id, task: 'T1', agent: 'codex', model: null, effort: null, started: Date.parse(day(index + 1)), live: false };
  }) as unknown as SettingRead['launches'];

  const skills = counts(reading(db, { launches, conditions: id => conditions.get(id) ?? null }), 'skill');
  const points = skills.records.flatMap(record => record.points).sort((a, b) => a.at - b.at);
  assert.deepEqual(points.map(point => [point.action, point.at, point.previousSeenAt]), [
    ['removed', Date.parse(day(2)), Date.parse(day(1))], ['created', Date.parse(day(4)), Date.parse(day(2))],
  ]);
});

test('a skill change is dated by the first counted Run that read the new content, an automation\'s included', async t => {
  const { root, project, store, db } = workspace(t);
  const beside = store.write(() => new TaskRepository(root, db).create('project', id => ({
    values: {}, settings: { color: '#39659b' },
    meta: initialControlDocument(id, 'P1', 'Beside', { kind: 'project', userRequested: false, actor: { kind: 'human' } }) })));
  const task = seedFixtureTask(root, project, 'Own work').id;
  db.exec('PRAGMA foreign_keys=OFF');
  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  insert(db, 'placements', { id: 'placed', task_id: task, agent_id: 'agent', profile_key: 'profile', responsible: 1,
    revision: 1, started_at: ago(20) });
  for (const id of ['request', 'next']) insert(db, 'requests', { id, task_id: task, placement_id: 'placed', placement_revision: 1,
    task_hash: 'hash', mode: 'new', body: '', purpose: 'instruction', author: '{"kind":"human"}', submitted_at: ago(20),
    delivery_state: 'recorded_unconfirmed' });
  const run = (id: number, at: string, digest: string, holder: object) => {
    insert(db, 'runs', { id, record: JSON.stringify({ id: `R${id}`, state: 'succeeded', agent: 'codex', created_at: at,
      started_at: at, ended_at: at, launch: { adapter: 'codex', values: {} }, pids: { agent: id }, ...holder }) });
    mkdirSync(runFolder(root, `R${id}`), { recursive: true, mode: 0o700 });
    writeFileSync(join(runFolder(root, `R${id}`), RUN_FILES.conditions), JSON.stringify({ v: 1, observedAt: at, version: '1',
      release: null, source: null, cwd: { path: '/work', commit: null }, instructions: [],
      skills: [{ scope: 'personal', folder: '/home/someone/.agents/skills', items: [{ name: 'ask', digest }] }] }), { mode: 0o600 });
  };
  const owner = { role: 'owner', task, placementId: 'placed', requestId: 'request' };
  const automation = (projectId: string) => ({ role: 'automation', task: null,
    automation: { kind: 'agent', operationId: projectId, automationId: 'A1', runNumber: 1, projectId, deadlineAt: ago(1) } });
  const [first, second, theirs] = ['1', '2', '3'].map(each => each.repeat(16)) as [string, string, string];
  const theirStart = ago(15), newStart = ago(10);
  run(1, ago(20), first, owner);
  run(2, theirStart, theirs, automation(beside));
  run(3, newStart, second, automation(project));
  run(4, ago(5), second, { ...owner, requestId: 'next' });

  const reader = new AnalysisReader(root, Date.now());
  t.after(() => reader.close());
  const dated = async (scope: { project?: string; scope?: 'self' }) => {
    const view = await reader.changeResults({ ...scope, kind: ['skill'], period: '28d' }, { kind: 'human' }) as ChangeResultsView;
    return view.changes.map(change => Date.parse(change.firstAt));
  };
  assert.deepEqual(await dated({ project, scope: 'self' }), [Date.parse(newStart)]);
  // With every project counted, the other one's automation is the first to show a change.
  assert.deepEqual(await dated({}), [Date.parse(newStart), Date.parse(theirStart)]);
});

test('an owner\'s Run reads the same numbers as a person reading its project alone, and nothing outside it', async t => {
  const { root, project, store, db } = workspace(t);
  const addProject = (parent: string, title: string) => store.write(() => new TaskRepository(root, db).create('project', id => ({
    values: {}, settings: { color: '#39659b' },
    meta: initialControlDocument(id, parent, title, { kind: 'project', userRequested: false, actor: { kind: 'human' } }) })));
  db.exec('PRAGMA foreign_keys=ON');
  const below = addProject(project, 'Below'), beside = addProject('P1', 'Beside');
  const own = seedFixtureTask(root, project, 'Own work').id, lower = seedFixtureTask(root, below, 'Lower work').id;
  const other = seedFixtureTask(root, beside, 'Other work').id;
  db.exec('PRAGMA foreign_keys=OFF');
  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  const first = checkEvent(db, project, 'K1', 'added', definition('Green'), ago(20));
  const changed = insert(db, 'check_catalog_events', { project_task_id: uuidOf(db, project), entry: 'K1', kind: 'changed',
    definition: JSON.stringify(definition('Green twice')), at: ago(10), actor: '{"kind":"human"}', source_task_id: uuidOf(db, other) });
  const theirs = checkEvent(db, beside, 'K2', 'added', definition('Green'), ago(20));
  checkItem(db, own, 1, ago(12), 'ok', { check: 'K1', revision: first });
  checkItem(db, own, 2, ago(8), 'ng', { check: 'K1', revision: changed });
  checkItem(db, lower, 1, ago(8), 'ok', { check: 'K1', revision: changed });
  checkItem(db, other, 1, ago(8), 'ok', { check: 'K1', revision: changed });
  // A rule of this project whose check is one of the project beside: the Run cannot read that project.
  insert(db, 'model_rule_versions', { kind: 'order', project, coordinator: 0, work: 'W1',
    target: JSON.stringify({ kind: 'check', project: beside, check: 'K2', folder: 'quality' }), version: 1,
    content: '{"prefix":[],"preferTo":[]}', state: 'normal', origin: 'user', change_id: 'beside', created_at: ago(10) });
  insert(db, 'automations', { id: 'automation', number: 1, project_task_id: uuidOf(db, beside), name: 'Theirs', latest_digest: 'a', revision: 1 });
  insert(db, 'automation_changes', { automation_id: 'automation', revision: 1, kind: 'created', actor: 'human', digest: 'a', at: ago(10) });
  // A global automation run here that called AI for this project and for the one beside.
  insert(db, 'automations', { id: 'global', number: 2, name: 'Everywhere', latest_digest: 'b', revision: 2 });
  for (const [revision, kind, digest, at] of [[1, 'created', 'a', ago(20)], [2, 'enabled', 'a', ago(20)],
    [3, 'enabled', 'b', ago(10)]] as const)
    insert(db, 'automation_changes', { automation_id: 'global', revision, kind, actor: 'human', digest, at });
  insert(db, 'automation_runs', { automation_id: 'global', number: 1, digest: 'a', activation_revision: 2, mode: 'live',
    trigger_kind: 'schedule', trigger_ref: 'x', state: 'done', at: ago(12), last_at: ago(12), finished_at: ago(12),
    project_task_id: uuidOf(db, project) });
  for (const [id, projectId] of [[101, project], [102, beside]] as const) insert(db, 'runs', { id, record: JSON.stringify({
    id: `R${id}`, role: 'automation', task: null, state: 'succeeded', automation: { kind: 'agent', operationId: `op-${id}`,
      automationId: 'A2', runNumber: 1, previewId: null, projectId, deadlineAt: ago(12) } }) });
  // One reason for the change of this project's check and of one beside it.
  const operation = insert(db, 'change_operations', { actor: '{"kind":"human"}', at: Date.parse(ago(10)), kind: 'edit' });
  const reason = insert(db, 'change_reasons', { operation_id: operation, source: 'user', body: 'Both were too loose' });
  const began = ago(10);
  for (const [target, place, seq] of [['K1', project, changed], ['K2', beside, theirs]] as const) insert(db, 'change_history',
    { at: Date.parse(began), kind: 'check', target_id: target, project: place, title: target, action: 'updated',
      task: other, after_check_seq: seq, reason_id: reason });

  const reader = new AnalysisReader(root, Date.now());
  t.after(() => reader.close());
  const person = { kind: 'human' } as const;
  const run = { kind: 'run', taskId: own, runId: 'R1', placementId: 'placed', role: 'owner', responsible: true } as const;
  const asPerson = await reader.changeResults({ project, scope: 'self', period: '28d' }, person) as ChangeResultsView;
  const asRun = await reader.changeResults({ period: '28d' }, run) as ChangeResultsView;
  const numbers = (view: ChangeResultsView) => ({ project: view.head.project, scope: view.head.scope,
    changes: view.changes.map(({ id, casesDuring, measures, otherChangeCounts }) => ({ id, casesDuring, measures, otherChangeCounts })) });
  assert.deepEqual(numbers(asRun), numbers(asPerson));
  // Besides the global rules every workspace starts with, only the project's own check changes are listed.
  const mine = asRun.changes.filter(change => change.kind === 'check');
  assert.deepEqual(mine.map(change => change.id), [`check:${changed}`, `check:${first}`]);
  // The dates alone are of the same changes in the same order.
  const dates = await reader.changeResults({ period: '28d', kind: ['check', 'model-rule'], view: 'dates' }, run) as ChangeDatesView;
  assert.deepEqual(dates.changes, asRun.changes.filter(({ kind }) => kind === 'check' || kind === 'model-rule')
    .map(({ id, kind, target, firstAt, lastAt, edits }) => ({ id, kind, target, firstAt, lastAt,
      editsInHistory: edits.filter(({ historySeq }) => historySeq !== null).map(({ at }) => at) })));
  // Read by state, the changes and the counts are the same ones: every change is under exactly one state.
  const byState = await Promise.all(CHANGE_STATES.map(async state => await reader.changeResults({ period: '28d', state: [state] }, run) as ChangeResultsView));
  assert.deepEqual(byState.flatMap(view => view.changes.map(({ id }) => id)).sort(), asRun.changes.map(({ id }) => id).sort());
  assert.deepEqual(byState.map(view => view.total), CHANGE_STATES.map(state => byState[0]!.counts!.states[state]));
  assert.equal(byState[0]!.counts!.kinds.check, mine.length);
  const together = await reader.changeResults({ period: '28d', state: ['not-comparable', 'too-few'] }, run) as ChangeResultsView;
  assert.deepEqual(together.changes.map(({ id }) => id), (['not-comparable', 'too-few'] as const).flatMap(state => byState[CHANGE_STATES.indexOf(state)]!.changes.map(({ id }) => id)));
  const ofOne = await reader.changeResults({ period: '28d', kind: ['check'], target: 'K1' }, run) as ChangeResultsView;
  assert.deepEqual(ofOne.changes.map(({ id }) => id), mine.map(({ id }) => id));
  const change = mine[0]!;
  const { comparison } = change.measures[0]!;
  assert.equal(comparison.state === 'not-comparable' || [comparison.before.counted, comparison.after.counted].join(), '1,1');
  assert.equal(change.edits[0]!.task, null);
  assert.equal(asPerson.changes.find(each => each.id === change.id)!.edits[0]!.task, other);
  assert.equal(change.edits[0]!.reason.status, 'restricted');
  assert.equal(asPerson.changes.find(each => each.id === change.id)!.edits[0]!.reason.status, 'recorded');
  for (const [input, caller] of [[{ change: 'automation:A2:3' }, run], [{ project, scope: 'self', change: 'automation:A2:3' }, person]] as const) {
    const called = await reader.changeResults(input, caller);
    assert.ok('cases' in called);
    assert.deepEqual(called.cases.map(entry => entry.runs), [['R101']]);
  }
  const detail = await reader.changeResults({ change: `check:${changed}` }, run);
  assert.ok('cases' in detail && detail.cases.every(entry => 'task' in entry.ref && entry.ref.task === own));
  assert.deepEqual(detail.cases.map(entry => entry.measures[0]!.result), ['positive', 'negative']);
  const opening = await reader.changeResults({ change: `check:${changed}`, limit: 1 }, run);
  assert.ok('cursor' in opening && opening.cursor && 'editChanges' in opening && opening.editChanges && opening.otherChanges);
  const next = await reader.changeResults({ change: `check:${changed}`, limit: 1, cursor: opening.cursor }, run);
  assert.ok('editChanges' in next && next.editChanges === null && next.otherChanges === null && next.cases.length === 1);
  await assert.rejects(async () => reader.changeResults({ scope: 'subtree' }, run), /own project/);
  await assert.rejects(async () => reader.changeResults({ change: 'check:999' }, run), /does not exist/);
});
