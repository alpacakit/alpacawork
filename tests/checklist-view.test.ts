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

test('every kind of checklist event other than a result has its words on the screen in every language', () => {
  const kinds = checklistEventSchema.options.flatMap(({ shape: { kind } }) => 'options' in kind ? kind.options : [...kind.values]).filter(kind => kind !== 'ok' && kind !== 'ng');
  const locales = new URL('../packages/i18n/src/locales/', import.meta.url);
  for (const language of readdirSync(locales)) {
    const words = JSON.parse(readFileSync(new URL(`${language}/reader.json`, locales), 'utf8')).turns.checklist.event;
    assert.deepEqual(Object.keys(words).sort(), [...kinds].sort(), language);
  }
});
