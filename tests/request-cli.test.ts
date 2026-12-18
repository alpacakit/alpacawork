import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { stringify } from 'yaml';
import { agentReleaseInput, taskAnswerInput, taskDecideInput, taskReportInput, taskRequestInput } from '@alpacawork/contract/inputs';
import { assignResponsible, currentTaskLog, initializeControlFixture } from './helpers/control-fixture.ts';
import type { TestContext } from 'node:test';
import { evidenceTest as test, rememberEvidenceWorkspace } from './helpers/failure-workspace.ts';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { controlDatabasePath } from '@alpacawork/db';
import assert from 'node:assert/strict';
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { RunStore } from '@alpacawork/runs';
import { FileWriter } from '@alpacawork/backend/test-dist/raw/storage.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { ReturnRouter } from '@alpacawork/backend/test-dist/control/return-router.js';
import { PlacementStore } from '@alpacawork/backend/test-dist/control/placements.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { createPersonSettings } from '@alpacawork/backend/test-dist/receiver/person-state.js';
import { cliRun } from './helpers/http-cli.ts';
import { readChecklist, writeChecklist } from '@alpacawork/backend/test-dist/control/checklist-commands.js';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { reserveAttempt } from '@alpacawork/backend/test-dist/runs/execution-control.js';
import { RUN_FILES, runFolder } from '@alpacawork/contract/run';
import { tryLock } from '@alpacawork/core';
import { commandFetch } from './helpers/command-fetch.ts';
import { reconcileLinks } from './return-handling.fixture.ts';

const human = { kind: 'human' } as const;

/** A Task with its responsible in the test project; the server starts when the test has set up what it serves. */
async function setup(t: TestContext, userRequested: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-request-cli-')));
  rememberEvidenceWorkspace(t,root);
  const servers: Array<Awaited<ReturnType<typeof startServer>>> = [];
  t.after(async () => {
    for (const server of servers) await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const writer = new FileWriter(root);
  // The public CLI may settle an already accepted Request on retry: never give this fixture a real agent profile.
  const fakeConfig = stringify({ agents: { "codex": fixtureAgentSetting('codex') } });
  let project: string;
  try { writer.save('config.yaml', null, Buffer.from(fakeConfig)); project = initializeControlFixture(root); }
  finally { writer.close(); }
  const created = (await new ControlTaskCommands(root, { kind: 'human' }).create({ parentId: project, userRequested,
    tasks: [{ title: 'Request' }] })).tasks[0];
  const owner = await assignResponsible(root, created, 'codex');
  const task = await new ControlTaskStore(root).get(created.id);
  return { root, task, owner, async start() {
    const server = await startServer(root, 0);
    servers.push(server);
    return server;
  } };
}

/** The input importer records both the delivery receipt and the Run it entered. */
function deliverJoinedRequest(root: string, runId: string, into: string) {
  const store = new RunStore(root, { busyTimeoutMs: 1000 });
  try {
    store.write(tx => {
      const launch = reserveAttempt(store, tx, tx.runtimeGet(into)!, resolve('apps/backend/dist/run-manager.js'),
        { run_minutes: 5, coordinator_run_minutes: 5, coordinator_command_seconds: 10 });
      store.connection.prepare("UPDATE run_inputs SET state='taken' WHERE input_id=?").run(launch.initialInputId);
      store.connection.prepare(`INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial)
        VALUES (?,?,?,?,'taken',0)`).run(randomUUID(), launch.attemptId, Number(runId.slice(1)), 'a'.repeat(64));
      const joined = tx.get(runId)!;
      tx.finish({ ...joined, state: 'joined', into, ended_at: new Date().toISOString() }, { state: 'missing', text: null });
      tx.updateRequest(joined.requestId, 'queued');
    });
  } finally { store.close(); }
}

function keepRunning(t: TestContext, root: string, runId: string) {
  const folder = runFolder(root, runId);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const lock = openSync(join(folder, RUN_FILES.managerLock), constants.O_RDWR | constants.O_CREAT, 0o600);
  t.after(() => closeSync(lock));
  assert.equal(tryLock(lock), true);
  const store = new RunStore(root, { busyTimeoutMs: 1000 });
  try { store.write(tx => tx.update({ ...tx.get(runId)!, state: 'running', started_at: new Date().toISOString() })); }
  finally { store.close(); }
  return { ALPACAWORK_RUN: runId, ALPACAWORK_RUN_TOKEN: issueRunCredential(root, runId) };
}

test('a named policy placement returns history and preserves a committed handover if history fails', async t => {
  let failHistory = false;
  const prepare = DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype, 'prepare', function(this: DatabaseSync, sql: string) {
    if (failHistory && sql.includes('FROM result_decisions') && sql.includes('julianday(at)')) throw new Error('Rule history read failed');
    return prepare.call(this, sql);
  });
  const h = await setup(t, false), app = await h.start();
  const rule = 'Implementation', path = join(h.root, 'brief.txt');
  const stack = '[{"agent":"codex","values":{"model":"gpt-6.2-sol","effort":"high"}}]';
  writeFileSync(path, 'Do the work.');
  const assign = ['agent', 'assign', '--task', h.task.id, '--role', 'responsible', '--replace', h.owner.id,
    '--expected-placement-revision', String(h.owner.revision), '--expected-task-hash', h.task.hash,
    '--ai-stack', stack, '--placed-as', 'policy'];
  const refused = await cliRun(app.url, assign);
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /--placed-rule is required/);
  const placed = await cliRun(app.url, [...assign, '--placed-rule', rule]);
  assert.equal(placed.code, 0, placed.stderr);
  const { ruleHistory, task, agent } = JSON.parse(placed.stdout);
  assert.match(ruleHistory, /^Implementation \/ codex gpt-6\.2-sol high: recent OK 0, NG 0 \(2 more NG to reach the threshold\)$/);
  assert.equal(currentTaskLog(h.root, h.task.id).at(-1)?.reason?.placed?.rule, rule);
  const defaultPlacement = await cliRun(app.url, ['agent', 'assign', '--task', task.id, '--role', 'responsible',
    '--replace', agent.placement.id,
    '--expected-placement-revision', String(agent.placement.revision),
    '--expected-task-hash', task.hash, '--placed-as', 'default', '--placed-rule', rule]);
  assert.equal(defaultPlacement.code, 0, defaultPlacement.stderr);
  assert.equal('ruleHistory' in JSON.parse(defaultPlacement.stdout), false);
  const people = new PlacementStore(h.root);
  const member = people.createAndPlace({ taskId: h.task.id, profileKey: 'codex', responsible: false }).placement;
  people.close();
  const current = await new ControlTaskStore(h.root).get(task.id);
  failHistory = true;
  let handed;
  try {
    handed = await cliRun(app.url, ['agent', 'handover', '--task', task.id, '--agent', member.id,
      '--expected-task-hash', current.hash, '--expected-placement-revision', String(member.revision),
      '--placed-as', 'exception', '--placed-note', 'Use the existing placement.', '--placed-rule', rule]);
  } finally { failHistory = false; }
  assert.equal(handed.code, 0, handed.stderr);
  const handover = JSON.parse(handed.stdout);
  assert.equal(handover.ruleHistory, 'Rule history unavailable.');
  assert.equal(currentTaskLog(h.root, h.task.id).at(-1)?.reason?.placed?.rule, rule);
  const request = ['task', 'request', '--task', task.id, '--instruction-file', path, '--expected-task-hash', handover.task.hash,
    '--expected-placement-revision', String(handover.agent.placement.revision), '--ai-stack', stack, '--placed-as', 'lighter'];
  const missing = await cliRun(app.url, request);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /--placed-rule is required/);
  const sent = await cliRun(app.url, [...request, '--placed-rule', rule]);
  assert.equal(sent.code, 0, sent.stderr);
  const receipt = JSON.parse(sent.stdout);
  assert.equal(receipt.ruleHistory, ruleHistory);
  const accepted = currentTaskLog(h.root, task.id).find(entry => entry.id === receipt.outcome.request.requestId);
  assert.equal(accepted?.reason?.placed?.rule, rule);
  t.diagnostic(receipt.ruleHistory);
});

test('handover reports the launch choices of a continuing conversation', async t => {
  const h = await setup(t, false), task = h.task.id, app = await h.start();
  const work = new TaskRequestService(h.root), tasks = new ControlTaskStore(h.root);
  const rule = 'Implementation';
  const placed = await cliRun(app.url, ['agent', 'assign', '--task', task, '--role', 'member', '--profile', 'codex',
    '--expected-task-hash', h.task.hash, '--expected-responsible-revision', String(h.owner.revision),
    '--selected', '{"effort":"low"}', '--placed-as', 'policy', '--placed-rule', rule]);
  assert.equal(placed.code, 0, placed.stderr);
  const assigned = JSON.parse(placed.stdout), member = assigned.agent.placement;
  // Seed the member's finished conversation without an outstanding return to its caller.
  const first = await work.request({ task, agent: member.id, body: 'Start the member conversation', opId: randomUUID(),
    expectedTaskHash: assigned.task.hash, expectedPlacementRevision: member.revision }, human, human);
  assert.equal(first.outcome.kind, 'request_accepted');
  const memberRun = first.outcome.request.runId;
  keepRunning(t, h.root, memberRun);
  const runs = new RunStore(h.root, { busyTimeoutMs: 1000 });
  try {
    const run = runs.get(memberRun)!;
    assert.equal(run.launch.values.effort, 'low');
    runs.write(tx => tx.finish({ ...run, state: 'succeeded', ended_at: new Date().toISOString(),
      session: { provider: 'codex', id: 'fixture-handover-session' } }, { state: 'present', text: 'Done' }));

    const handed = await cliRun(app.url, ['agent', 'handover', '--task', task, '--agent', member.id,
      '--expected-task-hash', (await tasks.get(task)).hash, '--expected-placement-revision', String(member.revision),
      '--placed-as', 'policy', '--placed-rule', rule]);
    assert.equal(handed.code, 0, handed.stderr);
    const handover = JSON.parse(handed.stdout);
    const continued = await work.request({ task, body: 'Continue the work', opId: randomUUID(),
      expectedTaskHash: handover.task.hash, expectedPlacementRevision: handover.agent.placement.revision }, human, human);
    assert.equal(continued.outcome.kind, 'request_accepted');
    const launch = runs.get(continued.outcome.request.runId)!;
    assert.equal(launch.resumes, memberRun);
    assert.equal(launch.launch.values.effort, 'low');
    assert.match(handover.ruleHistory, /^Implementation \/ codex gpt-6\.2-sol low: recent OK 0, NG 0/);
  } finally { runs.close(); }
});

test('CLI task request reads a UTF-8 brief file and refuses a person\'s instruction to a member', async t => {
  const h = await setup(t, false), path = join(h.root, 'brief.txt');
  writeFileSync(path, 'First line\nSecond line\n');
  const people = new PlacementStore(h.root);
  const member = people.createAndPlace({ taskId: h.task.id, profileKey: 'codex', responsible: false }).placement;
  people.close();
  const server = await h.start();
  const result = await cliRun(server.url, ['task', 'request', '--task', h.task.id, '--instruction-file', path,
    '--op-id', randomUUID(), '--expected-task-hash', h.task.hash,
    '--expected-placement-revision', String(member.revision), '--agent', member.id]);
  assert.equal(result.code, 2);
  assert.equal(JSON.parse(result.stderr).error.code, 'forbidden');
});

test('CLI task request returns the original instruction after review waiting and body edits', async t => {
  const h = await setup(t, true), commands = new ControlTaskCommands(h.root, { kind: 'human' });
  const operationId = randomUUID(), body = 'Original instruction';
  const first = await new TaskRequestService(h.root).request({ task: h.task.id, body, opId: operationId,
    expectedTaskHash: h.task.hash, expectedPlacementRevision: h.owner.revision }, human, human);
  assert.equal(first.outcome.kind, 'request_accepted');
  // Its Run reports done and ends: the Task the user asked for waits for the user's review.
  const runId = first.outcome.request.runId;
  const started = new RunStore(h.root, { busyTimeoutMs: 0 });
  try { started.write(tx => tx.update({ ...tx.get(runId)!, state: 'running', started_at: new Date().toISOString() })); }
  finally { started.close(); }
  const waiting = await new TaskReportService(h.root).report({ task: h.task.id, state: 'done', title: 'Ready for review', description: 'The result is ready for review.',
    opId: randomUUID(), expectedTaskHash: first.task.hash }, { kind: 'placement', placementId: h.owner.id },
  { kind: 'run', runId, placementId: h.owner.id, taskId: h.task.id, role: 'owner', responsible: true });
  const ended = new RunStore(h.root, { busyTimeoutMs: 0 });
  try { ended.write(tx => tx.finish({ ...tx.get(runId)!, state: 'succeeded', ended_at: new Date().toISOString() },
    { state: 'present', text: 'fixture reply' })); }
  finally { ended.close(); }
  assert.equal(waiting.task.state, 'waiting');
  // Finish the fixture's Task/Run reconciliation before serve can race it against a CLI read or edit.
  await new ReturnRouter(h.root).pass();
  const settled = await new ControlTaskStore(h.root).get(h.task.id);
  assert.equal(settled.meta.log.filter(entry => entry.id === `LEND${runId}`).length, 1);
  const server = await h.start();
  const path = join(h.root, 'instruction.txt'); writeFileSync(path, body);
  const invoke = (opId = operationId) => cliRun(server.url,
    ['task', 'request', '--task', h.task.id, '--instruction-file', path, '--op-id', opId,
      '--expected-task-hash', h.task.hash, '--expected-placement-revision', String(h.owner.revision)]);
  const checkReplay = async (current: typeof waiting.task) => {
    const result = await invoke();
    assert.equal(result.code, 0, result.stderr);
    const replay = JSON.parse(result.stdout);
    assert.deepEqual(replay.outcome, first.outcome);
    assert.equal(replay.task.body, first.task.body, 'idempotent replay returns the original receipt');
    const live = await cliRun(server.url, ['task', 'get', '--task', h.task.id, '--log', '100']);
    assert.equal(live.code, 0, live.stderr);
    const liveTask = JSON.parse(live.stdout).task as typeof waiting.task & { log: { id: string }[] };
    assert.equal(liveTask.body, current.body);
    assert.equal('log' in replay.task, false, 'a receipt carries no History');
    assert.equal(liveTask.log.filter(entry => entry.id === operationId).length, 1);
    return liveTask;
  };
  const afterWaitingReplay = await checkReplay(waiting.task);
  const edited = await commands.update({ id: h.task.id, values: { notes: 'Later notes' },
    expectedTaskHash: afterWaitingReplay.hash });
  await checkReplay(edited.task);
  // A stale instruction is refused by the same version check in every Task state.
  const fresh = await invoke(randomUUID());
  assert.equal(fresh.code, 2);
  assert.equal(JSON.parse(fresh.stderr).error.code, 'conflict');
  writeFileSync(path, 'Different instruction');
  const changed = await invoke();
  assert.equal(changed.code, 2);
  assert.equal(JSON.parse(changed.stderr).error.code, 'idempotency_conflict');
});

 test('checklist instructions retain their human source when cited by review decision', async t => {
  const h = await setup(t, true), task = h.task.id;
  const service = new TaskRequestService(h.root);
  const first = await service.request({ task, body: 'Check the result', opId: randomUUID(),
    expectedTaskHash: h.task.hash, expectedPlacementRevision: h.owner.revision }, human, human);
  assert.equal(first.outcome.kind, 'request_accepted');
  const runId = first.outcome.request.runId;
  const actor = { kind: 'placement', placementId: h.owner.id } as const;
  const owner = { kind: 'run', runId, placementId: h.owner.id, taskId: task, role: 'owner', responsible: true } as const;
  const store = new RunStore(h.root, { busyTimeoutMs: 1000 });
  try {
    store.write(tx => tx.update({ ...tx.get(runId)!, state: 'running', started_at: new Date().toISOString() }));
    const submitted = await new TaskReportService(h.root).report({ task, state: 'done', title: 'Ready for review',
      description: 'The result is ready for review', opId: randomUUID(), expectedTaskHash: first.task.hash }, actor, owner);
    assert.equal(submitted.task.state, 'waiting');
    store.write(tx => tx.finish({ ...tx.get(runId)!, state: 'succeeded', ended_at: new Date().toISOString() },
      { state: 'present', text: 'Fixture result' }));
    await new ReturnRouter(h.root).pass();
    const head = await new ControlTaskStore(h.root).get(task);
    const sentBack = await service.request({ task, body: 'The tests need another look', opId: randomUUID(), decision: 'fix', cause: 'shortfall',
      expectedTaskHash: head.hash, expectedPlacementRevision: h.owner.revision }, human, human);
    assert.equal(sentBack.outcome.kind, 'request_accepted');
    const decision = store.connection.prepare('SELECT id FROM result_decisions WHERE source_id=?').get(sentBack.outcome.opId);
    assert.ok(decision);
    const resumedOwner = { ...owner, runId: sentBack.outcome.request.runId };
    const fromDecision = writeChecklist(h.root, task, { kind: 'add', input: { new: true, source: 'instruction',
      text: 'The case reported by the user is covered', pass: 'The new case passes', how: 'self', because: String(decision.id),
    } }, actor, resumedOwner, randomUUID());
    assert.deepEqual(fromDecision.groups[0]?.items[0]?.source, { kind: 'instruction', id: sentBack.outcome.opId });
    assert.throws(() => writeChecklist(h.root, task, { kind: 'exclude', input: { item: 'C1', reason: 'Outside the scope' } },
      actor, resumedOwner, randomUUID()), { code: 'forbidden' });
  } finally { store.close(); }
});

test('the adopted task request input keeps annotations out of its public instruction contract', () => {
  const base = { task: 'T1', instruction: 'Sent body', expectedTaskHash: 'a'.repeat(64), expectedPlacementRevision: 1 };
  assert.equal(taskRequestInput.safeParse(base).success,true);
  assert.equal(taskRequestInput.safeParse({ ...base, title: 'History', description: 'Summary' }).success, false);
  assert.equal(taskRequestInput.safeParse({ ...base, description: 'Summary' }).success, false);
  for (const note of [{ title: 'Ignored' }, { description: 'Ignored' }])
    assert.equal(taskRequestInput.safeParse({ task: 'T1', instruction: 'Answer', answers: 'question',
      expectedTaskHash: base.expectedTaskHash, ...note }).success, false);
 });


test('formal CLI retries a lost committed HTTP reply with identical bytes and one canonical Request reference', async t => {
 const h=await setup(t,false),server=await h.start(),operationId=randomUUID(),brief=join(h.root,'lost-brief.txt');
 writeFileSync(brief,'Original UTF-8 instruction\n日本語');
 const received:{body:string;operation:string|undefined;status:number;response:string}[]=[];
 const proxy=createServer(async(req,res)=>{
  try{
   const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));const body=Buffer.concat(chunks).toString();
   const upstream=await fetch(new URL(req.url!,server.url),{method:req.method,headers:req.headers as Record<string,string>,...(body?{body}:{})});
   const response=await upstream.text();
   if(req.url==='/api/commands/task/request'){
    received.push({body,operation:req.headers['x-alpacawork-op-id'] as string|undefined,status:upstream.status,response});
    if(received.length===1){req.socket.destroy();return;}
   }
   res.writeHead(upstream.status,{'content-type':'application/json'});res.end(response);
  }catch(error){res.destroy(error as Error);}
 });
 proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
 const stop=()=>{proxy.closeAllConnections();proxy.close();},timer=setTimeout(stop,60000);t.after(()=>{clearTimeout(timer);stop();});
 const address=proxy.address();assert.ok(address&&typeof address==='object');
 const reply=await cliRun(`http://127.0.0.1:${address.port}`,['task','request','--task',h.task.id,'--instruction-file',brief,'--op-id',operationId,
  '--expected-task-hash',h.task.hash,'--expected-placement-revision',String(h.owner.revision)]);
 assert.equal(reply.code,0,reply.stderr);assert.equal(received.length,2);assert.deepEqual(received[1],received[0]);assert.equal(received[0]!.status,200);
 assert.deepEqual(JSON.parse(reply.stdout),JSON.parse(received[0]!.response));
 const db=new DatabaseSync(controlDatabasePath(h.root),{readOnly:true});try{
  assert.equal(db.prepare('SELECT count(*) n FROM requests WHERE id=?').get(operationId)!.n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM task_log WHERE request_id=?').get(operationId)!.n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM runs WHERE request_id=?').get(operationId)!.n,1);
  const saved=db.prepare('SELECT purpose,body,about_run_id FROM requests WHERE id=?').get(operationId)!;
  assert.equal(saved.purpose,'instruction');assert.equal(saved.about_run_id,null);assert.equal(saved.body,'Original UTF-8 instruction\n日本語');
 }finally{db.close();}
});

test('result choices require exactly one cause for rework and keep the notes with their own reasons', () => {
  const base = { task: 'T1', instruction: 'Revise the result', expectedTaskHash: '0'.repeat(64), expectedPlacementRevision: 1 };
  for (const [options, valid] of [
    [{ decision: 'fix' }, false],
    [{ decision: 'redo', cause: 'shortfall', aspects: ['behavior', 'scope'] }, true],
    [{ decision: 'redo', cause: 'shortfall', note: 'The behavior changed.' }, true],
    [{ decision: 'dropped', cause: 'other' }, false],
    [{ decision: 'dropped', cause: 'other', note: 'The work is no longer needed', placedAs: 'exception', placedNote: 'Use the model already in context' }, true],
    [{ decision: 'fix', cause: ['misread', 'shortfall'] }, false],
    [{ decision: 'adopted', cause: 'shortfall' }, false],
    [{ decision: 'adopted', aspects: ['scope'] }, false],
    [{ decision: 'adopted', note: 'An unrelated note' }, false],
    [{ decision: 'adopted', placedAs: 'exception' }, false],
    [{ decision: 'adopted', placedAs: 'policy', placedNote: 'An unrelated note' }, false],
  ] as const) assert.equal(taskRequestInput.safeParse({ ...base, ...options }).success, valid, JSON.stringify(options));
  assert.equal(taskRequestInput.safeParse({ ...base, decision: 'later' }).success, false);
  assert.equal(taskRequestInput.safeParse({ ...base, decision: 'continue' }).success, true);
  assert.equal(taskAnswerInput.safeParse({ question: 'question', instruction: base.instruction, decision: 'continue' }).success, false);
  assert.equal(taskDecideInput.safeParse({ task: base.task, decision: 'continue' }).success, false);
  assert.equal(taskRequestInput.safeParse({ task: base.task, instruction: base.instruction, answers: 'question', decision: 'later', cause: 'shortfall' }).success, false);
  const stopped = { task: base.task, expectedTaskHash: base.expectedTaskHash, state: 'stopped', decision: 'dropped', note: 'The layout is unfinished.' };
  assert.equal(taskReportInput.safeParse({ ...stopped, cause: 'shortfall' }).success, true);
  assert.equal(taskReportInput.safeParse(stopped).success, false);
  assert.equal(taskReportInput.safeParse({ task: base.task, expectedTaskHash: base.expectedTaskHash, state: 'stopped', decision: 'continue' }).success, false);
  const release = { task: base.task, agent: 'member', expectedTaskHash: base.expectedTaskHash,
    expectedPlacementRevision: 1, decision: 'dropped', note: stopped.note };
  assert.equal(agentReleaseInput.safeParse({ ...release, cause: 'shortfall' }).success, true);
  assert.equal(agentReleaseInput.safeParse(release).success, false);
  assert.equal(agentReleaseInput.safeParse({ ...release, note: undefined, decision: 'continue' }).success, false);
});

test('a checklist preserves the selected check, captures the trial, and authorizes only the pinned review', async t => {
  const h = await setup(t, true), task = h.task.id, project = h.task.meta.parentId!;
  const service = new TaskRequestService(h.root);
  const first = await service.request({ task, body: 'Verify the change', opId: randomUUID(),
    expectedTaskHash: h.task.hash, expectedPlacementRevision: h.owner.revision }, human, human);
  assert.equal(first.outcome.kind, 'request_accepted');
  const ownerRun = first.outcome.request.runId, ownerEnv = keepRunning(t, h.root, ownerRun);
  reconcileLinks(h.root, project);
  const actor = { kind: 'placement', placementId: h.owner.id } as const;
  const owner = { kind: 'run', runId: ownerRun, taskId: task, placementId: h.owner.id,
    role: 'owner', responsible: true } as const;
  writeChecklist(h.root, task, { kind: 'add', input: {
    new: true, source: 'policy', text: 'The change was reviewed', pass: 'A reviewer accepts the change', how: 'review',
  } }, actor, owner, randomUUID());
  const people = new PlacementStore(h.root);
  const member = people.createAndPlace({ taskId: task, profileKey: 'codex', responsible: false }).placement;
  people.close();
  const current = await new ControlTaskStore(h.root).get(task), reviewId = randomUUID(), brief = 'Review this change';
  const review = await service.request({ task, body: brief, opId: reviewId, agent: member.id, review: ['C1'],
    expectedTaskHash: current.hash, expectedPlacementRevision: member.revision }, actor, owner);
  assert.equal(review.outcome.kind, 'request_accepted');
  const reviewRun = review.outcome.request.runId, memberEnv = keepRunning(t, h.root, reviewRun);
  const child = (await new ControlTaskCommands(h.root, human).create({ parentId: task, userRequested: false,
    tasks: [{ title: 'Child task' }] })).tasks[0]!;
  const server = await h.start();
  const cli = async (args: string[], env?: NodeJS.ProcessEnv) => {
    const reply = await cliRun(server.url, args, env);
    assert.equal(reply.code, 0, reply.stderr);
    return JSON.parse(reply.stdout);
  };
  const write = (command: string, input: object, env: typeof ownerEnv) =>
    commandFetch(new URL('/api/commands/' + command, server.url), {
      method: 'POST', headers: { 'content-type': 'application/json',
        authorization: `Alpacawork-Run ${env.ALPACAWORK_RUN}:${env.ALPACAWORK_RUN_TOKEN}` },
      body: JSON.stringify(input),
    });
  const briefPath = join(h.root, 'review.txt');
  writeFileSync(briefPath, brief);
  const replay = await cli(['task', 'request', '--task', task, '--instruction-file', briefPath, '--agent', member.id,
    '--review', 'C1', '--op-id', reviewId, '--expected-task-hash', current.hash, '--expected-placement-revision', String(member.revision)], ownerEnv);
  assert.equal(replay.outcome.request.runId, reviewRun);
  const runs = new RunStore(h.root, { busyTimeoutMs: 1000 });
  try { assert.match(JSON.stringify(runs.getFileText(reviewRun, 'prompt')), /Review requested: C1/); }
  finally { runs.close(); }

  const note = 'Read the result';
  const rejected = await write('task/checklist/ok', { item: 'C1', version: 1, generation: 0, note }, ownerEnv);
  assert.equal(rejected.status, 403, await rejected.text());
  const unpinned = await write('task/checklist/ok', { item: 'C1', note }, memberEnv);
  assert.equal(unpinned.status, 400);
  const silent = await write('task/checklist/ok', { item: 'C1', version: 1, generation: 0 }, memberEnv);
  assert.equal(silent.status, 400, 'an OK without a note is refused');
  const passed = await cli(['task', 'checklist', 'ok', 'C1', '--note', note], memberEnv);
  assert.equal(passed.events.at(-1).detail.note, note);
  assert.equal(passed.item.status, 'ok');
  await cli(['task', 'checklist', 'reopen', 'C1'], ownerEnv);
  const late = await cli(['task', 'checklist', 'ok', 'C1', '--note', note], memberEnv);
  assert.equal(late.item.status, 'unchecked');
  assert.deepEqual(late.events.filter((event: { kind: string }) => event.kind === 'ok')
    .map((event: { detail: { generation: number; receivedGeneration: number } }) =>
      [event.detail.generation, event.detail.receivedGeneration]), [[0, 0], [0, 1]]);

  const revision = await new ControlTaskStore(h.root).get(task);
  const another = await service.request({ task, body: 'Review the updated checklist item', opId: randomUUID(),
    agent: member.id, review: ['C1'], expectedHeadRun: reviewRun,
    expectedTaskHash: revision.hash, expectedPlacementRevision: member.revision }, actor, owner);
  assert.equal(another.outcome.kind, 'request_accepted');
  assert.equal((await cli(['task', 'checklist', 'get', 'C1'], memberEnv)).review.generation, 0);
  deliverJoinedRequest(h.root, another.outcome.request.runId, reviewRun);
  assert.equal((await cli(['task', 'checklist', 'get', 'C1'], memberEnv)).review.generation, 1);
  const joinedResult = await cli(['task', 'checklist', 'ok', 'C1', '--note', note], memberEnv);
  assert.equal(joinedResult.item.status, 'ok');
  assert.equal(joinedResult.events.at(-1).because, null);
  const attempts = new RunStore(h.root, { busyTimeoutMs: 1000 });
  try {
    const fallback = attempts.write(tx => {
      const original = tx.get(reviewRun)!;
      return tx.create({ ...original, attempt: 1, firstRunId: original.id }, 'The original request and the received review update');
    });
    assert.deepEqual(readChecklist(attempts.connection, task, 'C1', {
      kind: 'run', role: 'worker', responsible: false, taskId: task, placementId: member.id, runId: fallback.id,
    }).review, { version: 1, generation: 1 });
  } finally { attempts.close(); }
  await cli(['task', 'checklist', 'reopen', 'C1'], ownerEnv);

  const folder = await cli(['checklist', 'folder', 'set', 'Code', '--when', 'Code changes', '--project', project, '--expected-revision', '0']);
  const catalog = await cli(['checklist', 'set', '--path', 'Code', '--text', 'The tests pass', '--pass', 'Exit zero',
    '--how', 'test', '--command', 'node --test', '--when', 'Code changes', '--source-tasks', task,
    '--expected-revision', String(folder.revision)], ownerEnv);
  const use = await cli(['task', 'checklist', 'add', catalog.entry], ownerEnv);
  assert.equal(use.groups[1].items[0].source.revision, catalog.revision);
  const duplicate = await cli(['task', 'checklist', 'add', catalog.entry, '--source', 'instruction'], ownerEnv);
  assert.deepEqual(duplicate.alreadyAdded, [{ check: catalog.entry, item: 'C2' }]);
  assert.deepEqual(duplicate.groups, use.groups);
  const unknownFolder = await cliRun(server.url, ['task', 'checklist', 'add', '--new', '--text', 'Names are clear',
    '--pass', 'Names identify the checks', '--how', 'self', '--path', 'Unknown/Folder'], ownerEnv);
  assert.equal(JSON.parse(unknownFolder.stderr).error.code, 'not_found');
  await cli(['checklist', 'set', catalog.entry, '--text', 'The focused tests pass', '--project', project,
    '--expected-revision', String(catalog.revision)]);
  const failed = await cliRun(server.url, ['task', 'checklist', 'test', 'C2', '--', process.execPath,
    '-e', 'process.stdout.write("試験"); process.exitCode = 3', ''], ownerEnv);
  assert.equal(failed.code, 3, failed.stderr);
  const trial = JSON.parse(failed.stdout);
  assert.equal(trial.item.status, 'ng');
  assert.equal(trial.item.text, 'The tests pass');
  assert.equal(trial.events.at(-1).detail.trial.outputChars, 2);
  assert.equal(trial.events.at(-1).detail.trial.argv.at(-1), '');

  const submission = randomUUID(), fresh = await new ControlTaskStore(h.root).get(task);
  const reported = await new TaskReportService(h.root).report({ task, state: 'waiting', askTo: 'user',
    title: 'Check the result', description: 'Accept the result?',
    values: { decide: [{ decide_question: 'Accept?', decide_kind: 'accept' }] },
    opId: submission, expectedTaskHash: fresh.hash }, actor, owner);
  assert.deepEqual(reported.checklist?.summary, { unchecked: 1, ng: 1, ok: 0, excluded: 0 });
  assert.ok(reported.checklist?.tasks.some(row => row.task === child.id && row.through === 0));
  const after = await write('task/checklist/test', { item: 'C2', exitCode: 0, version: 1, generation: 1,
    trial: { id: randomUUID(), startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), argv: ['node', '--test'],
      commit: null, dirty: null, outputChars: 0 } }, ownerEnv);
  assert.equal(after.status, 200, await after.text());
  const view = await cli(['task', 'get', '--task', task], ownerEnv);
  assert.deepEqual(view.checklist.items.map((item: { id: string }) => item.id), ['C1']);
  assert.equal(view.checklist.summary.ok, 1);
  assert.deepEqual(view.checklistSubmissions[submission], reported.checklist);
  // The screen reads the result that wrote nothing but the checklist, with how many NGs each item received.
  const screen = async (path: string) => (await fetch(new URL(path, server.url))).json();
  const shown = await screen(`/api/task/checklist?task=${task}`);
  assert.deepEqual(shown.summary, { unchecked: 1, ng: 0, ok: 1, excluded: 0 });
  const checks = shown.groups.flatMap((group: { items: { id: string; ngs: number; events: { seq: number }[] }[] }) => group.items);
  assert.deepEqual(checks.map((item: { id: string; ngs: number }) => [item.id, item.ngs]), [['C1', 0], ['C2', 1]]);
  const history = await screen(`/api/task/history?task=${task}&mode=latest`);
  assert.equal(history.checklist, `${Math.max(...checks.flatMap((item: { events: { seq: number }[] }) => item.events.map(event => event.seq)))}:${Object.keys(shown.senders).sort().join(',')}`);

  const completed = new RunStore(h.root, { busyTimeoutMs: 1000 });
  try {
    completed.write(tx => {
      for (const run of [reviewRun, ownerRun]) {
        tx.finish({ ...tx.get(run)!, state: 'succeeded', ended_at: new Date().toISOString() },
          { state: 'present', text: 'Fixture result' });
      }
    });
    const head = await new ControlTaskStore(h.root).get(task);
    const sentBack = await service.request({ task, body: 'The tests need another look', opId: randomUUID(), decision: 'fix', cause: 'shortfall',
      expectedTaskHash: head.hash, expectedPlacementRevision: h.owner.revision }, human, human);
    assert.equal(sentBack.outcome.kind, 'request_accepted');
    assert.match(JSON.stringify(completed.getFileText(sentBack.outcome.request.runId, 'prompt')), /C2 \[ok\] The tests pass/);
  } finally { completed.close(); }
});

test('global checks merge into each project and retain the checklist snapshots and original definitions', async t => {
  const h = await setup(t, true), own = h.task.meta.parentId!;
  const settings = createPersonSettings(h.root);
  await settings.set('ai.language', 'ja-JP', settings.get().revision);
  const tasks = new ControlTaskCommands(h.root, human);
  const project = async (parentId: string | null, title: string) =>
    (await tasks.create({ kind: 'project', parentId, userRequested: false, tasks: [{ title }] })).tasks[0]!.id;
  const task = async (parentId: string, title: string) =>
    (await tasks.create({ parentId, userRequested: true, tasks: [{ title }] })).tasks[0]!.id;
  const [other, third, child] = [await project(null, 'Service'), await project(null, 'Tools'), await project(own, 'Module')];
  const [otherTask, thirdTask, childTask] = [await task(other, 'Service change'), await task(third, 'Tool change'),
    await task(child, 'Module change')];
  const startResponsible = async (id: string) => {
    const store = new ControlTaskStore(h.root);
    const owner = id === h.task.id ? h.owner : await assignResponsible(h.root, await store.get(id), 'codex');
    const current = await store.get(id);
    const request = await new TaskRequestService(h.root).request({ task: id, body: 'Check the change', opId: randomUUID(),
      expectedTaskHash: current.hash, expectedPlacementRevision: owner.revision }, human, human);
    assert.equal(request.outcome.kind, 'request_accepted');
    return keepRunning(t, h.root, request.outcome.request.runId);
  };
  const env = await startResponsible(h.task.id), thirdEnv = await startResponsible(thirdTask), childEnv = await startResponsible(childTask);
  const server = await h.start();
  const cli = async (args: string[], credentials?: NodeJS.ProcessEnv) => {
    const result = await cliRun(server.url, args, credentials);
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const rejected = async (args: string[], message: RegExp, credentials?: NodeJS.ProcessEnv) => {
    const result = await cliRun(server.url, args, credentials);
    assert.equal(result.code, 2, result.stdout);
    assert.match(result.stderr, message);
    return JSON.parse(result.stderr).error;
  };
  const args = (id: string, revision: number) => ['--project', id, '--expected-revision', String(revision)];
  const get = (id: string, check: string) => cli(['checklist', 'get', check, '--project', id]);
  const folder = (id: string, revision: number, path: string, when: string) =>
    cli(['checklist', 'folder', 'set', path, '--when', when, ...args(id, revision)]);
  const add = (id: string, revision: number, from: string, path: string, text: string, method: string[], credentials?: NodeJS.ProcessEnv) =>
    cli(['checklist', 'set', '--path', path, '--text', text, '--when', 'An interface changes',
      '--pass', 'The prior clients can still read the data', '--source-tasks', from, ...method, ...args(id, revision)], credentials);

  const code = await folder(own, 0, 'Code', 'Code changes');
  const api = await folder(other, 0, 'API', 'API changes');
  const addedNote = randomUUID();
  const first = await add(own, code.revision, h.task.id, 'Code', 'Verify response compatibility',
    ['--how', 'test', '--command', 'run-private-code-suite', '--op-id', addedNote], env);
  const second = await add(other, api.revision, otherTask, 'API', 'Verify API compatibility', ['--how', 'review']);
  assert.deepEqual(second.promotionCandidates, [{ id: first.entry, project: own, projectName: 'Test project',
    text: 'Verify response compatibility', when: 'An interface changes', pass: 'The prior clients can still read the data',
    how: 'test', revision: first.revision }]);
  const caseOnly = await rejected(['checklist', 'set', '--path', 'Code', '--text', 'VERIFY RESPONSE COMPATIBILITY',
    '--when', 'An interface changes', '--pass', 'Clients can read', '--source-tasks', childTask, '--how', 'review', ...args(child, 0)],
    /existing check/u);
  assert.match(JSON.stringify(caseOnly), new RegExp(first.entry, 'u'));
  const childCheck = await add(child, 0, childTask, 'Code', 'Verify module compatibility', ['--how', 'review']);
  await rejected(['checklist', 'promote', first.entry, childCheck.entry, '--text', 'Verify interface compatibility',
    '--when', 'An interface changes', '--pass', 'Existing clients can read the result',
    '--fit', first.entry + '@' + first.revision + '=Inspect the report',
    '--fit', childCheck.entry + '@' + childCheck.revision + '=Compare module interfaces', ...args(own, 0)],
  /same ancestor chain/u, env);

  await cli(['task', 'checklist', 'add', first.entry], env);
  const promote = ['checklist', 'promote', first.entry, second.entry, '--text', 'Verify interface compatibility',
    '--when', 'An interface changes', '--pass', 'Existing clients can read the result', ...args(own, 0)];
  const fit = ['--fit', first.entry + '@' + first.revision + '=Use the suites, then inspect the report',
    '--fit', second.entry + '@' + second.revision + '=Compare the published contracts'];
  await rejected([...promote, ...fit.slice(0, 2)], /every source/u, env);
  await rejected([...promote, ...fit, '--how', 'test'], /--path/u, env);
  await rejected([...promote, ...fit, '--path', 'API'], /--how/u, env);
  await rejected([...promote, ...fit, '--path', 'Shared', '--how', 'test'], /folder of the global checks or of a source project/u, env);
  const amended = await cli(['checklist', 'set', second.entry, '--pass', 'Older clients verify the JSON schema',
    ...args(other, second.revision)]);
  const stale = await rejected([...promote, ...fit, '--path', 'API', '--how', 'test'], /source check changed/u, env);
  assert.deepEqual(stale.detail.check, { id: second.entry, project: other, projectName: 'Service',
    text: 'Verify API compatibility', when: 'An interface changes', pass: 'Older clients verify the JSON schema',
    how: 'review', revision: amended.revision });
  assert.deepEqual((await cli(['checklist', 'list', '--project', own])).projects[0], { project: null, revision: 0 });
  const promotedNote = randomUUID();
  const promoted = await cli([...promote, ...fit.slice(0, 2), '--fit', second.entry + '@' + amended.revision + '=Compare JSON schemas',
    '--path', 'API', '--how', 'test', '--op-id', promotedNote], env);
  const global = promoted.entry;
  const after = await get(own, first.entry), globalLink = { check: global, revision: promoted.revision };
  assert.deepEqual(after, await get(own, global));
  assert.deepEqual(after.check.global, globalLink);
  assert.equal(after.check.howText, 'Use the suites, then inspect the report');
  assert.equal(after.check.command, 'run-private-code-suite');
  assert.equal(after.check.path, 'Code');
  assert.equal(after.history[0].original.text, 'Verify response compatibility');
  assert.equal(after.history[0].promoted.text, 'Verify interface compatibility');

  const thirdList = await cli(['checklist', 'list', '--project', third]);
  assert.deepEqual(thirdList.folders.map(({ path, when }: { path: string; when: string }) => ({ path, when })),
    [{ path: 'API', when: 'API changes' }]);
  await rejected(['task', 'checklist', 'add', global], /checklist follow/u, thirdEnv);
  const shareResult = await add(third, 0, thirdTask, 'API', 'Inspect interface compatibility sample', ['--how', 'self']);
  assert.equal(shareResult.similar[0].id, global);
  const localInShared = await folder(third, shareResult.revision, 'API', 'Tool changes');
  assert.equal((await cli(['checklist', 'list', '--project', third])).folders[0].when, 'Tool changes');
  const follow = (check: string, how: string, revision: number) =>
    ['checklist', 'follow', check, '--to', global, '--how-text', how, ...args(third, revision)];
  await rejected(follow(shareResult.entry, 'Inspect the tool output', localInShared.revision), /not allowed|forbidden|permission/iu, env);
  const following = await cli(['checklist', 'follow', '--to', global, '--how-text', 'Run the tool integration suite',
    '--command', 'run-tool-suite', ...args(third, localInShared.revision)]);
  const picked = await cli(['task', 'checklist', 'add', global, following.entry], thirdEnv);
  const frozen = picked.groups[0].items[0];
  assert.equal(picked.summary.unchecked, 1);
  assert.deepEqual(frozen.source.global, globalLink);
  assert.equal(frozen.source.revision, following.revision);
  assert.equal(frozen.howText, 'Run the tool integration suite');
  assert.equal(frozen.pass, 'Existing clients can read the result');
  const taskSpecific = await cli(['task', 'checklist', 'add', '--new', '--text', 'Review API compatibility contracts',
    '--pass', 'Contracts match', '--how', 'self'], thirdEnv);
  assert.ok(taskSpecific.similarChecks.some((entry: { id: string }) => entry.id === global || entry.id === following.entry));
  assert.ok(taskSpecific.similarChecks.every((entry: { id: string }) => entry.id !== second.entry));
  assert.equal(taskSpecific.promotionCandidates, undefined);
  await rejected(follow(shareResult.entry, 'Inspect the tool output', following.revision), /already follows/u);
  assert.equal((await get(child, global)).check.id, first.entry);
  assert.equal((await get(child, global)).check.command, 'run-private-code-suite');
  const writeFollow = async (expectedRevision: number, method: object) => {
    const response = await commandFetch(new URL('/api/commands/checklist/follow', server.url), {
      method: 'POST', headers: { 'content-type': 'application/json',
        authorization: `Alpacawork-Run ${childEnv.ALPACAWORK_RUN}:${childEnv.ALPACAWORK_RUN_TOKEN}` },
      body: JSON.stringify({ to: global, expectedRevision, ...method }),
    });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await writeFollow(childCheck.revision, { how: 'self' })).status, 403);
  const childFollow = await writeFollow(childCheck.revision, { howText: 'Run the module suite', command: 'run-module-suite' });
  assert.equal(childFollow.status, 200, JSON.stringify(childFollow.body));
  assert.equal((await get(child, first.entry)).check.command, 'run-module-suite');
  assert.equal((await writeFollow(childFollow.body.revision, { command: 'run-a-different-suite' })).status, 403);
  await rejected(['checklist', 'set', first.entry, '--text', 'Change the original', ...args(own, after.check.catalogRevision)],
    /checklist follow/u);
  const detached = await cli(['checklist', 'unfollow', first.entry, ...args(own, after.check.catalogRevision)]);
  assert.equal((await get(own, first.entry)).check.text, 'Verify response compatibility');
  await cli(['checklist', 'follow', first.entry, '--to', global, '--how-text', 'Run the response suite',
    ...args(own, detached.revision)], env);
  await cli(['checklist', 'delete', global, ...args(own, promoted.revision)]);
  assert.equal((await get(own, first.entry)).check.text, 'Verify response compatibility');
  const restored = await get(other, second.entry);
  assert.equal(restored.check.text, 'Verify API compatibility');
  assert.equal(restored.history.at(-1).kind, 'unfollowed');
  await rejected(['checklist', 'get', following.entry, '--project', third], /does not exist/u);
  const readPicked = await cli(['task', 'checklist', 'get', 'C1', '--task', thirdTask]);
  assert.deepEqual(readPicked.item, frozen);
  const oldItem = await cli(['task', 'checklist', 'get', 'C1'], env);
  assert.equal(oldItem.item.text, 'Verify response compatibility');
  assert.equal(oldItem.item.source.global, undefined);

  const excludedNote = randomUUID();
  await cli(['task', 'checklist', 'exclude', 'C1', '--reason', 'Outside the scope', '--op-id', excludedNote], env);
  const history = await cli(['task', 'get', '--task', h.task.id, '--log', '100'], env);
  const records: { id: string; title: string }[] = history.task.log;
  for (const [operation, item] of [[addedNote, first.entry], [promotedNote, global], [excludedNote, 'C1']]) {
    const record = records.find(record => record.id === operation);
    assert.ok(record?.title.includes(item));
    assert.match(record.title, /\p{Script=Han}/u);
  }
});

test('excluding a checklist item requires approval when its source is a user instruction', async t => {
  const h = await setup(t, true);
  const service = new TaskRequestService(h.root);
  const first = await service.request({ task: h.task.id, body: 'Check the result', opId: randomUUID(),
    expectedTaskHash: h.task.hash, expectedPlacementRevision: h.owner.revision }, human, human);
  assert.equal(first.outcome.kind, 'request_accepted');
  const parent = { kind: 'run', runId: first.outcome.request.runId, taskId: h.task.id, placementId: h.owner.id,
    role: 'owner', responsible: true } as const;
  const child = (await new ControlTaskCommands(h.root, human).create({ parentId: h.task.id, userRequested: false,
    tasks: [{ title: 'Child check' }] })).tasks[0]!;
  const member = await assignResponsible(h.root, child, 'codex');
  const childTask = await new ControlTaskStore(h.root).get(child.id);
  const delegated = await service.request({ task: child.id, body: 'Review the fixture', opId: randomUUID(),
    expectedTaskHash: childTask.hash, expectedPlacementRevision: member.revision },
  { kind: 'placement', placementId: h.owner.id }, parent);
  assert.equal(delegated.outcome.kind, 'request_accepted');
  const owner = { ...parent, taskId: child.id, placementId: member.id, runId: delegated.outcome.request.runId };
  const actor = { kind: 'placement', placementId: member.id } as const;
  const add = (wording: string, source?: 'instruction', because?: string) =>
    writeChecklist(h.root, child.id, { kind: 'add', input: {
      new: true, text: wording, pass: wording, how: 'self', source, because,
    } }, actor, owner, randomUUID());
  const drop = (item: string) => writeChecklist(h.root, child.id, { kind: 'exclude', input: { item, reason: 'Outside the scope' } },
    actor, owner, randomUUID());
  const unassigned = add('Optional reading is finished');
  assert.equal(unassigned.groups[0].items[0].source.kind, 'none');
  add('The requested fixture is reviewed', 'instruction');
  add('The user’s instruction is satisfied', 'instruction', first.outcome.opId);
  assert.equal(drop('C1').item.status, 'excluded');
  assert.equal(drop('C2').item.status, 'excluded');
  assert.throws(() => drop('C3'), { code: 'forbidden' });

  const runs = new RunStore(h.root, { busyTimeoutMs: 1000 });
  try { runs.write(tx => tx.update({ ...tx.get(owner.runId)!, state: 'running', started_at: new Date().toISOString() })); }
  finally { runs.close(); }
  const head = await new ControlTaskStore(h.root).get(child.id);
  const instruction = await service.request({ task: child.id, body: 'Verify the user scenario', opId: randomUUID(),
    expectedHeadRun: owner.runId, expectedTaskHash: head.hash, expectedPlacementRevision: member.revision }, human, human);
  assert.equal(instruction.outcome.kind, 'request_accepted');
  deliverJoinedRequest(h.root, instruction.outcome.request.runId, owner.runId);
  assert.throws(() => add('The user scenario passes', 'instruction'), { code: 'invalid_input' });
  add('The user scenario passes', 'instruction', instruction.outcome.opId);
  assert.throws(() => drop('C4'), { code: 'forbidden' });
});
