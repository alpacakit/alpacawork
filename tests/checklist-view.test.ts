import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checklistVersion, checklistView, type ChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';

const at = '2026-09-25T00:00:00.000Z';
const result = (seq: number, kind: 'ok' | 'ng', generation: number, run: string): ChecklistEvent => ({ seq, item: 1, kind, at, run, because: null,
  detail: { version: 1, generation, receivedVersion: 1, receivedGeneration: generation, how: 'review', via: kind } });

test('a result sent for an earlier round or after exclusion stays in the history without counting, and senders keep the seat their Run had', () => {
  const events: ChecklistEvent[] = [
    { seq: 1, item: 1, kind: 'added', at, run: 'R1', because: null,
      detail: { text: 'Fits a phone', pass: 'No overflow at 390px', how: 'review', path: null, source: { kind: 'policy', id: null } } },
    result(2, 'ng', 0, 'R2'),
    { seq: 3, item: 1, kind: 'reopened', at, run: 'R1', because: null, detail: { version: 1, generation: 1 } },
    result(4, 'ng', 0, 'R2'),
    { seq: 5, item: 1, kind: 'excluded', at, run: 'R1', because: null, detail: { version: 1, generation: 2, reason: 'Not this time', trigger: 'instruction' } },
    result(6, 'ng', 2, 'R2'),
  ];
  const launch = (model: string) => ({ adapter: 'claude', argv: [], path: '', values: { model }, env: [] });
  const runs = [
    { id: 'R1', role: 'owner', agent: 'claude', launch: launch('opus') },
    { id: 'R2', role: 'worker', agent: 'claude', launch: launch('fable') },
    { id: 'R9', role: 'owner', agent: 'claude', launch: launch('opus') },
  ] as never[];
  const view = checklistView(events, runs);
  const [item] = view.groups[0]!.items;
  assert.equal(item!.status, 'excluded');
  assert.equal(item!.ngs, 1);
  assert.deepEqual(item!.events.map(event => [event.seq, event.uncounted]), [[1, null], [2, null], [3, null], [4, 'earlier'], [5, null], [6, 'excluded']]);
  assert.deepEqual(Object.keys(view.senders).sort(), ['R1', 'R2']);
  assert.equal(view.senders.R2!.role, 'worker');
  assert.equal(view.senders.R2!.modelId, 'fable');
  // A sender read back after a failed read, or one lost, changes the version, so the screen reads the list again.
  assert.equal(checklistVersion(events, runs), '6:R1,R2');
  assert.equal(checklistVersion(events, runs.slice(0, 1)), '6:R1');
  // One sender read back as another is lost names as many, and still another version.
  assert.equal(checklistVersion(events, runs.slice(1, 2)), '6:R2');
});

test('checks under way at the same time share it equally, and a result that did not count or has no start says no time', () => {
  const added = (seq: number, item: number): ChecklistEvent => ({ seq, item, kind: 'added', at, run: 'R1', because: null,
    detail: { text: 'Fits a phone', pass: 'No overflow at 390px', how: 'self', path: null, source: { kind: 'none' } } });
  const minute = (n: number) => new Date(Date.parse(at) + n * 60_000).toISOString();
  const sent = (seq: number, item: number, kind: 'ok' | 'ng', ended: number, started?: number, generation = 0): ChecklistEvent => ({ seq, item, kind,
    at: minute(ended), run: 'R1', because: null, detail: { version: 1, generation, receivedVersion: 1, receivedGeneration: generation, how: 'self', via: kind,
      ...(started !== undefined && { startedAt: minute(started) }) } });
  const view = checklistView([added(1, 1), added(2, 2), added(3, 3), sent(4, 1, 'ng', 10, 0), sent(5, 2, 'ok', 16, 0),
    sent(6, 1, 'ok', 18, 16), sent(7, 1, 'ok', 25, 20, 1), sent(8, 3, 'ok', 30)], []);
  const minutes = view.groups[0]!.items.map(item => item.events.slice(1).map(event => event.tookMs === undefined ? null : event.tookMs / 60_000));
  assert.deepEqual(minutes, [[5, null, 5], [11], [null]]);
});

test('a check is under way from its start until its next event, while its Run works on the round it was asked for', () => {
  const minute = (n: number) => new Date(Date.parse(at) + n * 60_000).toISOString();
  const event = (seq: number, item: number, kind: 'added' | 'reopened', on: number): ChecklistEvent => ({ seq, item, kind, at: minute(on), run: 'R1', because: null,
    detail: kind === 'added' ? { text: 'Fits a phone', pass: 'No overflow at 390px', how: 'review', path: null, source: { kind: 'none' } }
      : { version: 1, generation: 0 } } as ChecklistEvent);
  const run = (id: string, over: object = {}) => ({ id, role: 'worker', agent: 'claude', state: 'running', requestId: `Q${id}`, into: null, started_at: minute(5),
    launch: { adapter: 'claude', argv: [], path: '', values: { model: 'opus' }, env: [] }, ...over });
  const sent = (item: number, by: string, on: number) => ({ item, run: by, at: minute(on) });
  const asked = (item: number, request: string, generation = 0) => ({ item, request, version: 1, generation, at: minute(1) });
  const events = [event(1, 1, 'added', 0), event(2, 2, 'added', 0)];
  const checking = (runs: object[], starts: { sent?: object[]; reviews?: object[] }, of = events) => {
    const all = { sent: [], reviews: [], ...starts } as never, view = checklistView(of, runs as never, all);
    const said = Object.fromEntries(view.groups[0]!.items.flatMap(item => item.checking ? [[item.id, item.checking]] : []));
    // The version the screen reads the list by names the same, so that it reads again as a check begins and ends.
    assert.equal(checklistVersion(of, runs as never, all).split(':')[2] ?? '', Object.entries(said).map(pair => pair.join('@')).join(','));
    for (const by of Object.values(said)) assert.ok(view.senders[by], 'the row can name who checks it');
    return said;
  };
  assert.deepEqual(checking([run('R2')], { sent: [sent(1, 'R2', 6)] }), { C1: 'R2' });
  assert.deepEqual(checking([run('R2')], { reviews: [asked(1, 'QR2'), asked(2, 'QR2')] }), { C1: 'R2', C2: 'R2' }, 'a review names its items');
  assert.deepEqual(checking([run('R2', { state: 'queued', started_at: null })], { reviews: [asked(1, 'QR2')] }), {}, 'not before it reaches the Run');
  assert.deepEqual(checking([run('R2'), run('R3', { state: 'joined', into: 'R2', started_at: null })], { reviews: [asked(1, 'QR3')] }), { C1: 'R2' }, 'a request that joined');
  for (const state of ['succeeded', 'failed', 'stopped'])
    assert.deepEqual(checking([run('R2', { state })], { sent: [sent(1, 'R2', 6)], reviews: [asked(2, 'QR2')] }), {}, `not once its Run is over (${state})`);
  const after = [...events, event(3, 1, 'reopened', 7)];
  assert.deepEqual(checking([run('R2')], { sent: [sent(1, 'R2', 6)], reviews: [asked(1, 'QR2')] }, after), {}, 'neither a start before the last event nor a review of the round before');
  assert.deepEqual(checking([run('R2')], { sent: [sent(1, 'R2', 8)] }, after), { C1: 'R2' });
  assert.deepEqual(checking([run('R2'), run('R3')], { sent: [sent(1, 'R2', 6), sent(1, 'R3', 7)] }), { C1: 'R3' }, 'of two, who began last');
  const late = (by: string) => [...after, { ...result(4, 'ng', 0, by), at: minute(9) }];
  assert.deepEqual(checking([run('R3')], { sent: [sent(1, 'R3', 8)] }, late('R2')), { C1: 'R3' }, 'a late result of the round before, from another Run, ends nothing');
  assert.deepEqual(checking([run('R2')], { sent: [sent(1, 'R2', 8)] }, late('R2')), {}, 'its own result ends its check, counted or not');
  const answered = [...events, { ...result(3, 'ok', 0, 'R2'), at: minute(3) }];
  assert.deepEqual(checking([run('R2', { state: 'failed' }), run('R4', { requestId: 'QR2' })], { reviews: [asked(1, 'QR2'), asked(2, 'QR2')] }, answered), { C2: 'R4' }, 'started again, a review goes on with what it had not answered');
  const other = (on: number) => [...events, { ...result(3, 'ok', 0, 'R3'), at: minute(on) }];
  assert.deepEqual(checking([run('R2')], { reviews: [asked(1, 'QR2')] }, other(3)), { C1: 'R2' }, 'another reviewer answered before the request reached this one');
  assert.deepEqual(checking([run('R2')], { reviews: [asked(1, 'QR2')] }, other(6)), {}, 'and while this one looked');
  assert.deepEqual(checking([run('R2')], { reviews: [asked(1, 'QR2')] }, [...events, { ...result(3, 'ok', 0, 'R2'), at: minute(6) }]), {}, 'its own answer');
  assert.deepEqual(checking([run('R2')], { reviews: [{ ...asked(1, 'QR2'), at: minute(7) }] }, [...events, { ...result(3, 'ok', 0, 'R2'), at: minute(6) }]), { C1: 'R2' }, 'asked again as it works');
});
