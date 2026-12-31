/** Request identities own screen records; no registration, timer or exclusive Task ownership replaces turns. */
import { evidenceTest as test } from './helpers/failure-workspace.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ControlStore } from '@alpacawork/db';
import { isCoordinatorRun } from '@alpacawork/contract/run';
import { RunStore } from '@alpacawork/runs';
import { RUN_FILES, runFolder } from '@alpacawork/contract/run';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TaskRepository } from '@alpacawork/backend/test-dist/control/task-store.js';
import { CoordinatorConversation } from '@alpacawork/backend/test-dist/coordinator/conversation.js';
import { deliveredMessages, dialoguesOf, messageForRun, outsideDialogues, resultsOf, sourceMessage, actorWritingTimes } from
  '@alpacawork/backend/test-dist/coordinator/messages.js';
import { createPersonSettings } from '@alpacawork/backend/test-dist/receiver/person-state.js';
import { setMessageTasks } from '@alpacawork/backend/test-dist/coordinator/message-tasks.js';
import { askUser, call, callerWorkspace, claudeConversation, post, run } from './coordinator-caller.fixture.ts';
import { entry, task, time } from './helpers/fake-records.ts';
import { coordinatorRunFor } from './helpers/coordinator-run.ts';

const control = <T>(root: string, work: (db: DatabaseSync) => T): T => {
  const store = new ControlStore(root, { busyTimeoutMs: 1000 });
  try { return store.write(work); } finally { store.close(); }
};
/** A joined Request has both the joined Run reference and the taken receipt of its actual executing Run. */
function joinInput(root: string, head: { id: string }, joined: { id: string }, taken = true) {
  const runs = new RunStore(root, { busyTimeoutMs: 1000 });
  try {
    runs.write(tx => {
      const current = tx.runtimeGet(joined.id)!;
      assert.ok(isCoordinatorRun(current));
      tx.finish({ ...current, state: 'joined', into: head.id,
        ended_at: new Date().toISOString() }, { state: 'missing', text: null });
    });
    if (taken) runs.connection.prepare(`INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,
      content_digest,state,initial,receipt_json) SELECT ?,attempt_id,?,?,'taken',0,'{}' FROM run_attempts WHERE run_no=?`)
      .run(randomUUID(), Number(joined.id.slice(1)), 'a'.repeat(64), Number(head.id.slice(1)));
  } finally { runs.close(); }
}

test('a source Request is the pinned Run own input or a proved taken joined input, never a queued or other Run input', t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: 'A', session: 'head' });
  const joined = w.screenRun({ words: 'B', session: null, running: false });
  const queued = w.screenRun({ words: 'Queued C', session: null, running: false });
  const other = w.screenRun({ words: 'Other Run', session: 'other' });
  joinInput(w.root, head, joined, false);
  control(w.root, db => {
    assert.deepEqual(deliveredMessages(db, head.id), [head.requestId]);
    assert.throws(() => sourceMessage(db, head.id, joined.requestId), { code: 'invalid_input' });
  });
  control(w.root, db => db.prepare(`INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial,receipt_json)
    SELECT ?,attempt_id,?,?,'taken',0,'{}' FROM run_attempts WHERE run_no=?`)
    .run(randomUUID(), Number(joined.id.slice(1)), 'b'.repeat(64), Number(head.id.slice(1))));
  control(w.root, db => {
    assert.deepEqual(deliveredMessages(db, head.id), [head.requestId, joined.requestId]);
    assert.equal(sourceMessage(db, head.id), head.requestId, 'later taken input does not steal an earlier operation record');
    assert.equal(sourceMessage(db, head.id, joined.requestId), joined.requestId);
    for (const id of [queued.requestId, other.requestId, randomUUID()])
      assert.throws(() => sourceMessage(db, head.id, id), { code: 'invalid_input' });
    assert.equal(messageForRun(db, other.id), other.requestId, 'a new Run has its own Request without a previous-Run fallback');
  });
});

test('a dialogue takes its words and answer from its Request and Run; a reply reference links nothing', t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: `Look at ${w.project}`, session: 'head' });
  control(w.root, db => setMessageTasks(db, { message: head.requestId, tasks: [w.project] }));
  w.end(head, 'succeeded', 'Completed answer');
  w.screenRun({ words: 'Follow-up', session: 'reply', replyTo: head.requestId });
  control(w.root, db => assert.deepEqual(dialoguesOf(db, [new TaskRepository(w.root, db).metadataWithHistory(w.project)]), [{ taskId: w.project,
    messageId: head.requestId, at: db.prepare('SELECT submitted_at FROM requests WHERE id=?').get(head.requestId)!.submitted_at,
    words: `Look at ${w.project}`, answer: 'Completed answer' }]));
});

test('a dialogue carries its answer\'s kept file copies while its conversation holds them, so History draws the same images', t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: `Show ${w.project}`, session: 'head' });
  w.end(head, 'succeeded', '![Before](/tmp/before.png)');
  const files = [{ state: 'ready', href: '/tmp/before.png', name: 'before.png', size: 3 }];
  control(w.root, db => {
    setMessageTasks(db, { message: head.requestId, tasks: [w.project] });
    db.prepare("UPDATE runs SET record=json_set(record,'$.answerFiles',json(?)) WHERE id=?").run(JSON.stringify(files), Number(head.id.slice(1)));
    const read = () => dialoguesOf(db, [new TaskRepository(w.root, db).metadataWithHistory(w.project)])[0]!.answerFiles;
    assert.deepEqual(read(), { requestId: head.requestId, files });
    db.prepare("UPDATE coordinator_conversations SET cleared_at=? WHERE id=(SELECT conversation_id FROM runs WHERE id=?)")
      .run(new Date().toISOString(), Number(head.id.slice(1)));
    assert.equal(read(), undefined, 'a cleared conversation\'s copies are swept, so its answer links stay as written');
  });
});

test('real CLI writes after a joined input keep explicit Request ownership and receipts include source identity', async t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: 'Create A', session: 'screen' });
  const joined = w.screenRun({ words: 'Create B', session: null, running: false });
  joinInput(w.root, head, joined);
  const url = await w.start(); await w.startScreenRun(url, head);
  const env = head.env;
  const args = (title: string, id: string, source?: string) => ['task', 'new', '--from-user', '--parent', w.project,
    '--title', title, '--op-id', id, ...(source === undefined ? [] : ['--source-request', source])];
  const a = await call(url, args('A', randomUUID()), env);
  const op = randomUUID(), bArgs = args('B', op, joined.requestId), b = await call(url, bArgs, env);
  const lastActor = async (id: string) => (await call(url, ['task', 'get', '--task', id, '--log', '1'])).task.log.at(-1).actor;
  assert.equal((await lastActor(a.task.id)).message, head.requestId);
  assert.equal((await lastActor(b.task.id)).message, joined.requestId);
  assert.deepEqual(await call(url, bArgs, env), b);
  await assert.rejects(call(url, args('B', op, head.requestId), env), { code: 'idempotency_conflict' });
  const turn = (id: string) => new CoordinatorConversation(w.root).read().turns.find(each => each.id === id)!;
  const working = turn(head.requestId);
  assert.equal(working.result, null);
  assert.deepEqual(working.written!.map(write => write.task), [a.task.id], 'what it has written shows before it ends');
  const invalid = await run(url, args('Invalid source', randomUUID(), randomUUID()), env);
  assert.equal(JSON.parse(invalid.stderr).error.code, 'invalid_input');
  w.end(head);
  assert.deepEqual([turn(head.requestId).written, turn(head.requestId).result!.writes], [undefined, working.written]);
  assert.deepEqual(await call(url, bArgs, env), b, 'an ended screen Run can replay its immutable receipt');
  const result = control(w.root, db => resultsOf(db, [head.requestId, joined.requestId]));
  assert.deepEqual(result.get(head.requestId)!.writes.map(write => write.task), [a.task.id]);
  assert.deepEqual(result.get(joined.requestId)!.writes.map(write => write.task), [b.task.id]);
  assert.deepEqual(result.get(joined.requestId)!.refused, []);
});

test('an ordinary screen reply with no write has an empty successful result', async t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: 'Hello', session: 'screen' });
  const url = await w.start(); await w.startScreenRun(url, head); w.end(head, 'succeeded', 'Hello back');
  const message = new CoordinatorConversation(w.root).read().turns.find(turn => turn.id === head.requestId)!;
  assert.equal(message.answer, 'Hello back'); assert.deepEqual(message.result, { writes: [], refused: [], automations: [] });
});

test('input validation and authorization failures on an existing Task preserve their actual Problem on the screen Request', async t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: `Update ${w.project}`, session: 'screen' });
  const url = await w.start(); await w.startScreenRun(url, head);
  const headers = head.headers;
  const invalid = await post(url, '/api/commands/task/update', { task: w.project, title: 'Missing expected hash' }, headers);
  assert.equal(invalid.status, 400);
  const opId = randomUUID();
  const forbidden = await post(url, '/api/commands/task/report', { task: w.project, state: 'doing', expectedTaskHash: 'a'.repeat(64) },
    { ...headers, 'X-Alpacawork-Op-Id': opId });
  assert.equal(forbidden.status, 403);
  const results = control(w.root, db => resultsOf(db, [head.requestId])).get(head.requestId)!;
  assert.deepEqual(results.writes, []);
  assert.deepEqual(results.refused, [{ task: w.project, ...invalid.body.error }, { task: w.project, ...forbidden.body.error }]);
});

test('an HTTP operation waiting across a same-session Run change records its refusal only on the pinned Request', async t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: 'Change title A', session: 'shared-screen' });
  const next = w.screenRun({ words: 'Change title B', session: 'shared-screen', running: false });
  const url = await w.start(); await w.startScreenRun(url, head);
  const shown = (await call(url, ['task', 'get', '--task', w.project])).task;
  let entered!: () => void, release!: () => void;
  const admitted = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  const original = ControlStore.prototype.writeOperationAsync, opId = randomUUID();
  t.mock.method(ControlStore.prototype, 'writeOperationAsync', async function (this: ControlStore,
    ...args: Parameters<ControlStore['writeOperationAsync']>) {
    if (args[0].opId === opId) { entered(); await gate; }
    return original.apply(this, args);
  });
  const pending = post(url, '/api/commands/task/update', { task: w.project, title: 'Must not reach B', expectedTaskHash: shown.hash },
    { ...head.headers, 'X-Alpacawork-Op-Id': opId });
  await admitted;
  try {
    w.end(head);
    const runs = new RunStore(w.root, { busyTimeoutMs: 1000 });
    try { runs.write(tx => tx.update({ ...tx.runtimeGet(next.id)!, state: 'running', started_at: new Date().toISOString() })); }
    finally { runs.close(); }
  } finally { release(); }
  const rejected = await pending;
  assert.equal(rejected.status, 403); assert.equal(rejected.body.error.reason.kind, 'coordinator_run_not_running');
  const results = control(w.root, db => resultsOf(db, [head.requestId, next.requestId]));
  assert.deepEqual(results.get(head.requestId), { writes: [], refused: [{ task: w.project, ...rejected.body.error }], automations: [] });
  assert.deepEqual(results.get(next.requestId), { writes: [], refused: [], automations: [] });
  assert.equal((await call(url, ['task', 'get', '--task', w.project])).task.hash, shown.hash);
});

test('a refused mutation and later async mutation keep their separate Request records', async t => {
  const { Problem } = await import('@alpacawork/core');
  const { ControlTaskCommands } = await import('@alpacawork/backend/test-dist/control/task-commands.js');
  const { setTimeout: delay } = await import('node:timers/promises');
  const w = callerWorkspace(t), head = w.screenRun({ words: 'Audit concurrency', session: 'audit-race' });
  const url = await w.start(); await w.startScreenRun(url, head);
  const a = (await call(url, ['task', 'new', '--parent', w.project, '--title', 'A'])).task;
  const b = (await call(url, ['task', 'new', '--parent', w.project, '--title', 'B'])).task;
  let aEntered!: () => void, releaseA!: () => void, bEntered!: () => void, releaseB!: () => void;
  const aStarted = new Promise<void>(resolve => { aEntered = resolve; }), gateA = new Promise<void>(resolve => { releaseA = resolve; });
  const bStarted = new Promise<void>(resolve => { bEntered = resolve; }), gateB = new Promise<void>(resolve => { releaseB = resolve; });
  const original = ControlTaskCommands.prototype.update;
  t.mock.method(ControlTaskCommands.prototype, 'update', async function (this: InstanceType<typeof ControlTaskCommands>,
    ...args: Parameters<InstanceType<typeof ControlTaskCommands>['update']>) {
    const input = args[0] as { title?: string };
    if (input.title === 'Reject A') { aEntered(); await gateA; throw new Problem('conflict', 'A refused', undefined,
      { reason: { kind: 'task_changed_reload_before_review' } }); }
    if (input.title === 'Block B') { bEntered(); await gateB; }
    return original.apply(this, args);
  });
  const headers = head.headers;
  const first = post(url, '/api/commands/task/update', { task: a.id, title: 'Reject A', expectedTaskHash: a.hash }, headers);
  await aStarted;
  const second = post(url, '/api/commands/task/update', { task: b.id, title: 'Block B', expectedTaskHash: b.hash }, headers);
  await delay(100); releaseA();
  try { await bStarted; assert.equal((await first).status, 409); }
  finally { releaseB(); }
  const rejected = await first, succeeded = await second;
  assert.equal(rejected.status, 409); assert.equal(succeeded.status, 200);
  const result = control(w.root, db => resultsOf(db, [head.requestId])).get(head.requestId)!;
  assert.deepEqual(result.refused, [{ task: a.id, ...rejected.body.error }]);
  assert.deepEqual(result.writes.map(write => write.task), [b.id]);
});


test('an admitted refusal survives quiesce and drained observes its durable Problem snapshot', async t => {
  const { Problem } = await import('@alpacawork/core');
  const { ControlTaskCommands } = await import('@alpacawork/backend/test-dist/control/task-commands.js');
  const { setTimeout: delay } = await import('node:timers/promises');
  const w = callerWorkspace(t), head = w.screenRun({ words: 'Audit during quiesce', session: 'audit-quiesce' });
  const url = await w.start(); await w.startScreenRun(url, head);
  const task = (await call(url, ['task', 'new', '--parent', w.project, '--title', 'Refused during drain'])).task;
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(ControlTaskCommands.prototype, 'update', async () => {
    entered(); await gate; throw new Problem('conflict', 'Refused during drain', undefined,
      { reason: { kind: 'task_changed_reload_before_review' } });
  });
  const first = post(url, '/api/commands/task/update', { task: task.id, title: 'Rejected', expectedTaskHash: task.hash },
    head.headers);
  await started;
  let drainedReturned = false, savedWhenDrained = 0;
  const draining = fetch(new URL('/api/runtime/quiesce', url), { method: 'POST' }).then(response => {
    drainedReturned = true;
    savedWhenDrained = control(w.root, db => resultsOf(db, [head.requestId])).get(head.requestId)!.refused.length;
    return response;
  });
  try { await delay(100); assert.equal(drainedReturned, false, 'drained must wait for the admitted operation and its audit'); }
  finally { release(); }
  const rejected = await first, drained = await draining;
  assert.equal(rejected.status, 409); assert.equal(drained.status, 200);
  assert.equal((await drained.json()).state, 'drained');
  assert.equal(savedWhenDrained, 1, 'the original admission includes durable refusal recording');
  const result = control(w.root, db => resultsOf(db, [head.requestId])).get(head.requestId)!;
  assert.deepEqual(result, { writes: [], refused: [{ task: task.id, ...rejected.body.error }], automations: [] });
});

test('an already delivered reply reference remains readable while another input referencing it has an uncertain receipt', async t => {
  const w = callerWorkspace(t), source = w.screenRun({ words: 'Original source', session: 'original-source' });
  w.end(source, 'succeeded', 'Original full answer');
  const head = w.screenRun({ words: 'A references the original source', session: 'reply-head', replyTo: source.requestId });
  const pending = w.screenRun({ words: 'B references the same source', session: null, replyTo: source.requestId, running: false });
  const inputId = randomUUID();
  control(w.root, db => db.prepare(`INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial,receipt_json)
    SELECT ?,attempt_id,?,?,'uncertain',0,'{}' FROM run_attempts WHERE run_no=?`)
    .run(inputId, Number(pending.id.slice(1)), 'a'.repeat(64), Number(head.id.slice(1))));
  const url = await w.start(); await w.startScreenRun(url, head);
  const reply = await call(url, ['coordinator', 'reply', 'get', '--message', source.requestId], head.env);
  assert.equal(reply.text, 'Original full answer', 'pending B cannot revoke the already delivered reference of A');
  control(w.root, db => {
    assert.equal(db.prepare('SELECT state FROM run_inputs WHERE input_id=?').get(inputId)!.state, 'uncertain',
      'reading through A does not invent a delivery receipt for B');
    assert.deepEqual(deliveredMessages(db, head.id), [head.requestId]);
  });
});

test('message result lookup uses indexes for both disjoint canonical authors',async t=>{
  const w=callerWorkspace(t),screen=w.screenRun({words:'Index result source',session:'indexed'});
  const original=DatabaseSync.prototype.prepare,plans:string[][]=[];
  t.mock.method(DatabaseSync.prototype,'prepare',function(this:DatabaseSync,sql:string){
    if(sql.startsWith('SELECT id,request_id,task,words FROM (')){
      const explain=original.call(this,'EXPLAIN QUERY PLAN '+sql);plans.push(explain.all(JSON.stringify([screen.requestId]),JSON.stringify([screen.requestId])).map(row=>String(row.detail)));
    }
    return original.call(this,sql);
  });
  const result=control(w.root,db=>resultsOf(db,[screen.requestId]));assert.deepEqual(result.get(screen.requestId),{writes:[],refused:[],automations:[]});
  assert.equal(plans.length,1);const plan=plans[0]!.join('\n');
  assert.match(plan,/SEARCH l USING INDEX task_log_message/);assert.match(plan,/SEARCH q USING INDEX requests_message/);
  assert.doesNotMatch(plan,/SCAN [lq](?:\s|$)/m);
});

test('an independent quoted Task note retains its dialogue, apart from a Request author quote',t=>{
  const w=callerWorkspace(t);
  control(w.root,db=>{
    const task=db.prepare('SELECT id FROM tasks WHERE external_id=?').get(w.project)!;
    const ordinal=db.prepare('SELECT coalesce(max(ordinal),-1)+1 n FROM task_log WHERE task_id=?').get(task.id!)!.n;
    const entry={id:'independent-external-quote',kind:'reported',at:new Date().toISOString(),title:'Separate legitimate note',description:null,
      fromState:null,toState:null,actor:{kind:'main',provider:'codex',conversationId:'outside',quote:'Independent quoted words'}};
    db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run(entry.id,task.id!,ordinal!,JSON.stringify(entry));
    assert.deepEqual(dialoguesOf(db,[new TaskRepository(w.root, db).metadataWithHistory(w.project)]).find(row=>row.messageId===entry.id),
      {taskId:w.project,messageId:entry.id,at:entry.at,words:entry.actor.quote,answer:null});
  });
});

test('an answer offers its steps when its Run began one, even when an unreadable line left its latest steps empty, and only then', t => {
  const w = callerWorkspace(t), worked = w.screenRun({ words: 'Check', session: 'worked' }), quiet = w.screenRun({ words: 'Hi', session: 'quiet' });
  const at = new Date().toISOString();
  const activity = (run: { id: string }, counts: { stepEvents: number; stepsStarted?: number }) => {
    mkdirSync(runFolder(w.root, run.id), { recursive: true });
    writeFileSync(join(runFolder(w.root, run.id), RUN_FILES.activity), JSON.stringify({ at, kind: 'output', toolName: null, doing: null,
      note: null, context: null, steps: [], ...counts }));
  };
  // A step began, then a line that could not be read dropped it from the latest steps.
  activity(worked, { stepEvents: 2, stepsStarted: 1 });
  // Words alone: the Run's end settled nothing it began, though an end was counted.
  activity(quiet, { stepEvents: 1, stepsStarted: 0 });
  w.end(worked, 'succeeded', 'Checked'); w.end(quiet, 'succeeded', 'Hello');
  const turns = new CoordinatorConversation(w.root).read().turns;
  assert.equal(turns.find(turn => turn.id === worked.requestId)?.workedBy, worked.id);
  assert.equal(turns.find(turn => turn.id === quiet.requestId)?.workedBy, undefined);
});

const outsideActor = (conversationId: string, quote?: string, provider: 'claude' | 'codex' = 'claude') => ({
  actor: { kind: 'main' as const, provider, conversationId, ...(quote === undefined ? {} : { quote }) },
});
const relayedWords = (target: Parameters<typeof outsideDialogues>[0], heard?: readonly number[]) =>
  outsideDialogues(target, heard).map(({ messageId, words }) => [messageId, words]);

test('an outside conversation relaying one thing said with several quoted writes shows it once', () => {
  const relayed = task('T1', { log: [
    entry('L1', 1, { kind: 'created', ...outsideActor('C1', 'Fix it') }),
    entry('L2', 2, { kind: 'responsible_changed', ...outsideActor('C1', 'Fix it') }),
    entry('L3', 3, { kind: 'body_updated', ...outsideActor('C1') }),
    entry('L4', 4, { kind: 'request_accepted', ...outsideActor('C1', 'Fix it') }),
    entry('L5', 5, { kind: 'linked' }),
    entry('L6', 6, { kind: 'body_updated', ...outsideActor('C1', 'Fix it') }),
    entry('L7', 7, { kind: 'reported', title: 'Fixed' }),
    entry('L8', 8, { kind: 'body_updated', ...outsideActor('C1', 'Fix it') }),
    entry('L9', 9, { kind: 'body_updated', ...outsideActor('C1', 'And the title') }),
    entry('L10', 10, { kind: 'body_updated', ...outsideActor('C1', 'And the title', 'codex') }),
    entry('L11', 11, { kind: 'request_accepted', ...outsideActor('C1', 'Only a request') }),
    entry('L12', 12, { kind: 'body_updated', ...outsideActor('C1', 'Shorter') }),
    entry('L14', 14, { kind: 'body_updated', ...outsideActor('C1', 'Shorter') }),
    entry('L15', 15, { kind: 'reported', title: 'Its own note', ...outsideActor('C1') }),
    entry('L16', 16, { kind: 'body_updated', ...outsideActor('C1', 'Shorter') }),
    entry('L17', 17, { kind: 'body_updated', ...outsideActor('C1', 'Again') }),
    entry('L18', 18, { kind: 'body_updated', ...outsideActor('C1', 'Again') }),
  ] });
  // A screen message or its answer between two writes is something heard, as a record that says something is; one at
  // the same instant as a write cannot be ordered, so the words show again.
  assert.deepEqual(relayedWords(relayed, [Date.parse(time(13)), Date.parse(time(17))]),
    [['L1', 'Fix it'], ['L8', 'Fix it'], ['L9', 'And the title'], ['L10', 'And the title'], ['L12', 'Shorter'], ['L14', 'Shorter'],
      ['L16', 'Shorter'], ['L17', 'Again'], ['L18', 'Again']]);
});

test('outsideDialogues suppresses duplicate Dialogues when a quoted answer owns the same user words', () => {
  const answered = task('T1', { log: [
    // An earlier utterance remains in `said` so later answers cannot accidentally pop an unrelated Dialogue.
    entry('U0', 1, { kind: 'body_updated', ...outsideActor('C1', '0-Earlier') }),
    entry('R0', 2, { kind: 'reported', title: 'Question asked' }),
    // A quoted answer alone displays its own quote and must not emit a separate Dialogue.
    entry('A1', 3, { kind: 'answered', questionId: 'Q1', ...outsideActor('C1', '1-Option A') }),
    // A following write relaying the same words must not emit a Dialogue either.
    entry('U1', 4, { kind: 'body_updated', ...outsideActor('C1', '1-Option A') }),
    // A preceding write relaying the same words has its provisional Dialogue retracted once answered arrives,
    // and a second quoted answer with the same words must not pop an earlier utterance's Dialogue.
    entry('U2', 5, { kind: 'body_updated', ...outsideActor('C1', '2-Option B') }),
    entry('A2', 6, { kind: 'answered', questionId: 'Q2', ...outsideActor('C1', '2-Option B') }),
    entry('A2b', 7, { kind: 'answered', questionId: 'Q2b', ...outsideActor('C1', '2-Option B') }),
    // Separate utterances with the same text separated by another record keep the earlier Dialogue.
    entry('U3', 8, { kind: 'body_updated', ...outsideActor('C1', '1-Option A') }),
    entry('R1', 9, { kind: 'reported', title: 'Next question' }),
    entry('A3', 10, { kind: 'answered', questionId: 'Q3', ...outsideActor('C1', '1-Option A') }),
    // An unquoted answer does not carry the user's words, so an earlier quoted write keeps its Dialogue.
    entry('U4', 11, { kind: 'body_updated', ...outsideActor('C1', '3-Option C') }),
    entry('A4', 12, { kind: 'answered', questionId: 'Q4', ...outsideActor('C1') }),
  ] });
  assert.deepEqual(relayedWords(answered), [['U0', '0-Earlier'], ['U3', '1-Option A'], ['U4', '3-Option C']]);
});

test('answering a question via screen Run token or outside coordinator quote does not duplicate History entries', async t => {
  type HistoryEvent = { kind: string; id: string; answers?: string; author?: { kind: string }; message?: string; quote?: string; turn?: { key: string; part: string } };
  const w = callerWorkspace(t);
  const first = await askUser(w.root, w.project, 'claude');
  const second = await askUser(w.root, w.project, 'claude');
  const head = w.screenRun({ words: '1-Option A', session: null,
    answers: [{ task: first.task, question: first.question }] });
  const url = await w.start();
  await w.startScreenRun(url, head);

  const answerQuestion = (target: { task: string; question: string }, name: string, text: string, env: NodeJS.ProcessEnv, extra: string[] = []) =>
    call(url, ['task', 'answer', '--task', target.task, '--question', target.question, '--instruction-file', w.file(name, text), ...extra], env);
  const historyEvents = async (taskId: string): Promise<HistoryEvent[]> =>
    (await (await fetch(new URL(`/api/task/history?task=${taskId}&mode=latest`, url))).json()).events;

  // Screen coordinator with only ALPACAWORK_COORDINATOR_TOKEN (no provider session env), omitting --source-request
  // and explicitly linking the message via coordinator message set.
  await answerQuestion(first, 'screen-answer.txt', '1-Option A', head.env);
  await call(url, ['coordinator', 'message', 'set', '--message', head.requestId, '--tasks', first.task], head.env);
  w.end(head, 'succeeded', 'Answered the question.');

  const firstEvents = await historyEvents(first.task);
  const screenDialogue = firstEvents.find(e => e.kind === 'dialogue' && e.id === head.requestId);
  const screenAnswer = firstEvents.find(e => e.kind === 'answer' && e.answers === first.question);
  assert.ok(screenDialogue, 'screen dialogue is recorded');
  assert.ok(screenAnswer, 'screen answer is recorded');
  assert.equal(screenAnswer.author?.kind, 'main');
  assert.equal(screenAnswer.message, head.requestId);
  assert.equal(screenDialogue.turn?.key, head.requestId);
  assert.equal(screenDialogue.turn?.part, 'ask');
  assert.equal(screenAnswer.turn?.key, head.requestId, 'screen dialogue and answer share one turn so History folds them');

  // Outside coordinator quoting the user's answer across an update and task answer.
  const outsideEnv = claudeConversation('outside-answer-session');
  const taskBefore = await call(url, ['task', 'get', '--task', second.task], outsideEnv);
  const valuesFile = w.file('outside-values.json', JSON.stringify({ notes: 'Recorded preference' }));
  await call(url, ['task', 'update', '--task', second.task, '--values-file', valuesFile,
    '--expected-task-hash', taskBefore.task.hash, '--quote', '1-Option B'], outsideEnv);
  await answerQuestion(second, 'outside-answer.txt', '1-Option B', outsideEnv, ['--quote', '1-Option B']);

  const secondEvents = await historyEvents(second.task);
  const outsideDialoguesFound = secondEvents.filter(e => e.kind === 'dialogue');
  const outsideAnswers = secondEvents.filter(e => e.kind === 'answer' && e.answers === second.question);
  assert.equal(outsideDialoguesFound.length, 0, 'quoted outside answer must not also emit a dialogue row');
  assert.equal(outsideAnswers.length, 1);
  assert.equal(outsideAnswers[0]!.author?.kind, 'main');
  assert.equal(outsideAnswers[0]!.quote, '1-Option B');
});

test('the owner is told when the user began writing and sent what it is given, as an answer and as a request', async t => {
  const w = callerWorkspace(t);
  const asked = await askUser(w.root, w.project, 'claude'), other = await askUser(w.root, w.project, 'claude');
  const head = w.screenRun({ words: '1-Option A', session: null, submittedAt: '2026-01-01T00:09:30.250Z',
    answers: [{ task: asked.task, question: asked.question }], about: { beganAt: '2026-01-01T00:08:10.500Z' } });
  await createPersonSettings(w.root).save({ timezone: 'Asia/Tokyo' }, null);
  const url = await w.start();
  await w.startScreenRun(url, head);
  const read = (task: string) => call(url, ['task', 'get', '--task', task, '--runs', '1'], head.env);
  const assertTold = (runId: string) => {
    const runs = new RunStore(w.root, { busyTimeoutMs: 1000 });
    try {
      assert.equal(runs.getText(runId)!.prompt!
        .split('The user began writing at 2026-01-01T09:08:10+09:00 and sent it at 2026-01-01T09:09:30+09:00.').length, 2, 'told once');
      assert.match(runs.getText(runId)!.prompt!, /Below are the records as of \S+T\d\d:\d\d:\d\d\+09:00, when/);
    } finally { runs.close(); }
  };
  await call(url, ['task', 'answer', '--task', asked.task, '--question', asked.question,
    '--instruction-file', w.file('answer.txt', '1-Option A')], head.env);
  const answered = await read(asked.task);
  assertTold(answered.runs[0].id);
  assert.match(answered.agents[0].startedAt, /\+09:00$/, 'what the CLI prints is in the same time zone');
  const { task, agents } = await read(other.task);
  const requested = await call(url, ['task', 'request', '--task', other.task, '--instruction-file', w.file('more.txt', 'More'),
    '--expected-placement-revision', String(agents[0].revision), '--expected-task-hash', task.hash], head.env);
  assertTold(requested.outcome.request.runId);
});

test('the coordinator and an owner are told the same times; a message sent again keeps the times of the first one, and a beginning after the sending is not told', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T00:09:30Z') });
  const w = callerWorkspace(t), conversation = new CoordinatorConversation(w.root), conversationId = conversation.read().id;
  await createPersonSettings(w.root).save({ timezone: 'Asia/Tokyo' }, null);
  const ask = (beganAt?: string, retryOf?: string) => {
    const id = randomUUID();
    conversation.ask({ conversationId, id, text: 'Words', attachments: [], beganAt, retryOf });
    return id;
  };
  const promptOf = (message: string) => {
    const store = new RunStore(w.root, { busyTimeoutMs: 1000 });
    try { return store.getText(coordinatorRunFor(store, message).id)!.prompt!; } finally { store.close(); }
  };
  const told = (message: string) => {
    const times = control(w.root, db => actorWritingTimes(db, { kind: 'main', message }, 'Asia/Tokyo'));
    const store = new RunStore(w.root, { busyTimeoutMs: 1000 });
    try {
      const { prompt } = store.getText(coordinatorRunFor(store, message).id)!;
      assert.equal(prompt!.split('\n').find(line => line.startsWith('The user ')), times);
    } finally { store.close(); }
    return times;
  };
  const first = ask('2026-01-01T00:08:10.500Z');
  const runs = new RunStore(w.root, { busyTimeoutMs: 1000 });
  try {
    runs.write(tx => tx.update({ ...coordinatorRunFor(runs, first, tx), state: 'running', started_at: new Date().toISOString() }));
    runs.write(tx => tx.finish({ ...coordinatorRunFor(runs, first, tx), state: 'failed', reason: 'exit',
      ended_at: new Date().toISOString() }, { state: 'missing', text: null }));
  } finally { runs.close(); }
  t.mock.timers.tick(60_000);
  const again = ask('2026-01-01T00:08:10.500Z', first);
  assert.equal(told(again), 'The user began writing at 2026-01-01T09:08:10+09:00 and sent it at 2026-01-01T09:09:30+09:00.');
  assert.match(promptOf(again), /The user sent this message again/, 'the agent hears that an earlier run took it');
  assert.doesNotMatch(promptOf(first), /sent this message again/);
  assert.equal(told(ask('2026-01-01T00:20:00.000Z')), 'The user sent it at 2026-01-01T09:10:30+09:00.');
});
