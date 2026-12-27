import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlStore } from '@alpacawork/db';
import { databaseEstimateExamples } from '@alpacawork/backend/test-dist/control/estimate-examples.js';
import { createOriginal, copyWorkspace, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';

test('estimate reads settle time ties by Task number and read only the History of Tasks estimated under the condition', t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-estimate-reads-')));
  const original = createOriginal({ tasks: 8, logs: 8, runs: 28, seed: 'estimate-reads' }, join(directory, 'cache'));
  const root = join(directory, 'workspace');
  copyWorkspace(original.root, root);
  const control = new ControlStore(root, { busyTimeoutMs: 1000 });
  t.after(() => {
    control.close();
    removeWorkspace(root);
    removeWorkspace(original.root);
    rmSync(directory, { recursive: true, force: true });
  });
  const selected = control.write(db => {
    const tasks = db.prepare(`SELECT t.id,t.external_id FROM tasks t WHERE t.kind='task'
      AND (SELECT count(*) FROM runs r WHERE r.task_id=t.external_id)>=3 ORDER BY t.number LIMIT 5`).all();
    assert.equal(tasks.length, 5);
    const insert = db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)');
    for (const [index, task] of tasks.entries()) {
      let ordinal = Number(db.prepare('SELECT max(ordinal) n FROM task_log WHERE task_id=?').get(String(task.id))!.n) + 1;
      if (index === 4) {
        const id = 'broken-old-estimate';
        insert.run(id, String(task.id), ordinal, JSON.stringify({ id, kind: 'invalid-history-kind',
          at: '2026-11-01T00:00:00.000Z', toState: 'done' }));
        continue;
      }
      const runs = db.prepare('SELECT record FROM runs WHERE task_id=? ORDER BY id LIMIT 3')
        .all(String(task.external_id)).map(row => JSON.parse(String(row.record)));
      for (const [position, run] of runs.entries()) {
        const id = `estimate-${index}-${position}`;
        insert.run(id, String(task.id), ordinal++, JSON.stringify({ id, kind: 'reported',
          at: `2026-11-01T00:0${position}:00.000Z`, title: 'Synthetic estimate', description: null,
          actor: { kind: 'placement', placementId: run.placementId }, fromState: 'doing', toState: 'doing',
          estimateMinutes: 20, runId: run.id }));
      }
      const id = `estimate-handoff-${index}`;
      insert.run(id, String(task.id), ordinal, JSON.stringify({ id, kind: 'reported',
        at: '2026-11-01T00:10:00.000Z', title: 'Synthetic handoff', description: null,
        actor: { kind: 'human' }, fromState: 'doing', toState: 'done' }));
    }
    return tasks.map(task => String(task.external_id));
  });
  const result = control.read(db => databaseEstimateExamples(root, db, { agent: 'fixture', values: {} }));
  assert.deepEqual(result.examples.map(example => example.taskId), selected.slice(0, 3));
  control.write(db => {
    const move = db.prepare("UPDATE runs SET record=json_set(record,'$.agent','other-agent') WHERE task_id=?");
    for (const task of selected.slice(0, 3)) move.run(task);
  });
  // Fewer than three match. The broken Task has Runs of the condition but no estimate from them, so its History stays unread.
  const few = () => control.read(db => databaseEstimateExamples(root, db, { agent: 'fixture', values: {} }));
  assert.deepEqual(few().examples.map(example => example.taskId), [selected[3]]);
  control.write(db => {
    const run = db.prepare('SELECT t.id AS task_id,r.id FROM runs r JOIN tasks t ON t.external_id=r.task_id WHERE r.task_id=? LIMIT 1').get(selected[4]!)!;
    const ordinal = Number(db.prepare('SELECT max(ordinal) n FROM task_log WHERE task_id=?').get(String(run.task_id))!.n) + 1;
    db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('late-estimate', String(run.task_id), ordinal,
      JSON.stringify({ id: 'late-estimate', kind: 'reported', at: '2026-11-01T00:00:00.000Z', estimateMinutes: 20, runId: `R${run.id}` }));
  });
  assert.throws(few, /invalid|decode|stored|kind/i, 'broken History of a Task with a matching estimate is still observed');
});
