/** A done report waits for the Task's checklist: each item passed or set aside; a question does not. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ControlStore } from '@alpacawork/db';
import { appendChecklistEvent, type NewChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { taskFlow } from './task-flow.fixture.ts';

test('a done report is refused while a checklist item is unchecked or NG, naming them; a question still goes', async t => {
  const f = await taskFlow(t);
  const task = await f.task('Finish with checks'), seat = await f.work(task);
  const control = new ControlStore(f.root); t.after(() => control.close());
  const at = new Date().toISOString(), pin = { version: 1, generation: 0 };
  const send = (event: Omit<NewChecklistEvent, 'at' | 'run' | 'because'>) => control.write(db => appendChecklistEvent(db,
    String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(seat.id)!.id), { ...event, at, run: null, because: null } as NewChecklistEvent));
  for (const item of [1, 2]) send({ kind: 'added', item, detail: { text: `Check ${item}`, pass: 'It holds', how: 'self', path: null, source: { kind: 'none' } } });
  const refused = (items: string) => (error: { code: string; reason?: { kind: string; items?: string } }) =>
    error.code === 'invalid_input' && error.reason?.kind === 'checklist_unsettled' && error.reason.items === items;
  const before = await f.get(seat.id);
  await assert.rejects(f.report(seat, 'done'), refused('C1, C2'));
  assert.equal((await f.get(seat.id)).hash, before.hash, 'a refused done report writes nothing');
  send({ kind: 'ok', item: 1, detail: { ...pin, receivedVersion: 1, receivedGeneration: 0, how: 'self', via: 'ok' } });
  send({ kind: 'ng', item: 2, detail: { ...pin, receivedVersion: 1, receivedGeneration: 0, how: 'self', via: 'ng', note: 'Fails' } });
  await assert.rejects(f.report(seat, 'done'), refused('C2'));
  // What cannot be settled is the user's to decide: the question is not held back by the checklist.
  const question = await f.ask(seat, 'user');
  assert.ok((await f.get(seat.id)).meta.log.some(entry => entry.id === question && entry.kind === 'asked'));
});

test('a done report goes once every item is OK or set aside', async t => {
  const f = await taskFlow(t);
  const task = await f.task('Finish when settled'), seat = await f.work(task);
  const control = new ControlStore(f.root); t.after(() => control.close());
  const at = new Date().toISOString(), pin = { version: 1, generation: 0 };
  const send = (event: Omit<NewChecklistEvent, 'at' | 'run' | 'because'>) => control.write(db => appendChecklistEvent(db,
    String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(seat.id)!.id), { ...event, at, run: null, because: null } as NewChecklistEvent));
  for (const item of [1, 2]) send({ kind: 'added', item, detail: { text: `Check ${item}`, pass: 'It holds', how: 'self', path: null, source: { kind: 'none' } } });
  send({ kind: 'ok', item: 1, detail: { ...pin, receivedVersion: 1, receivedGeneration: 0, how: 'self', via: 'ok' } });
  send({ kind: 'excluded', item: 2, detail: { ...pin, reason: 'No longer applies', trigger: 'found' } });
  await f.report(seat, 'done');
  assert.equal((await f.get(seat.id)).meta.baseState, 'done');
});
