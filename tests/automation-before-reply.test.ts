import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AutomationConfig } from '@alpacawork/contract/automation-program';
import { coordinatorSnapshotSchema } from '@alpacawork/contract/coordinator';
import { controlRunFilesSchema } from '@alpacawork/contract/control';
import { bundleNowRead, bundleNowWrite } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { dialoguesOf } from '@alpacawork/backend/test-dist/coordinator/messages.js';
import { recentTaskEvents } from '@alpacawork/backend/test-dist/automations/events.js';
import { pruneBundleHistory } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { add, append, given, passFor, recorded, sender, working } from './automation-before.fixture.ts';
import { automationFlow, bundle, eventually } from './automation-flow.fixture.ts';

type Flow = Awaited<ReturnType<typeof automationFlow>>;
/** An automation for every project: the chat belongs to none. */
async function everywhere(f: Flow, name: string, config: AutomationConfig, source: string) {
  const draft = await f.edit('new', { name, reason: 'Synthetic setup', files: bundle(config, source.replace('export const run', '/** Changes the words. */\nexport const run')) });
  return f.enable(draft);
}
const waits = (ms: number, words: string) => `export const run = async event => { await new Promise(done => setTimeout(done, ${ms})); return event.value + ${JSON.stringify(words)}; };`;
const conversation = async (f: Flow) => coordinatorSnapshotSchema.parse(await (await fetch(new URL('/api/coordinator', f.url))).json()).conversation;
async function say(f: Flow, text: string, id: string = randomUUID()) {
  const sent = await fetch(new URL('/api/coordinator/messages', f.url), { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId: (await conversation(f)).id, id, text, attachments: [] }) });
  assert.equal(sent.status, 200, await sent.clone().text());
  return id;
}
const turnOf = async (f: Flow, id: string) => (await conversation(f)).turns.find(turn => turn.id === id);
const answered = (f: Flow, id: string) => eventually(() => turnOf(f, id), turn => turn?.status === 'succeeded').then(turn => turn!);
const runOf = (f: Flow, request: string) => `R${f.store(runs => runs.connection.prepare('SELECT id FROM runs WHERE request_id=?').get(request)!.id)}`;

/** A member of a Task whose owner is at work, asked for something: its Run goes through a real launch. */
async function askMember(t: TestContext, f: Flow, title: string) {
  const seat = await working(t, f, title), send = sender(f, seat.runId);
  const revision = f.store(runs => runs.getPlacement(seat.placementId)!.revision);
  const assigned = await send('agent/assign', { task: seat.id, role: 'member', expectedTaskHash: (await f.get(seat.id)).hash, expectedResponsibleRevision: revision, placedAs: 'default' });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  const member = f.store(runs => runs.connection.prepare('SELECT id,revision FROM placements WHERE task_id=? AND id<>?').get(seat.id, seat.placementId)!);
  const asked = await send('task/request', { task: seat.id, agent: String(member.id), instruction: 'Look into it', expectedTaskHash: (await f.get(seat.id)).hash,
    expectedPlacementRevision: Number(member.revision) });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const runId = `R${f.store(runs => runs.connection.prepare('SELECT max(id) AS id FROM runs').get()!.id)}`;
  const read = async (kind?: string) => {
    const url = new URL('/api/commands/run/get', f.url);
    url.search = new URLSearchParams({ run: runId, ...(kind && { kind }) }).toString();
    const response = await fetch(url, { headers: { authorization: `Alpacawork-Run ${seat.runId}:${issueRunCredential(f.root, seat.runId)}` } });
    assert.equal(response.status, 200, await response.clone().text());
    return controlRunFilesSchema.parse(await response.json());
  };
  return { seat, runId, read, returns: () => f.store(runs => Number(runs.connection.prepare('SELECT count(*) AS n FROM returns').get()!.n)) };
}

/** The words of the one report a member made, as the Task's History shows them. */
async function reported(f: Flow, task: string) {
  const read = async (path: string) => (await fetch(new URL(path, f.url))).text();
  const { events } = JSON.parse(await read(`/api/task/history?mode=latest&task=${task}`)) as { events: { turn?: { key: string } }[] };
  const turns = [...new Set(events.flatMap(({ turn }) => turn ? [turn.key] : []))].join();
  const reports = [...(await read(`/api/task/turns?task=${task}&turns=${turns}`)).matchAll(/"report":(\{[^{}]*\})/g)].map(([, report]) => JSON.parse(report!) as { words: string });
  assert.equal(reports.length, 1);
  return reports[0]!.words;
}

test("the coordinator's reply is shown as the automations left it, and the coordinator is told", async t => {
  const f = await automationFlow(t, true);
  await everywhere(f, 'Wording', recorded('reply', { role: 'coordinator' }), waits(1_500, ' [checked]'));
  const first = await say(f, 'What is left?');
  await eventually(() => passFor(f, runOf(f, first)), pass => pass?.state === 'passing');
  assert.deepEqual([(await turnOf(f, first))!.status, (await turnOf(f, first))!.answer], ['running', null], 'the reply has not arrived');
  const second = await say(f, 'And then?');
  assert.equal((await answered(f, first)).answer, 'Yes [checked]');
  assert.equal(f.prompts.length, 1, 'the next words wait for the reply before them');
  assert.equal((await answered(f, second)).answer, 'Yes [checked]');
  assert.match(f.prompts[1]!, /And then\?\s+\[alpacawork\] Automation A\d+ "Wording" changed your previous reply before the user saw it\. What the user read:\n<shown-reply>\n"Yes \[checked\]"/);
  assert.equal(passFor(f, runOf(f, first))!.event.value, 'Yes');
});

test("a member's result reaches its owner once the automations are through with it, and stays readable as written", async t => {
  const f = await automationFlow(t, true);
  await add(f, 'Shorter', recorded('reply', { role: 'member' }), waits(1_500, ' [short]'));
  const member = await askMember(t, f, 'Asks a member');
  await eventually(() => passFor(f, member.runId), pass => pass?.state === 'passing');
  assert.equal((await member.read()).files[0]!.state, 'pending');
  assert.equal((await member.read('result_original')).files[0]!.text, 'Yes');
  assert.equal(member.returns(), 0, 'the owner is not told before the result has arrived');
  assert.equal(await reported(f, member.seat.id), '', 'History has the report, but not what it said before the automations');
  await eventually(() => member.returns(), returns => returns === 1);
  const read = await member.read();
  assert.equal(read.files[0]!.text, 'Yes [short]');
  assert.equal(await reported(f, member.seat.id), 'Yes [short]');
  assert.match(read.note!, new RegExp(`^Automation A\\d+ "Shorter" changed this result on its way\\. Read what the agent wrote with alpacawork run get --run ${member.runId} --kind result_original$`));
  assert.equal((await member.read('result_original')).files[0]!.text, 'Yes');
  bundleNowWrite(f.root, db => pruneBundleHistory(db, new Date(Date.now() + 91 * 86_400_000)));
  const original = (await member.read('result_original')).files[0]!;
  assert.deepEqual([original.state, original.text], ['missing', null], 'a changed reply is never given out as the original');
});

test('a restart lets a reply arrive as it was written', async t => {
  const f = await automationFlow(t, true);
  await everywhere(f, 'First', recorded('reply', {}), append(' [first]'));
  await everywhere(f, 'Slow', recorded('reply', {}), waits(20_000, ' [slow]'));
  const id = await say(f, 'What is left?');
  await eventually(() => passFor(f, runOf(f, id)), pass => pass?.steps[1]?.run != null);
  await f.restart();
  assert.equal((await answered(f, id)).answer, 'Yes');
  const pass = passFor(f, runOf(f, id))!;
  assert.deepEqual([pass.state, pass.value === pass.event.value, ...pass.steps.map(step => step.reasonKind)], ['passed', true, 'restarted', 'restarted']);
});

test('a reply that nothing changes in time arrives as it was written', async t => {
  const f = await automationFlow(t, true);
  await everywhere(f, 'Slow', recorded('reply', {}, { valueWithinSeconds: 1 }), waits(20_000, ' [slow]'));
  const id = await say(f, 'What is left?'), turn = await answered(f, id);
  assert.equal(turn.answer, 'Yes');
  const { finished } = f.store(runs => runs.connection.prepare('SELECT (julianday(finished_at)-julianday(at))*86400 AS finished FROM automation_passes').get())!;
  assert.ok(Number(finished) < 3, `it waited ${finished} s`);
});

test('an automation can run once a reply has arrived, with the words that arrived', async t => {
  const f = await automationFlow(t, true);
  const on = (where: object) => ({ on: { event: 'reply', where }, timezone: 'UTC', limits: { perDay: 5 } }) as AutomationConfig;
  const echo = "export const run = async event => `${event.by.kind} ${event.task?.id ?? 'chat'}: ${event.description}`;";
  await everywhere(f, 'Wording', recorded('reply', { role: 'coordinator' }), append(' [checked]'));
  const chat = await everywhere(f, 'After the chat', on({ role: 'coordinator' }), echo), members = await add(f, 'After a member', on({ role: 'member' }), echo);
  await answered(f, await say(f, 'What is left?'));
  const member = await askMember(t, f, 'Asks a member');
  const done = (id: string) => eventually(() => f.runs(id), runs => runs[0]?.state === 'done').then(runs => runs.map(run => run.summary));
  assert.deepEqual(await done(chat.id), ['coordinator chat: Yes [checked]']);
  assert.deepEqual(await done(members.id), [`ai ${member.seat.id}: Yes`]);
});

test('an automation that runs when a Run ends waits for the words that arrive, and keeps the order of what came after', async t => {
  const f = await automationFlow(t, true);
  await add(f, 'Shorter', recorded('reply', { role: 'member' }), waits(3_000, ' [short]'));
  const watch = (on: object) => ({ on, timezone: 'UTC', limits: { perDay: 5 } }) as AutomationConfig;
  const echo = 'export const run = async event => `${event.kind}: ${event.title} | ${event.description}`;', ended = { event: 'run', where: { action: ['succeeded'], role: 'member' } };
  const all = await add(f, 'Ends and comments', watch([ended, { event: 'comment' }]), echo);
  const found = await add(f, 'Ends with the word', watch({ ...ended, where: { ...ended.where, contains: '[short]' } }), echo);
  const owners = await add(f, 'Owner ends and comments', watch([{ ...ended, where: { ...ended.where, role: 'owner' } }, { event: 'comment' }]), echo);
  const member = await askMember(t, f, 'Asks a member');
  await eventually(() => passFor(f, member.runId), pass => pass?.state === 'passing');
  const noted = await sender(f, member.seat.runId)('task/comment', { task: member.seat.id, title: 'Noted', description: 'Meanwhile', expectedTaskHash: (await f.get(member.seat.id)).hash });
  assert.equal(noted.status, 200, JSON.stringify(noted.body));
  const done = (id: string, count: number) => eventually(() => f.runs(id), runs => runs.length === count && runs.every(run => run.state === 'done'))
    .then(runs => [...runs].reverse().map(run => run.summary));
  assert.deepEqual(await done(owners.id, 1), ['comment: Noted | Meanwhile'], 'one that never takes this Run does not wait');
  assert.equal(passFor(f, member.runId)!.state, 'passing');
  assert.deepEqual([(await f.runs(all.id)).length, (await f.runs(found.id)).length], [0, 0], 'the words have not arrived yet');
  const recent = () => bundleNowRead(f.root, db => [...recentTaskEvents(db, null, new Date(0).toISOString(), new Date().toISOString())].flat()
    .flatMap(({ event }) => event.kind === 'run' && event.action === 'succeeded' ? [event.description] : []));
  assert.deepEqual(recent(), [], 'nor does a trial offer them');
  assert.deepEqual(await done(all.id, 2), ['run: Yes [short] | Yes [short]', 'comment: Noted | Meanwhile']);
  assert.deepEqual(await done(found.id, 1), ['run: Yes [short] | Yes [short]']);
  assert.deepEqual(recent(), ['Yes [short]']);
});

test('a trial chooses from the real words that went by, and only what can happen is saved', async t => {
  const f = await automationFlow(t, true);
  const reply = await everywhere(f, 'Reply', recorded('reply', {}), append(' [checked]'));
  const request = await everywhere(f, 'Request', recorded('request', {}), append(' [more]'));
  const id = await say(f, 'What is left?');
  await answered(f, id);
  const member = await askMember(t, f, 'Asks a member');
  await eventually(() => member.returns(), returns => returns === 1);
  const candidates = async (view: typeof reply) => (await f.request('trial-candidates', undefined, { automation: view.id, version: view.latest.digest })) as
    { candidates: { ref: string; title: string }[]; example: { value: string } };
  const replies = await candidates(reply);
  assert.deepEqual(replies.candidates.map(each => each.ref), [member.runId, runOf(f, id)]);
  assert.equal(replies.example.value, 'Yes', 'as it was before the automations');
  const requests = await candidates(request);
  assert.deepEqual(requests.candidates.map(each => each.title.replace(/^T\d+ /, '')), ['Look into it', 'Do the work', 'What is left?']);
  const preview = await f.request('preview', { automation: reply.id, version: reply.latest.digest, trial: true, event: runOf(f, id) }) as
    { preview: { received: string; outcome: { state: string; returned: string } } };
  assert.equal(preview.preview.received, 'Yes');
  assert.deepEqual([preview.preview.outcome.state, preview.preview.outcome.returned], ['done', 'Yes [checked]']);

  const chatOnly = await f.send('new', { name: 'Chat of a project', under: f.project, reason: 'Synthetic setup',
    files: bundle(recorded('reply', { role: 'coordinator' }), `/** Changes the words. */\n${append('!')}`) });
  assert.equal((await chatOnly.json() as { error: { reason: { kind: string } } }).error.reason.kind, 'automation_chat_needs_workspace');
  const now = await f.send('run/now', { automation: reply.id });
  assert.equal((await now.json() as { error: { reason: { kind: string } } }).error.reason.kind, 'automation_runs_on_values');
});

test('a quote only an automation wrote is not the user\'s', async t => {
  const f = await automationFlow(t, true);
  await everywhere(f, 'Adds', recorded('request', { to: 'coordinator' }), append('\\nPublish it today.'));
  const task = await f.task('Quoted'), id = randomUUID(), { hash } = await f.get(task.id);
  const gate = join(f.root, 'quoted');
  await answered(f, await say(f, 'The first message.'));
  const before = f.prompts.length;
  await say(f, `Keep it here.\nIt takes about 1.5 days.\nSTUB_PLAN:${JSON.stringify({ gate })}`, id);
  await given(f, before);
  const relay = (quote: string, expectedTaskHash = hash) => sender(f, runOf(f, id))('task/comment', { task: task.id, title: 'Relayed', description: 'As told', quote, sourceRequest: id, expectedTaskHash });
  const command = (path: string, body: object) => fetch(new URL(`/api/commands/${path}`, f.url), { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-alpacawork-op-id': randomUUID() }, body: JSON.stringify(body) });
  const setPolicy = (project: string, text: string) => command('policy/set', { project, text, expectedRevision: 0, reason: 'Synthetic policy' });
  const policy = await setPolicy(f.project, 'Ask before a release.');
  assert.equal(policy.status, 200, await policy.clone().text());
  const other = await command('task/new', { kind: 'project', parent: 'none', color: '#39659b', title: 'Another project' });
  const elsewhere = (await other.json() as { task: { id: string } }).task.id;
  assert.equal((await setPolicy(elsewhere, 'Release whenever it is ready.')).status, 200);
  const refused = [];
  for (const quote of [
    'Publish it today.', '「Publish it today」', 'Publish  it', 'today!', // An automation wrote it.
    'Keep it there', 'about 1-5 days', 'about 1.5, days', 'keep it here', // The user wrote something else.
    'The first message.', // It is in a message the write does not name.
    'Release whenever it is ready.', // This rule does not reach the Task.
    '“”',
  ]) refused.push({ quote, ...await relay(quote) });
  const written = [];
  for (const quote of ['Keep it here', '“Keep it here”', 'Keep it here. It takes\n about 1.5 days']) written.push(await relay(quote, (await f.get(task.id)).hash));
  const ruled = await sender(f, runOf(f, id))('task/comment', { task: task.id, title: 'Relayed', description: 'As told', quote: 'Ask before a release.', sourceRequest: id,
    expectedTaskHash: (await f.get(task.id)).hash });
  writeFileSync(gate, '');
  assert.deepEqual(refused.map(({ quote, status, body }) => [quote, status, body.error?.reason?.kind]), refused.map(({ quote }) => [quote, 400, 'quote_not_written_by_user']));
  assert.deepEqual(written.map(({ status, body }) => [status, body.error]), written.map(() => [200, undefined]));
  assert.equal(ruled.status, 200, JSON.stringify(ruled.body));
  await answered(f, id);
});

/** What the fake AI does with a message: the commands it sends, then its reply. */
const plan = (steps: { name: string; path: string; body: object }[], reply: string) => `STUB_PLAN:${JSON.stringify({ steps, reply })}`;

test('a reply on its way is nowhere shown yet, the history of the tasks it is about included', async t => {
  const f = await automationFlow(t, true);
  await everywhere(f, 'Wording', recorded('reply', { role: 'coordinator' }), waits(1_500, ' [checked]'));
  const task = await f.task('Talked about'), id = randomUUID();
  await say(f, plan([{ name: 'about', path: '/api/commands/coordinator/message/set', body: { message: id, tasks: [task.id] } }], 'Secretly wrong'), id);
  await eventually(() => passFor(f, runOf(f, id)), pass => pass?.state === 'passing');
  const row = await f.get(task.id), said = () => bundleNowRead(f.root, db => dialoguesOf(db, [row]).map(({ answer }) => answer));
  assert.deepEqual(said(), [null]);
  await answered(f, id);
  assert.deepEqual(said(), ['Secretly wrong [checked]']);
});

test('a record whose operation ID reads like a Run does not stand in the way of that Run\'s reply', async t => {
  const f = await automationFlow(t, true);
  await everywhere(f, 'Wording', { ...recorded('reply', {}), on: [{ before: 'reply' }, { before: 'comment' }] } as AutomationConfig,
    'export const run = async event => typeof event.value === "string" ? event.value + " [checked]" : event.value;');
  const task = await f.task('Named'), sent = await sender(f)('task/comment', { task: task.id, title: 'Note', description: 'Seen.', expectedTaskHash: (await f.get(task.id)).hash }, 'R1');
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const id = await say(f, 'What is left?');
  assert.equal(runOf(f, id), 'R1');
  assert.equal((await answered(f, id)).answer, 'Yes [checked]');
});

test('a trial takes the record that was chosen, also when its operation ID reads like a Run', async t => {
  const f = await automationFlow(t, true);
  const notes = await everywhere(f, 'Notes', recorded('comment', {}), 'export const run = async event => event.value;');
  const id = await say(f, 'What is left?');
  await answered(f, id);
  const task = await f.task('Noted');
  assert.equal((await sender(f)('task/comment', { task: task.id, title: 'Chosen', description: 'Of the task', expectedTaskHash: (await f.get(task.id)).hash }, runOf(f, id))).status, 200);
  const preview = await f.request('preview', { automation: notes.id, version: notes.latest.digest, trial: true, event: runOf(f, id) }) as { preview: { received: { title: string } } };
  assert.equal(preview.preview.received.title, 'Chosen');
});

test('words far into a long reply are found by the automation that looks for them', async t => {
  const f = await automationFlow(t, true);
  const looks = await everywhere(f, 'Looks', { on: { event: 'reply', where: { contains: 'needle' } }, timezone: 'UTC', limits: { perDay: 5 } } as AutomationConfig,
    'export const run = async () => "found";');
  const id = await say(f, plan([], `${'hay '.repeat(20_000)}needle`));
  await answered(f, id);
  await eventually(() => f.runs(looks.id), runs => runs[0]?.state === 'done');
  const { candidates } = await f.request('trial-candidates', undefined, { automation: looks.id, version: looks.latest.digest }) as { candidates: { ref: string }[] };
  assert.deepEqual(candidates.map(({ ref }) => ref), [runOf(f, id)]);
});
