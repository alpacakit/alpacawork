import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checklistView, type ChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';

const at = '2026-09-25T00:00:00.000Z';
const result = (seq: number, kind: 'ok' | 'ng', generation: number, run: string): ChecklistEvent => ({ seq, item: 1, kind, at, run, because: null,
  detail: { version: 1, generation, receivedVersion: 1, receivedGeneration: generation, how: 'review', via: kind } });

test('a result sent for an earlier round stays in the history without counting, and senders keep the seat their Run had', () => {
  const events: ChecklistEvent[] = [
    { seq: 1, item: 1, kind: 'added', at, run: 'R1', because: null,
      detail: { text: 'Fits a phone', pass: 'No overflow at 390px', how: 'review', path: null, source: { kind: 'policy', id: null } } },
    result(2, 'ng', 0, 'R2'),
    { seq: 3, item: 1, kind: 'reopened', at, run: 'R1', because: null, detail: { version: 1, generation: 1 } },
    result(4, 'ng', 0, 'R2'),
  ];
  const launch = (model: string) => ({ adapter: 'claude', argv: [], path: '', values: { model }, env: [] });
  const view = checklistView(events, [
    { id: 'R1', role: 'owner', agent: 'claude', launch: launch('opus') },
    { id: 'R2', role: 'worker', agent: 'claude', launch: launch('fable') },
    { id: 'R9', role: 'owner', agent: 'claude', launch: launch('opus') },
  ] as never);
  const [item] = view.groups[0]!.items;
  assert.equal(item!.status, 'unchecked');
  assert.equal(item!.ngs, 1);
  assert.deepEqual(item!.events.map(event => [event.seq, event.counted]), [[1, true], [2, true], [3, true], [4, false]]);
  assert.deepEqual(Object.keys(view.senders).sort(), ['R1', 'R2']);
  assert.equal(view.senders.R2!.role, 'worker');
  assert.equal(view.senders.R2!.modelId, 'fable');
});
