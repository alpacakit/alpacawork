import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { checklistEventSchema } from '@alpacawork/contract';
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

test('every kind of checklist event other than a result has its words on the screen in every language', () => {
  const kinds = checklistEventSchema.options.flatMap(({ shape: { kind } }) => 'options' in kind ? kind.options : [...kind.values]).filter(kind => kind !== 'ok' && kind !== 'ng');
  const locales = new URL('../packages/i18n/src/locales/', import.meta.url);
  for (const language of readdirSync(locales)) {
    const words = JSON.parse(readFileSync(new URL(`${language}/reader.json`, locales), 'utf8')).turns.checklist.event;
    assert.deepEqual(Object.keys(words).sort(), [...kinds].sort(), language);
  }
});

test('elapsed time belongs to the counted result of each item and round', () => {
  const definition = { text: 'Reviewed', pass: 'Accepted by the reviewer', how: 'review', path: null, source: { kind: 'none' } } as const;
  const time = (ms: number) => new Date(Date.parse(at) + ms).toISOString();
  const start = (seq: number, item: number, generation: number, ms: number): ChecklistEvent =>
    ({ seq, item, run: 'R1', kind: 'started', at: time(ms), because: null, detail: { version: 1, generation } });
  const finish = (seq: number, item: number, kind: 'ok' | 'ng', generation: number, ms: number): ChecklistEvent =>
    ({ ...result(seq, kind, generation, 'R2'), item, at: time(ms) });
  const events: ChecklistEvent[] = [
    { seq: 1, item: 1, kind: 'added', at, run: 'R1', because: null, detail: definition },
    { seq: 2, item: 2, kind: 'added', at, run: 'R1', because: null, detail: definition },
    start(3, 1, 0, 100),
    start(4, 2, 0, 200),
    finish(5, 1, 'ng', 0, 400),
    start(6, 1, 1, 500),
    finish(7, 1, 'ok', 0, 550),
    finish(8, 2, 'ok', 0, 700),
    finish(9, 1, 'ok', 1, 800),
    start(10, 1, 1, 900),
    { seq: 11, item: 1, kind: 'reopened', at: time(1000), run: 'R1', because: null, detail: { version: 1, generation: 1 } },
    finish(12, 1, 'ok', 2, 1100),
    start(13, 1, 2, 1200),
    { seq: 14, item: 1, kind: 'excluded', at: time(1300), run: 'R1', because: null,
      detail: { version: 1, generation: 2, reason: 'Out of scope', trigger: 'found' } },
    finish(15, 1, 'ok', 2, 1400),
  ];

  const first = checklistView(events.slice(0, 7), []).groups[0]!.items[0]!;
  assert.equal(first.startedAt, time(500), 'an earlier result leaves the current round open');
  const [one, two] = checklistView(events, []).groups[0]!.items;
  assert.equal(one!.startedAt, undefined);
  assert.equal(one!.tookMs, 600);
  assert.deepEqual(one!.events.filter(event => event.kind === 'ok' || event.kind === 'ng').map(event => ({
    uncounted: event.uncounted, took: event.took,
  })), [
    { uncounted: null, took: { from: time(100), ms: 300 } },
    { uncounted: 'earlier', took: undefined },
    { uncounted: null, took: { from: time(500), ms: 300 } },
    { uncounted: null, took: undefined },
    { uncounted: 'excluded', took: undefined },
  ]);
  assert.equal(two!.tookMs, 500);
  assert.deepEqual(two!.events.at(-1)!.took, { from: time(200), ms: 500 });
});
