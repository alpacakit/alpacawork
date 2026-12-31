import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChangeLog, ControlStore, keepControlChanges } from '@alpacawork/db';
import { INITIAL_RESTORE_ID, RECOVERY_PROTOCOL } from '@alpacawork/contract/recovery';
import { formatReportDiff } from '@alpacawork/contract/report-diff';
import { prepareFile } from '@alpacawork/backend/test-dist/control/deliverable-versions.js';
import { cliRun } from './helpers/http-cli.ts';
import { readCheckItemHistory, readDeliverableChecks } from '@alpacawork/backend/test-dist/control/deliverable-checks-read.js';
import { listDeliverables, listDeliverableVersions, readDeliverable, writeDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { checklistVersionResults, type ChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { writeCatalog } from '@alpacawork/backend/test-dist/control/check-catalog.js';
import { writeChecklist } from '@alpacawork/backend/test-dist/control/checklist-commands.js';
import { PlacementStore } from '@alpacawork/backend/test-dist/control/placements.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { taskFlow } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;
const at = '2026-12-15T00:00:00.000Z';
const added = (): ChecklistEvent => ({ seq: 1, item: 1, kind: 'added', at, run: null, because: null,
  detail: { text: 'Check', pass: 'Passes', how: 'self', path: null, source: { kind: 'none' } } });
const verdict = (seq: number, kind: 'ok' | 'ng', generation: number): ChecklistEvent => ({ seq, item: 1, kind, at, run: null, because: null,
  detail: { version: 1, generation, receivedVersion: 1, receivedGeneration: generation, how: 'self', via: kind } });
const reopened = (seq: number, generation: number): ChecklistEvent => ({ seq, item: 1, kind: 'reopened', at, run: null, because: null,
  detail: { version: 1, generation } });
const excluded = (seq: number, generation: number): ChecklistEvent => ({ seq, item: 1, kind: 'excluded', at, run: null, because: null,
  detail: { version: 1, generation, reason: 'No longer needed', trigger: 'found' } });
const link = (seq: number, versionId: number, role: 'subject' | 'evidence' = 'subject') => ({ seq, role, versionId });
const summary = (results: ReturnType<typeof checklistVersionResults>) =>
  Object.fromEntries([...results].map(([key, value]) => [key, { seq: value.seq, kind: value.kind, inEffect: value.inEffect }]));

test('a deliverable version shows its final item result and whether it still decides the item', () => {
  // Version 2 NG, then version 3 OK.
  assert.deepEqual(summary(checklistVersionResults([added(), verdict(2, 'ng', 0), verdict(3, 'ok', 1)],
    [link(2, 12), link(3, 13)])), {
    '1:12': { seq: 2, kind: 'ng', inEffect: false },
    '1:13': { seq: 3, kind: 'ok', inEffect: true },
  });
  // Version 2 NG, then the same version 2 OK.
  assert.deepEqual(summary(checklistVersionResults([added(), verdict(2, 'ng', 0), verdict(3, 'ok', 1)],
    [link(2, 12), link(3, 12)])), {
    '1:12': { seq: 3, kind: 'ok', inEffect: true },
  });
  // Version 1 NG, then version 2 OK: version 1 keeps its NG result but no longer decides the item.
  assert.deepEqual(summary(checklistVersionResults([added(), verdict(2, 'ng', 0), verdict(3, 'ok', 1)],
    [link(2, 11), link(3, 12)])), {
    '1:11': { seq: 2, kind: 'ng', inEffect: false },
    '1:12': { seq: 3, kind: 'ok', inEffect: true },
  });
  // Version 2 NG, then OK without naming a version.
  assert.deepEqual(summary(checklistVersionResults([added(), verdict(2, 'ng', 0), verdict(3, 'ok', 1)],
    [link(2, 12)])), {
    '1:12': { seq: 2, kind: 'ng', inEffect: false },
  });
  // Version 2 NG, then the item is reopened or set aside.
  for (const end of [reopened(3, 1), excluded(3, 1)]) {
    assert.deepEqual(summary(checklistVersionResults([added(), verdict(2, 'ng', 0), end], [link(2, 12)])), {
      '1:12': { seq: 2, kind: 'ng', inEffect: false },
    });
  }
  // Version 2 OK, then a later version 2 NG.
  assert.deepEqual(summary(checklistVersionResults([added(), verdict(2, 'ok', 0), verdict(3, 'ng', 0)],
    [link(2, 12), link(3, 12)])), {
    '1:12': { seq: 3, kind: 'ng', inEffect: true },
  });
  // Version 1 NG, then version 2 exists without a verdict.
  assert.deepEqual(summary(checklistVersionResults([added(), verdict(2, 'ng', 0)], [link(2, 11)])), {
    '1:11': { seq: 2, kind: 'ng', inEffect: true },
  });
  // An evidence version and an uncounted verdict leave no result.
  assert.deepEqual(summary(checklistVersionResults([added(), verdict(2, 'ng', 0), verdict(3, 'ng', 0)],
    [link(2, 12), link(2, 90, 'evidence'), link(3, 13)])), {
    '1:12': { seq: 2, kind: 'ng', inEffect: true },
  });
});

function ownerOf(seat: { id: string; placementId: string; runId: string }) {
  return {
    actor: { kind: 'placement' as const, placementId: seat.placementId },
    caller: { kind: 'run' as const, runId: seat.runId, taskId: seat.id, placementId: seat.placementId,
      role: 'owner' as const, responsible: true },
  };
}

test('deliverable reads use the checklist fold marks per item and version, and evidence deliverables stay unmarked', async t => {
  const flow = await taskFlow(t);
  const reviewer = await flow.work(await flow.task('Review the report'));
  const producer = await flow.plan('Produce the report');
  const store = new ControlStore(flow.root);
  t.after(() => store.close());
  const write = (input: Parameters<typeof writeDeliverable>[3]) => writeDeliverable(store, human, randomUUID(), input);
  const report = await write({ kind: 'add', target: { task: producer, name: 'Report' },
    parts: [{ kind: 'url', role: 'whole', label: 'page', ref: 'https://example.test/v1' }] });
  const id = report.body.id;
  const { actor, caller } = ownerOf(reviewer);
  await writeCatalog(flow.root, flow.project, 0, { kind: 'folder', path: 'Screen', when: 'When a screen is built', reason: 'Add the layout folder' },
    human, human, randomUUID());
  writeChecklist(flow.root, reviewer.id, { kind: 'add', input: { new: true, text: 'Report fits', pass: 'No overflow', how: 'self', path: 'Screen' } },
    actor, caller, randomUUID());
  const pull = 'https://github.com/acme/app/pull/7', revision = { sha: 'a'.repeat(40), written: 'a' };
  const proof = prepareFile(flow.root, Buffer.from(formatReportDiff({ commits: null, files: [], patch: '',
    source: { command: pull, repo: 'acme/app', base: revision, head: revision, paths: [], url: pull } })), 4096);
  const ng = writeChecklist(flow.root, reviewer.id, { kind: 'ng', input: { item: 'C1', version: 1, generation: 0,
    note: 'Overflow', saw: [`D${id}@1`], evidence: [{ label: 'Proof', path: 'proof.diff', ...proof }] } },
  actor, caller, randomUUID());
  const evidenceId = Number(ng.verdictVersions.find((entry: { role: string }) => entry.role === 'evidence')
    .version.slice(1).split('@')[0]);

  assert.equal(store.connection.prepare("SELECT ref FROM deliverable_parts WHERE path='proof.diff'").get()!.ref, pull);

  assert.deepEqual(readDeliverableChecks(store, human, id).items[0]?.verdicts.map(v =>
    [v.version, v.kind, v.final, v.inEffect]), [[1, 'ng', true, true]]);
  assert.equal(readDeliverableChecks(store, human, id).items[0]?.path, 'Screen');
  assert.deepEqual(readDeliverableChecks(store, human, evidenceId).items, []);
  assert.deepEqual(listDeliverables(store, human, reviewer.id, { active: true, checks: true })
    .find(item => item.id === evidenceId)?.verdict_summary, { ok: 0, ng: 0 });
  assert.deepEqual(listDeliverables(store, human, producer, { active: true }).find(item => item.id === id)?.verdict_summary,
    { ok: 0, ng: 1 });

  await write({ kind: 'add', target: { id }, basedOn: 1, change: 'Fixed',
    parts: [{ kind: 'url', role: 'whole', label: 'page', ref: 'https://example.test/v2' }] });
  assert.deepEqual(listDeliverables(store, human, producer, { active: true }).find(item => item.id === id)?.verdict_summary,
    { ok: 0, ng: 0 });
  writeChecklist(flow.root, reviewer.id, { kind: 'ok', input: { item: 'C1', version: 1, generation: 1, note: 'Fits',
    saw: [`D${id}@2`] } }, actor, caller, randomUUID());

  assert.deepEqual(readDeliverableChecks(store, human, id).items[0]?.verdicts.map(v =>
    [v.version, v.kind, v.final, v.inEffect]), [[2, 'ok', true, true]]);
  assert.deepEqual(readDeliverableChecks(store, human, id, true).items[0]?.verdicts.map(v =>
    [v.version, v.kind, v.final, v.inEffect]), [[1, 'ng', true, false], [2, 'ok', true, true]]);
  assert.deepEqual(listDeliverables(store, human, producer, { active: true }).find(item => item.id === id)?.verdict_summary,
    { ok: 1, ng: 0 });
  assert.deepEqual(readDeliverable(store, human, id, 1).verdicts.map(v => [v.role, v.final, v.inEffect]),
    [['subject', true, false]]);
  assert.deepEqual(readDeliverable(store, human, id, 2).verdicts.map(v => [v.role, v.final, v.inEffect]),
    [['subject', true, true]]);
  const history = listDeliverableVersions(store, human, id);
  assert.deepEqual(history.map(row => [row.number, row.verdict_counts]), [
    [2, { ok: 1, ng: 0 }],
    [1, { ok: 0, ng: 1 }],
  ]);

  // Version 2 becomes NG later, then the same version 2 is corrected to OK.
  writeChecklist(flow.root, reviewer.id, { kind: 'ng', input: { item: 'C1', version: 1, generation: 1,
    note: 'Still broken', saw: [`D${id}@2`] } }, actor, caller, randomUUID());
  assert.deepEqual(readDeliverableChecks(store, human, id, true).items[0]?.verdicts.map(v =>
    [v.version, v.kind, v.final, v.inEffect]), [[1, 'ng', true, false], [2, 'ok', false, false], [2, 'ng', true, true]]);
  writeChecklist(flow.root, reviewer.id, { kind: 'ok', input: { item: 'C1', version: 1, generation: 2, note: 'Corrected',
    saw: [`D${id}@2`] } }, actor, caller, randomUUID());
  assert.deepEqual(readDeliverableChecks(store, human, id, true).items[0]?.verdicts.map(v =>
    [v.version, v.kind, v.final, v.inEffect]), [[1, 'ng', true, false], [2, 'ok', false, false], [2, 'ng', false, false], [2, 'ok', true, true]]);
  assert.deepEqual(readDeliverableChecks(store, human, id).items[0]?.verdicts.map(v =>
    [v.version, v.kind, v.final, v.inEffect]), [[2, 'ok', true, true]]);
});

test('an opened check lists only the results the checklist counted, so its latest is the item state', async t => {
  const flow = await taskFlow(t);
  const reviewer = await flow.work(await flow.task('Review twice at once'));
  const store = new ControlStore(flow.root);
  t.after(() => store.close());
  const { actor, caller } = ownerOf(reviewer);
  const { id } = (await writeDeliverable(store, human, randomUUID(), { kind: 'add', target: { task: reviewer.id, name: 'Guide' },
    parts: [{ kind: 'url', role: 'whole', label: 'page', ref: 'https://example.test/a' }] })).body;
  await writeDeliverable(store, human, randomUUID(), { kind: 'add', target: { id }, basedOn: 1, change: 'Reworded',
    parts: [{ kind: 'url', role: 'whole', label: 'page', ref: 'https://example.test/b' }] });
  const send = (kind: 'ok' | 'ng', generation: number, note: string, saw: number) => writeChecklist(flow.root, reviewer.id,
    { kind, input: { item: 'C1', version: 1, generation, note, saw: [`D${id}@${saw}`] } }, actor, caller, randomUUID());
  writeChecklist(flow.root, reviewer.id, { kind: 'add', input: { new: true, text: 'Guide works', pass: 'Runs', how: 'self' } },
    actor, caller, randomUUID());
  send('ng', 0, 'First reviewer: broken', 1);
  // A second reviewer that started on the same round answers after the NG: kept in the record, not counted.
  const late = send('ok', 0, 'Second reviewer: fine', 2);
  assert.equal(late.item.status, 'ng');
  assert.deepEqual(listDeliverableVersions(store, human, id, { only: 'verdict' }).map(v => v.number), [1]);
  const history = readCheckItemHistory(store, human, reviewer.id, 'C1');
  assert.deepEqual(history.verdicts.map(v => [v.kind, v.note]), [['ng', 'First reviewer: broken']]);
  const ng = history.verdicts[0]!.seq;
  assert.deepEqual(history.now, { status: 'ng', verdict: ng });
  assert.equal(history.through, ng, 'read up to the last event that counted, not the late OK');
  // A reopened item has no standing result, so the opened check must not present the old NG as its state; opened at
  // an earlier point (a past turn's row), it shows the item as it stood then, before any result included.
  writeChecklist(flow.root, reviewer.id, { kind: 'reopen', input: { item: 'C1' } }, actor, caller, randomUUID());
  const reopened = readCheckItemHistory(store, human, reviewer.id, 'C1');
  assert.deepEqual(reopened.now, { status: 'unchecked', verdict: null });
  assert.ok(reopened.through > ng);
  assert.deepEqual(readCheckItemHistory(store, human, reviewer.id, 'C1', ng).asOf, { status: 'ng', verdict: ng });
  assert.deepEqual(readCheckItemHistory(store, human, reviewer.id, 'C1', ng - 1).asOf, { status: 'unchecked', verdict: null });
});

test('checklist updates touch every subject deliverable of another task, and an unversioned OK clears the active NG', async t => {
  const flow = await taskFlow(t);
  const reviewer = await flow.work(await flow.task('Review another task deliverable'));
  const producer = await flow.plan('Own the deliverable');
  const store = new ControlStore(flow.root);
  t.after(() => store.close());
  const addedVersion = await writeDeliverable(store, human, randomUUID(), { kind: 'add',
    target: { task: producer, name: 'Design' }, parts: [{ kind: 'url', role: 'whole', label: 'page', ref: 'https://example.test/a' }] });
  const id = addedVersion.body.id;
  const { actor, caller } = ownerOf(reviewer);
  writeChecklist(flow.root, reviewer.id, { kind: 'add', input: { new: true, text: 'Design fits', pass: 'No overflow', how: 'self' } },
    actor, caller, randomUUID());
  const journal = keepControlChanges(flow.root, new ChangeLog());
  t.after(journal.close);
  const keysSinceStart = () => {
    const read = journal.log.readSince(0);
    assert.equal(read.kind, 'changes');
    return read.kind === 'changes' ? read.batches.flatMap(batch => batch.keys) : [];
  };
  const deliverableKey = { kind: 'deliverable', id: String(id) };

  writeChecklist(flow.root, reviewer.id, { kind: 'ng', input: { item: 'C1', version: 1, generation: 0,
    note: 'Overflow', saw: [`D${id}@1`] } }, actor, caller, randomUUID());
  assert.ok(keysSinceStart().some(key => key.kind === 'deliverable' && key.id === String(id)));
  assert.deepEqual(readDeliverableChecks(store, human, id).items[0]?.verdicts.map(v => [v.kind, v.inEffect]), [['ng', true]]);
  assert.deepEqual(listDeliverables(store, human, producer, { active: true }).find(item => item.id === id)?.verdict_summary,
    { ok: 0, ng: 1 });

  const before = journal.log.latest;
  const passed = writeChecklist(flow.root, reviewer.id, { kind: 'ok', input: { item: 'C1', version: 1, generation: 1,
    note: 'Checked without a version' } }, actor, caller, randomUUID());
  assert.ok(passed.warnings?.length);
  assert.ok(keysSinceStart().some(key => key.kind === 'deliverable' && key.id === String(id)));
  assert.ok(journal.log.latest > before);
  assert.deepEqual(readDeliverableChecks(store, human, id).items, []);
  assert.deepEqual(readDeliverableChecks(store, human, id, true).items[0]?.verdicts.map(v => [v.kind, v.final, v.inEffect]),
    [['ng', true, false]]);
  assert.deepEqual(listDeliverables(store, human, producer, { active: true }).find(item => item.id === id)?.verdict_summary,
    { ok: 0, ng: 0 });

  const beforeReopen = journal.log.latest;
  writeChecklist(flow.root, reviewer.id, { kind: 'reopen', input: { item: 'C1' } }, actor, caller, randomUUID());
  assert.ok(journal.log.latest > beforeReopen);
  assert.ok(keysSinceStart().some(key => JSON.stringify(key) === JSON.stringify(deliverableKey)));
});

test('checklist ok warns when --saw has no version newer than the last counted NG', async t => {
  const flow = await taskFlow(t);
  const reviewer = await flow.work(await flow.task('Check the fix'));
  const store = new ControlStore(flow.root);
  t.after(() => store.close());
  const addedVersion = await writeDeliverable(store, human, randomUUID(), { kind: 'add',
    target: { task: reviewer.id, name: 'Screen' }, parts: [{ kind: 'url', role: 'whole', label: 'page', ref: 'https://example.test/v1' }] });
  const id = addedVersion.body.id;
  const { actor, caller } = ownerOf(reviewer);
  writeChecklist(flow.root, reviewer.id, { kind: 'add', input: { new: true, text: 'Screen fits', pass: 'No overflow', how: 'self' } },
    actor, caller, randomUUID());
  writeChecklist(flow.root, reviewer.id, { kind: 'ng', input: { item: 'C1', version: 1, generation: 0,
    note: 'Overflow', saw: [`D${id}@1`] } }, actor, caller, randomUUID());

  for (const saw of [[], [`D${id}@1`]]) {
    const result = writeChecklist(flow.root, reviewer.id, { kind: 'ok', input: { item: 'C1', version: 1, generation: 1,
      note: 'Checked', ...(saw.length ? { saw } : {}) } }, actor, caller, randomUUID());
    assert.equal(result.warnings?.length, 1);
    assert.equal(result.warnings?.[0]?.kind, 'newer_version_after_ng');
    assert.equal(result.warnings?.[0]?.deliverable, 'D' + id);
    assert.equal(result.warnings?.[0]?.version, 1);
    assert.match(result.warnings?.[0]?.message ?? '', /D\d+@1/);
  }
  await writeDeliverable(store, human, randomUUID(), { kind: 'add', target: { id }, basedOn: 1, change: 'Fixed',
    parts: [{ kind: 'url', role: 'whole', label: 'page', ref: 'https://example.test/v2' }] });
  const fixed = writeChecklist(flow.root, reviewer.id, { kind: 'ok', input: { item: 'C1', version: 1, generation: 1,
    note: 'Fixed', saw: [`D${id}@2`] } }, actor, caller, randomUUID());
  assert.equal(fixed.warnings, undefined);
});

test('requesting review of an NG item warns until a newer deliverable version exists', async t => {
  const flow = await taskFlow(t);
  const reviewer = await flow.work(await flow.task('Independent review'));
  const store = new ControlStore(flow.root);
  t.after(() => store.close());
  const member = new PlacementStore(flow.root);
  const memberPlacement = member.createAndPlace({ taskId: reviewer.id, profileKey: 'fake', responsible: false }).placement;
  member.close();
  const addedVersion = await writeDeliverable(store, human, randomUUID(), { kind: 'add',
    target: { task: reviewer.id, name: 'Screen' }, parts: [{ kind: 'url', role: 'whole', label: 'page', ref: 'https://example.test/v1' }] });
  const id = addedVersion.body.id;
  const { actor, caller } = ownerOf(reviewer);
  writeChecklist(flow.root, reviewer.id, { kind: 'add', input: { new: true, text: 'Reviewed', pass: 'Accepted', how: 'review' } },
    actor, caller, randomUUID());
  writeChecklist(flow.root, reviewer.id, { kind: 'ng', input: { item: 'C1', version: 1, generation: 0,
    note: 'Overflow', saw: [`D${id}@1`] } }, actor, caller, randomUUID());
  const service = new TaskRequestService(flow.root);
  const ask = async (memberId = memberPlacement.id, memberRevision = memberPlacement.revision, review = ['C1']) => {
    const current = await new ControlTaskStore(flow.root).get(reviewer.id);
    return service.request({ task: reviewer.id, body: 'Please review again', opId: randomUUID(), agent: memberId,
      review, expectedTaskHash: current.hash, expectedPlacementRevision: memberRevision }, actor, caller);
  };
  const warned = await ask();
  assert.equal(warned.warnings?.length, 1);
  assert.equal(warned.warnings?.[0]?.deliverable, 'D' + id);
  assert.equal(warned.warnings?.[0]?.version, 1);
  await writeDeliverable(store, human, randomUUID(), { kind: 'add', target: { id }, basedOn: 1, change: 'Fixed',
    parts: [{ kind: 'url', role: 'whole', label: 'page', ref: 'https://example.test/v2' }] });
  const member2 = new PlacementStore(flow.root);
  const secondMember = member2.createAndPlace({ taskId: reviewer.id, profileKey: 'fake', responsible: false }).placement;
  member2.close();
  const clear = await ask(secondMember.id, secondMember.revision);
  assert.equal(clear.warnings, undefined);
});

test('the CLI prints result warnings to stderr and still writes the JSON result', async t => {
  const root = mkdtempSync(join(tmpdir(), 'deliverable-warning-cli-'));
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain */ }
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (path === '/api/runtime/recovery') return send(200, { protocol: RECOVERY_PROTOCOL, restoreId: INITIAL_RESTORE_ID });
    if (path === '/api/commands/task/checklist/get') return send(200, { task: 'T1',
      item: { how: 'self', status: 'ng', version: 1, generation: 1 }, review: null });
    if (path === '/api/commands/task/checklist/ok') return send(200, { task: 'T1',
      item: { id: 'C1', text: 'Check', pass: 'Passes', how: 'self', path: null, source: { kind: 'none' },
        version: 1, generation: 1, status: 'ok' }, deliverables: [], verdictVersions: [], events: [], review: null,
      warnings: [{ kind: 'newer_version_after_ng', deliverable: 'D1', version: 1, message: 'Add a newer version first.' }] });
    send(404, { error: { code: 'not_found', message: 'Unexpected path: ' + path, retry: 'none' } });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const reply = await cliRun(`http://127.0.0.1:${address.port}`, ['task', 'checklist', 'ok', 'C1', '--note', 'Checked'],
    { HOME: root, XDG_STATE_HOME: root, XDG_CONFIG_HOME: root, ALPACAWORK_RUN: 'R1', ALPACAWORK_RUN_TOKEN: 'a'.repeat(64) });
  assert.equal(reply.code, 0, reply.stderr);
  assert.match(reply.stderr, /^warning: Add a newer version first\.\n$/);
  const result = JSON.parse(reply.stdout);
  assert.equal(result.warnings[0].kind, 'newer_version_after_ng');
});
