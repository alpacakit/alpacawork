/** Which Tasks show a screen message: those set for it, else those its own writes left a record on; nothing in its words decides. */
import { currentTaskLog } from './helpers/control-fixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ControlStore } from '@alpacawork/db';
import { linkRecord, setMessageTasks } from '@alpacawork/backend/test-dist/coordinator/message-tasks.js';
import { call, callerWorkspace, claudeConversation, run } from './coordinator-caller.fixture.ts';

function workspace(t: Parameters<typeof callerWorkspace>[0], words: string, session: string) {
  const w = callerWorkspace(t), head = w.screenRun({ words, session });
  const control = <T>(work: (db: ControlStore['connection']) => T): T => {
    const store = new ControlStore(w.root, { busyTimeoutMs: 1000 });
    try { return store.write(work); } finally { store.close(); }
  };
  const shown = () => control(db => db.prepare(`SELECT t.external_id AS id FROM task_dialogues d JOIN tasks t ON t.id=d.task_uuid
    WHERE d.request_id=? ORDER BY 1`).all(head.requestId).map(row => String(row.id)));
  return { ...w, head, control, shown, env: claudeConversation(session) };
}
const create = async (url: string, project: string, env: Record<string, string>) => (await call(url, ['task', 'new', '--from-user',
  '--parent', project, '--title', 'Written for the message', '--op-id', randomUUID()], env)).task.id as string;

test('a message is shown under the Tasks its writes left a record on, and an URL, an ID or a caused record adds none', async t => {
  const w = workspace(t, 'PWA cache? Reference https://example.test/', 'written');
  const url = await w.start(); await w.startScreenRun(url, w.head);
  assert.deepEqual(w.shown(), [], 'starting the work shows it nowhere');
  const created = await create(url, w.project, w.env);
  assert.equal(currentTaskLog(w.root, created).at(-1)!.actor.message, w.head.requestId);
  assert.deepEqual(w.shown(), [created]);
  w.control(db => linkRecord(db, String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(w.project)!.id),
    { actor: { kind: 'main', provider: 'claude', conversationId: 'written', message: w.head.requestId }, originCauseId: 'L1' }));
  assert.deepEqual(w.shown(), [created], 'a record another record caused says nothing of the message');
});

test('a message still in the queue, which can be withdrawn, goes under no Task', t => {
  const w = callerWorkspace(t), queued = w.screenRun({ words: 'Waiting', session: null, running: false });
  const store = new ControlStore(w.root, { busyTimeoutMs: 1000 });
  try { assert.throws(() => store.write(db => setMessageTasks(db, { message: queued.requestId, tasks: [w.project] })), { code: 'not_found' }); }
  finally { store.close(); }
});

test('the set Tasks stand over the writes, are replaced by setting again after the reply, and name only what exists', async t => {
  const w = workspace(t, 'Explain this', 'set');
  const url = await w.start(); await w.startScreenRun(url, w.head);
  const set = (...options: string[]) => ['coordinator', 'message', 'set', '--message', w.head.requestId, ...options];
  const before = await create(url, w.project, w.env);
  assert.deepEqual(await call(url, set('--tasks', w.project), w.env), { message: w.head.requestId, tasks: [w.project] });
  const after = await create(url, w.project, w.env);
  assert.deepEqual(w.shown(), [w.project], 'neither the earlier nor a later write adds to what was set');
  w.end(w.head);
  // The Run has ended: a person, or a coordinator's later Run, corrects it.
  await call(url, set('--tasks', `${before},${after}`));
  assert.deepEqual(w.shown(), [before, after].sort());
  for (const [options, id] of [[['--tasks', `${before},T99999`], w.head.requestId], [['--none'], randomUUID()], [[], w.head.requestId],
    [['--tasks', before, '--none'], w.head.requestId]] as const)
    assert.equal((await run(url, ['coordinator', 'message', 'set', '--message', id, ...options])).code, 2);
  assert.deepEqual(w.shown(), [before, after].sort(), 'a refused set changes nothing');
  await call(url, set('--none'));
  assert.deepEqual(w.shown(), []);
});
