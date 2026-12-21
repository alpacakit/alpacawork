import { DEFAULT_SCHEMA } from '@alpacawork/contract';
import { decideValues, seedValues } from './helpers/task-values.ts';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { stringify } from 'yaml';
import { DatabaseSync } from 'node:sqlite';
import { controlDatabasePath, openControlDatabase, prepareControlConnection } from '@alpacawork/db';
import { currentTaskLog } from './helpers/control-fixture.ts';
import { taskBodyRead } from './helpers/task-body-read.ts';
import { commandFetch as fetch } from './helpers/command-fetch.ts';
import { createFixtureRun } from './helpers/run-fixture.ts';
import { initializeControlFixture } from './helpers/control-fixture.ts';
import { reconcileLinks } from './return-handling.fixture.ts';
/** The read commands return only what was asked for, with remote file URLs and whole lines. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TaskActor } from '@alpacawork/raw';
import { FileWriter } from '@alpacawork/backend/test-dist/raw/storage.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { RequestService } from '@alpacawork/backend/test-dist/control/requests.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import type { Caller } from '@alpacawork/backend/test-dist/control/authorize.js';
import { readControlSource, readTaskView, readTaskListView, taskListView, taskView } from '@alpacawork/backend/test-dist/control/task-views.js';
import { RunStore } from '@alpacawork/runs';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { PlacementStore } from '@alpacawork/backend/test-dist/control/placements.js';
import { fields } from './runs-fixtures.ts';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { cliRun } from './helpers/http-cli.ts';
import { cliCommand } from './helpers/cli-session.ts';

/** A launch profile that never runs anything: no Run here is left queued for serve to start. */
const AGENTS = stringify({ agents: { "codex": fixtureAgentSetting('codex') } });
const servers = new Map<string, Promise<Awaited<ReturnType<typeof startServer>>>>();
/** The workspace's server, started by the first command, after the records a test prepares are written. */
async function url(root: string): Promise<string> {
    let pending = servers.get(root);
    if (!pending) {
        pending = startServer(root, 0);
        servers.set(root, pending);
    }
    return (await pending).url;
}
async function cli(root: string, args: string[]) {
    const result = await cliCommand(await url(root), args);
    return { code: result.code, stdout: result.stdout, stderr: result.stderr,
        json: result.stdout ? JSON.parse(result.stdout) : null,
        error: result.stderr.trimStart().startsWith('{') ? JSON.parse(result.stderr) : null };
}
/** The Task's responsible placement, placed now (as a store write, which leaves the Task's hash) when it has none. */
function responsibleOf(root: string, taskId: string) {
    const people = new PlacementStore(root);
    try {
        return people.placements(taskId).find(placement => placement.responsible && placement.active)
            ?? people.createAndPlace({ taskId, profileKey: 'codex', responsible: true }).placement;
    }
    finally {
        people.close();
    }
}
/**
 * The root project P1, the test project below it (`project`), and Top, the user's, under that with Child and Sibling,
 * and Grandchild under Child, the agents' own (so no notice wakes a seat). A Task with children keeps its responsible,
 * so Top and Child have one before their children are made.
 */
async function setup(t: TestContext) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-views-')));
    const writer = new FileWriter(root);
    let project: string;
    try {
        writer.save('config.yaml', null, Buffer.from(AGENTS));
        project = initializeControlFixture(root);
    }
    finally {
        writer.close();
    }
    t.after(async () => { await (await servers.get(root))?.close(); servers.delete(root); rmSync(root, { recursive: true, force: true }); });
    const commands = new ControlTaskCommands(root, { kind: 'human' }, { kind: 'human' });
    const create = async (title: string, parentId: string) =>
        (await commands.create({ parentId, userRequested: parentId === project ? null : false, tasks: [{ title }] })).tasks[0];
    const top = await create('Top', project);
    responsibleOf(root, top.id);
    const child = await create('Child', top.id);
    const sibling = await create('Sibling', top.id);
    responsibleOf(root, child.id);
    const grandchild = await create('Grandchild', child.id);
    return { root, project, commands, top, child, sibling, grandchild };
}
type Setup = Awaited<ReturnType<typeof setup>>;
/**
 * Reports on Task `taskId` as its responsible Run does: a person's request starts the Run, `report` writes as the Run
 * with the Task's current hash, and the Run ends; its start and end are applied as a pass applies them. No process runs.
 */
async function asResponsible(h: Setup, taskId: string,
    report: (actor: TaskActor, caller: Caller, expectedTaskHash: string) => Promise<unknown>) {
    const tasks = new ControlTaskStore(h.root);
    const placement = responsibleOf(h.root, taskId);
    const { runId } = await new RequestService(h.root).request({ taskId, mode: 'new', body: 'Work on it', requestId: randomUUID(),
        expectedTaskHash: (await tasks.get(taskId)).hash, expectedPlacementRevision: placement.revision },
    { purpose: 'instruction', actor: { kind: 'human' } });
    const store = new RunStore(h.root, { busyTimeoutMs: 0 });
    try {
        store.write(tx => tx.update({ ...tx.get(runId)!, state: 'running', started_at: new Date().toISOString() }));
        await report({ kind: 'placement', placementId: placement.id },
            { kind: 'run', runId, placementId: placement.id, taskId, role: 'owner', responsible: true }, (await tasks.get(taskId)).hash);
        store.write(tx => tx.finish({ ...tx.get(runId)!, state: 'succeeded', ended_at: new Date().toISOString() },
            { state: 'present', text: 'reply' }));
    }
    finally {
        store.close();
    }
    reconcileLinks(h.root, h.project);
}
/** An internal Task done by its responsible's report. */
const finish = (h: Setup, taskId: string) => asResponsible(h, taskId, (actor, caller, expectedTaskHash) =>
    new TaskReportService(h.root).report({ task: taskId, state: 'done', title: 'Done', description: 'The result is ready for review.', opId: randomUUID(), expectedTaskHash },
        actor, caller));
/** The question `title` the Task's responsible Run asks of its decide value; its ID. */
async function ask(h: Setup, taskId: string, title: string, description: string): Promise<string> {
    const opId = randomUUID();
    await asResponsible(h, taskId, (actor, caller, expectedTaskHash) => new TaskReportService(h.root).report({ task: taskId,
        state: 'waiting', askTo: 'user', title, description, opId, expectedTaskHash }, actor, caller));
    return opId;
}

test('task get returns the Task with its kind, project, mark, questions and review Run, and more only when asked', async (t) => {
    const h = await setup(t);
    const plain = (await cli(h.root, ['task', 'get', '--task', h.child.id]));
    assert.equal(plain.code, 0);
    assert.deepEqual(Object.keys(plain.json).sort(), ['agents', 'answersGiven', 'checklist', 'checklistSubmissions',
        'decisionsMade', 'deliverables', 'dependencies', 'errors', 'incomingQuestions',
        'questions', 'relevantAnswers', 'requestedByUser', 'result', 'reviewRun', 'shelf', 'task']);
    assert.deepEqual(plain.json.shelf, { listed: true, shelvedBy: [], restoreTarget: null });
    assert.deepEqual(plain.json.dependencies, { after: [], started: false, waiting: false });
    assert.deepEqual(Object.keys(plain.json.task).sort(), ['baseState', 'folder', 'hash', 'hold', 'id', 'kind', 'lifecycle',
        'parentId', 'projectId', 'state', 'title', 'userRequested']);
    assert.equal(plain.json.task.values, undefined);
    const fields = await cli(h.root, ['task', 'get', '--task', h.child.id, '--include', 'fields']);
    assert.deepEqual(fields.json.task.fields, { fields: [...DEFAULT_SCHEMA], from: null });
    assert.deepEqual([plain.json.task.baseState, plain.json.task.hold], ['todo', false]);
    // The agents' own Task: no question, nothing under review, and not the user's.
    assert.deepEqual([plain.json.task.kind, plain.json.task.projectId, plain.json.task.userRequested], ['task', h.project, false]);
    assert.deepEqual([plain.json.questions, plain.json.reviewRun, plain.json.requestedByUser], [[], null, null]);
    assert.ok(!('openObligations' in plain.json), 'full open work is an explicit read, not default context');
    const open = await cli(h.root, ['task', 'get', '--task', h.child.id, '--include', 'openObligations']);
    assert.equal(open.code, 0, open.stderr);
    assert.deepEqual(open.json.openObligations, { requests: [], returns: [] });
    assert.deepEqual(open.json.errors, []);
    // A person's Task is the user's, asked for when it was created.
    const top = (await cli(h.root, ['task', 'get', '--task', h.top.id])).json;
    assert.deepEqual([top.task.userRequested, top.requestedByUser], [true, { at: currentTaskLog(h.root, h.top.id)[0]!.at }]);
    const project = (await cli(h.root, ['task', 'get', '--task', h.project])).json;
    assert.deepEqual([project.task.kind, project.task.projectId, project.task.parentId, project.task.userRequested,
        project.requestedByUser], ['project', h.project, 'P1', false, null]);
    assert.equal(plain.json.task.folder, new URL(`/api/tasks/${h.child.id}/file?path=`, await url(h.root)).href);
    const folder = join(h.root, 'tasks', h.child.id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'note.txt'), 'artifact');
    const more = (await cli(h.root, ['task', 'get', '--task', h.child.id, '--log', '1', '--runs', '2', '--include', 'files']));
    assert.equal(more.json.task.log.length, 1);
    assert.equal(more.json.task.log[0].kind, 'created');
    assert.deepEqual(more.json.runs, []);
    assert.deepEqual(more.json.task.files.map((file: {
        path: string;
    }) => file.path), [new URL(`/api/tasks/${h.child.id}/file?path=note.txt`, await url(h.root)).href]);
    assert.equal(await (await fetch(more.json.task.files[0].path)).text(), 'artifact');
    // 0 asks for none of them; it must not fall back to all of them.
    const saved = await h.commands.update({ id: h.child.id, values: { notes: 'more log' }, expectedTaskHash: h.child.hash });
    assert.equal((await cli(h.root, ['task', 'get', '--task', h.child.id, '--log', '100'])).json.task.log.length, 2);
    const none = (await cli(h.root, ['task', 'get', '--task', h.child.id, '--log', '0', '--runs', '0'])).json;
    assert.deepEqual([none.task.log, none.runs], [[], []]);
    assert.deepEqual((await cli(h.root, ['task', 'get', '--task', h.child.id, '--log', '1'])).json.task.log.map((entry: {
        kind: string;
    }) => entry.kind), ['body_updated']);
    await new TaskReportService(h.root).report({ task: h.child.id, state: 'held', opId: randomUUID(),
        expectedTaskHash: none.task.hash }, { kind: 'human' }, { kind: 'human' });
    // With no history requested, the CLI still gives an agent the held Task's actual current base.
    const held = (await cli(h.root, ['task', 'get', '--task', h.child.id, '--log', '0'])).json;
    assert.deepEqual([held.task.state, held.task.baseState, held.task.hold, held.task.log], ['held', 'todo', true, []]);
});
test('task get lists open questions and --question gives one\'s full text as fixed when asked; another Task\'s is not found', async (t) => {
    const h = await setup(t);
    const values = { conclusion: 'Waiting for a selection', notes: 'Choose a color.', decide: [{ decide_kind: 'choose', decide_question: 'Color',
        decide_choices: [{ decide_choice: 'Red', decide_choice_detail: 'Stands out', decide_choice_recommended: 'Reads at a glance' },
            { decide_choice: 'Blue', decide_choice_detail: 'Calm' }, { decide_choice: 'Green' }],
        decide_note: 'All pass contrast', decide_stop: 'The button stays grey' }, { decide_kind: 'choose', decide_question: 'Label' }] };
    await h.commands.update({ id: h.top.id, values, expectedTaskHash: h.top.hash });
    const questionId = await ask(h, h.top.id, 'Which colour', 'Pick the colour of the button');
    // The text an agent reads: the note as written, the recommendation and what stopping means led by what they are.
    const text = ['### 1 Color', '#### Red', 'Stands out', 'Recommended: Reads at a glance', '#### Blue', 'Calm', '#### Green', '',
        'All pass contrast', '', 'Stop: The button stays grey', '', 'Question kind: choose', '', '### 2 Label', 'Question kind: choose'].join('\n');
    const asked = (await cli(h.root, ['task', 'get', '--task', h.top.id])).json;
    // Top's requester is the user: the question asks the user, in short; its full text comes only when asked for.
    assert.deepEqual(asked.questions.map((question: { id: string; destination: {kind:string}; title: string; summary: string }) =>
        [question.id, question.destination.kind, question.title, question.summary]), [[questionId, 'user', 'Which colour', 'Pick the colour of the button']]);
    assert.equal('question' in asked, false);
    assert.deepEqual(['text', 'decide'].filter(key => key in asked.questions[0]), []);
    const first = (await cli(h.root, ['task', 'get', '--task', h.top.id, '--question', questionId])).json.question;
    assert.deepEqual([first.id, first.state, first.text, 'answer' in first], [questionId, 'open', text, false]);
    // Rewriting the values leaves the question as it was asked.
    await h.commands.update({ id: h.top.id, values: { conclusion: 'Rewritten', decide: null }, expectedTaskHash: asked.task.hash });
    assert.deepEqual((await cli(h.root, ['task', 'get', '--task', h.top.id, '--question', questionId])).json.question, first);
    const other = await cli(h.root, ['task', 'get', '--task', h.child.id, '--question', questionId]);
    assert.equal(other.code, 2);
    assert.equal(other.error.error.code, 'not_found');
    assert.equal((await fetch(new URL(`/api/commands/task/get?task=${h.child.id}&question=${questionId}`, await url(h.root)))).status, 404);
    // An answer is kept with what it said item by item, read when it came: the recommended choice, and none with words.
    await new TaskRequestService(h.root).answer({ task: h.top.id, question: questionId, body: '1-Red\n2-other Say "Go"', opId: randomUUID() },
        { kind: 'human' }, { kind: 'human' });
    const answered = (await cli(h.root, ['task', 'get', '--task', h.top.id, '--question', questionId])).json.question;
    assert.deepEqual([answered.answerSource, answered.answerHasWords, answered.items.map((item: any) => [item.kind, item.answer])],
        ['user', true, [['choose', { n: 1, kind: 'choice', choice: 1, recommended: true, words: false }],
            ['choose', { n: 2, kind: 'other', words: true }]]]);
    // Leaf with no descendants, incoming questions, or decisions (H empty): its own user question and --question still appear.
    await h.commands.update({ id: h.grandchild.id, values: { decide: [{ decide_kind: 'choose', decide_question: 'Solo choice' }] },
        expectedTaskHash: h.grandchild.hash });
    const leafQuestionId = await ask(h, h.grandchild.id, 'Solo question', 'Confirm leaf choice');
    const leafView = (await cli(h.root, ['task', 'get', '--task', h.grandchild.id])).json;
    assert.deepEqual(leafView.questions.map((q: { id: string; destination: { kind: string } }) => [q.id, q.destination.kind]),
        [[leafQuestionId, 'user']]);
    const leafDetail = (await cli(h.root, ['task', 'get', '--task', h.grandchild.id, '--question', leafQuestionId])).json.question;
    assert.deepEqual([leafDetail.id, leafDetail.state, leafDetail.destination], [leafQuestionId, 'open', { kind: 'user' }]);
});
test('an instruction without a prior result reports an ignored decision', async (t) => {
    const h = await setup(t);
    await h.commands.update({ id: h.top.id, values: { decide: [{ decide_kind: 'accept', decide_question: 'Merge the card?' }] }, expectedTaskHash: h.top.hash });
    const questionId = await ask(h, h.top.id, 'Merge the card', 'The card is ready to merge');
    const placement = responsibleOf(h.root, h.top.id), opId = randomUUID();
    const service = new TaskRequestService(h.root);
    const input = { task: h.top.id, body: 'The card sits too low; move it up and make it load faster',
        opId, expectedTaskHash: (await new ControlTaskStore(h.root).get(h.top.id)).hash, expectedPlacementRevision: placement.revision,
        decision: 'fix' as const, cause: 'shortfall' as const, aspects: ['look_feel', 'speed'] as ('look_feel' | 'speed')[] };
    const send = () => service.request(input, { kind: 'main', provider: 'claude', conversationId: 'c1' }, { kind: 'human' });
    const sent = await send();
    assert.equal(sent.outcome.kind, 'request_accepted');
    const read = (await cli(h.root, ['task', 'get', '--task', h.top.id, '--include', 'reasons'])).json;
    assert.equal(sent.ignoredDecision, true);
    await t.test('retrying the same instruction returns the same receipt with its ignored decision', async () => {
        const replay = await send();
        assert.deepEqual(replay.outcome, sent.outcome);
        assert.equal(replay.ignoredDecision, true);
    });
    assert.deepEqual(read.reasons, []);
    // The question the instruction came instead of an answer to names it.
    const withdrawn = (await cli(h.root, ['task', 'get', '--task', h.top.id, '--question', questionId])).json.question;
    assert.deepEqual([withdrawn.state, withdrawn.items.map((item: { kind: string }) => item.kind), withdrawn.replacedBy], ['withdrawn', ['accept'], opId]);
    // The same records come on every row of the list, without the question's full text.
    const listed = (await cli(h.root, ['task', 'get', '--task', h.top.id, '--include', 'closedQuestions'])).json.questions;
    assert.deepEqual(listed.map((q: Record<string, unknown>) => [q.id, (q.items as { kind: string }[]).map(item => item.kind), q.replacedBy, 'text' in q]), [[questionId, ['accept'], opId, false]]);
    // Reasons are included on request.
    assert.equal((await cli(h.root, ['task', 'get', '--task', h.top.id])).json.reasons, undefined);
});
test('a late instruction naming a manually withdrawn question does not change its history to a replacement', async (t) => {
    const h = await setup(t);
    const report = new TaskReportService(h.root), question = randomUUID();
    await h.commands.update({ id: h.top.id, values: { decide: [{ decide_kind: 'choose', decide_question: 'Which format?' }] },
        expectedTaskHash: h.top.hash });
    await asResponsible(h, h.top.id, async (actor, caller, expectedTaskHash) => {
        await report.report({ task: h.top.id, state: 'waiting', askTo: 'user', title: 'Format', description: 'Choose a format.',
            opId: question, expectedTaskHash }, actor, caller);
        await report.report({ task: h.top.id, withdraw: question, opId: randomUUID(),
            expectedTaskHash: (await new ControlTaskStore(h.root).get(h.top.id)).hash }, actor, caller);
    });
    await new TaskRequestService(h.root).answer({ task: h.top.id, question, body: 'Use the short format.', opId: randomUUID() },
        { kind: 'human' }, { kind: 'human' });
    const detail = (await cli(h.root, ['task', 'get', '--task', h.top.id, '--question', question])).json.question;
    assert.deepEqual([detail.state, detail.replacedBy], ['withdrawn', null]);
});
test('a question is refused until each of its items says what it asks', async (t) => {
    const h = await setup(t);
    await h.commands.update({ id: h.top.id, values: { decide: [{ decide_question: 'Color' }] }, expectedTaskHash: h.top.hash });
    await assert.rejects(ask(h, h.top.id, 'Which colour', 'Pick the colour'), (error: { reason?: { kind: string } }) =>
        error.reason?.kind === 'question_kind_missing');
});
test('task get --include usage adds own and all descendant Run totals only on request', async (t) => {
    const h = await setup(t);
    const counters = (input: number) => ({ input, cacheRead: 0, cacheWrite: 0, output: 1 });
    const placements = new Map([h.child.id, h.grandchild.id].map(taskId => [taskId, responsibleOf(h.root, taskId).id]));
    const store = new RunStore(h.root, { busyTimeoutMs: 3000 });
    try {
        for (const [task, input] of [[h.child.id, 10], [h.grandchild.id, 20]] as const)
            store.write(tx => {
                const queued = createFixtureRun(store, tx, fields({ task, cwd: h.root, placementId: placements.get(task)! }), 'fixture prompt');
                const started = { ...queued, state: 'running' as const, started_at: '2026-10-05T12:00:00Z',
                  pids: { manager: null, agent: 1234 } };
                tx.update(started);
                tx.finish({ ...started, state: 'succeeded', ended_at: '2026-10-05T12:01:00Z',
                    exit: { code: 0, signal: null }, usage: { conversation: counters(input), run: counters(input), includesEarlier: false } }, { state: 'present', text: 'fixture reply' });
            });
    }
    finally {
        store.close();
    }
    const ordinary = (await cli(h.root, ['task', 'get', '--task', h.child.id]));
    assert.equal(ordinary.code, 0, JSON.stringify(ordinary.error));
    assert.equal('usage' in ordinary.json, false);
    const result = (await cli(h.root, ['task', 'get', '--task', h.child.id, '--include', 'usage']));
    assert.equal(result.code, 0, JSON.stringify(result.error));
    assert.deepEqual([result.json.usage.own.tokens.input, result.json.usage.subtree.tokens.input], [10, 30]);
    assert.deepEqual([result.json.usage.own.runMs, result.json.usage.subtree.runMs], [60000, 120000]);
});
test('task list keeps the project path to each row, with depth, all and text', async (t) => {
    const h = await setup(t);
    const projects = ['P1', h.project];
    await h.commands.lifecycle({ id: h.sibling.id, action: 'archive', expectedTaskHash: h.sibling.hash });
    const ids = async (args: string[]) => (await cli(h.root, ['task', 'list', ...args])).json.tasks.map((task: {
        id: string;
    }) => task.id);
    const whole = (await cli(h.root, ['task', 'list'])).json;
    assert.deepEqual(Object.keys(whole), ['tasks', 'errors']);
    assert.deepEqual(Object.keys(whole.tasks[0]), ['id', 'kind', 'parentId', 'lifecycle', 'title', 'state']);
    assert.deepEqual(whole.tasks.map((task: { kind: string }) => task.kind), ['project', 'project', 'task', 'task', 'task']);
    assert.deepEqual((await ids([])), [...projects, h.top.id, h.child.id, h.grandchild.id]);
    assert.deepEqual((await ids(['--all'])), [...projects, h.top.id, h.child.id, h.sibling.id, h.grandchild.id]);
    assert.deepEqual((await ids(['--under', h.child.id])), [h.child.id, h.grandchild.id]);
    assert.deepEqual((await ids(['--under', h.top.id, '--depth', '1', '--all'])), [h.top.id, h.child.id, h.sibling.id]);
    // The root project is at depth 1, the test project at 2, Top at 3.
    assert.deepEqual((await ids(['--depth', '1'])), ['P1']);
    assert.deepEqual((await ids(['--depth', '3'])), [...projects, h.top.id]);
    assert.deepEqual((await ids(['--under', h.top.id, '--depth', '0'])), [h.top.id]);
    assert.deepEqual((await ids(['--text', 'grand'])), [...projects, h.top.id, h.child.id, h.grandchild.id]);
    assert.equal((await cli(h.root, ['task', 'list', '--under', 'T999'])).code, 2);
});
test('task list omits done by default, preserves ancestors and selects states explicitly', async (t) => {
    // The agents' own Tasks finish as done when their Run reports it; the user's would wait for review.
    const h = await setup(t);
    const projects = ['P1', h.project];
    await finish(h, h.sibling.id);
    await finish(h, h.grandchild.id);
    const result = async (args: string[]) => (await cli(h.root, ['task', 'list', ...args]));
    const ids = async (args: string[]) => (await result(args)).json.tasks.map((task: {
        id: string;
    }) => task.id);
    assert.deepEqual(Object.keys((await result([])).json), ['tasks', 'errors']);
    assert.deepEqual((await ids([])), [...projects, h.top.id, h.child.id]);
    assert.deepEqual((await ids(['--under', h.top.id, '--depth', '1'])), [h.top.id, h.child.id]);
    assert.deepEqual((await ids(['--under', h.child.id, '--depth', '0'])), [h.child.id]);
    assert.deepEqual((await ids(['--under', h.sibling.id])), []);
    const all = [...projects, h.top.id, h.child.id, h.sibling.id, h.grandchild.id];
    assert.deepEqual((await ids(['--state', 'done'])), all);
    // A project has no working state of its own: it stays todo.
    assert.deepEqual((await ids(['--state', 'todo'])), [...projects, h.top.id, h.child.id]);
    assert.deepEqual((await ids(['--state', 'doing'])), []);
    assert.deepEqual((await ids(['--state', 'waiting'])), []);
    assert.deepEqual((await ids(['--state', 'done', '--state', 'todo'])), all);
    assert.deepEqual((await ids(['--state', 'all'])), all);
    assert.deepEqual((await ids(['--text', 'Sibling'])), [...projects, h.top.id, h.sibling.id]);
    assert.deepEqual((await ids(['--text', 'Sibling', '--state', 'doing'])), []);
    assert.deepEqual((await ids(['--under', h.child.id, '--text', 'grand'])), [h.child.id, h.grandchild.id]);
    assert.deepEqual((await ids(['--under', h.child.id, '--depth', '0', '--text', 'grand'])), []);
    assert.equal((await result(['--state', 'unknown'])).code, 2);
    const saved = (await cli(h.root, ['task', 'get', '--task', h.sibling.id])).json.task;
    await h.commands.lifecycle({ id: h.sibling.id, action: 'archive', expectedTaskHash: saved.hash });
    assert.deepEqual((await ids(['--state', 'done'])), [...projects, h.top.id, h.child.id, h.grandchild.id]);
    assert.deepEqual((await ids(['--all', '--state', 'done'])), all);
});
test('the --under Task comes first, then the rest in ID order', async (t) => {
    const h = await setup(t);
    const later = (await h.commands.create({ parentId: h.project, userRequested: null, tasks: [{ title: 'Later' }] })).tasks[0];
    // A task that gets a child keeps its responsible.
    responsibleOf(h.root, later.id);
    const moved = await h.commands.move({ id: h.top.id, parentId: later.id, expectedTaskHash: h.top.hash });
    assert.ok(moved);
    const ids = (await cli(h.root, ['task', 'list', '--under', later.id, '--depth', '1'])).json.tasks.map((task: {
        id: string;
    }) => task.id);
    assert.deepEqual(ids, [later.id, h.top.id]);
    const at = async (under: string, depth: number) => (await cli(h.root, ['task', 'list', '--under', under, '--depth', String(depth)])).json.tasks.map((task: {
        id: string;
    }) => task.id);
    assert.deepEqual((await at(later.id, 2)), [later.id, h.top.id, h.child.id, h.sibling.id]);
    assert.deepEqual((await at(h.child.id, 1)), [h.child.id, h.grandchild.id]);
    assert.deepEqual((await at(h.child.id, 0)), [h.child.id]);
});
test('relative file paths are refused and nothing is written in the root', async (t) => {
    const h = await setup(t);
    const before = readdirSync(h.root).sort();
    writeFileSync(join(h.root, 'relative.md'), '{}');
    const refused = await Promise.all([
        ['task', 'update', '--task', h.child.id, '--values-file', 'relative.md', '--expected-task-hash', h.child.hash,
            '--op-id', globalThis.crypto.randomUUID()],
        ['task', 'report', '--task', h.child.id, '--state', 'doing', '--title', 'Snapshot', '--values-file', 'relative.md',
            '--expected-task-hash', h.child.hash, '--op-id', globalThis.crypto.randomUUID()],
        ['task', 'request', '--task', h.child.id, '--instruction-file', 'relative.md', '--op-id', 'x',
            '--expected-task-hash', h.child.hash, '--expected-placement-revision', '1'],
    ].map(async (args) => (await cli(h.root, args))));
    for (const result of refused) {
        assert.equal(result.code, 2);
        assert.equal(result.error.error.code, 'invalid_input');
        assert.match(result.error.error.message, /absolute/);
    }
    assert.equal((await cli(h.root, ['task', 'get', '--task', h.child.id])).json.task.hash, h.child.hash);
    assert.deepEqual(readdirSync(h.root).filter(name => name !== 'relative.md').sort(), before);
    // The old names are gone, not aliases.
    const oldDelivery = (await cli(h.root, ['delivery', 'get', '--request-id', 'D' + '0'.repeat(64)]));
    assert.equal(oldDelivery.code, 2);
    assert.match(oldDelivery.stderr, /^error:/);
});
test('--log and --runs return the latest n, and 0 returns none even when there are some', async (t) => {
    const h = await setup(t);
    let hash = h.child.hash;
    for (const notes of ['first', 'second'])
        hash = (await h.commands.update({ id: h.child.id, values: { notes }, expectedTaskHash: hash })).task.hash;
    const placementId = responsibleOf(h.root, h.child.id).id;
    const store = new RunStore(h.root, { busyTimeoutMs: 3000 });
    try {
        // Ten Runs, so the latest are R9 and R10: in Run order, not in the order of their IDs' text.
        for (let n = 0; n < 10; n++)
            store.write(tx => {
                const started = { ...createFixtureRun(store, tx, fields({ task: h.child.id, cwd: h.root, placementId }), 'fixture'),
                    state: 'running' as const, started_at: '2026-10-03T00:00:00Z' };
                tx.update(started);
                tx.finish({ ...started, state: 'succeeded', ended_at: '2026-10-03T00:01:00Z', exit: { code: 0, signal: null } },
                    { state: 'present', text: 'reply' });
            });
    }
    finally {
        store.close();
    }
    const full = await readControlSource(h.root);
    const source = { ...full, runs: [...full.runs].reverse() };
    const log = full.tasks.find(task => task.id === h.child.id)!.log.map(entry => entry.id);
    assert.equal(log.length, 3);
    const at = (n: number) => taskView(source, h.child.id, { log: n, runs: n });
    assert.deepEqual([at(0).task.log, at(0).runs], [[], []]);
    assert.deepEqual([at(2).task.log?.map(entry => entry.id), at(2).runs?.map(run => run.id)], [log.slice(1), ['R9', 'R10']]);
    assert.deepEqual([at(20).task.log?.length, at(20).runs?.length], [3, 10]);
});

test('formal CLI reads only needed Task text and keeps full search and snapshot results', async t => {
    const h = await setup(t);
    const notes = new Map([[h.top, 'parent body\n'.repeat(40)], [h.child, 'child 😀\n'.repeat(40)],
        [h.sibling, 'sibling body\n'.repeat(40)], [h.grandchild, 'grandchild search\n'.repeat(40)]]);
    for (const [task, text] of notes) await h.commands.update({ id: task.id, values: { notes: text }, expectedTaskHash: task.hash });
    // What SQLite returns of a Task's values: their JSON text.
    const valueBytes = async (id: string) => Buffer.byteLength(JSON.stringify((await new ControlTaskStore(h.root).get(id)).values));
    const childBytes = await valueBytes(h.child.id);
    const summary = { project_summary: 'Work tracked by this project' };
    await h.commands.update({ id: h.project, values: { ...summary, project_policy: 'Track work here.\n'.repeat(20) },
        reason: 'Track work policy for test', expectedTaskHash: (await new ControlTaskStore(h.root).get(h.project)).hash });
    // The root project has no values.
    const listBytes = Buffer.byteLength(JSON.stringify(summary.project_summary));
    let allBytes = Buffer.byteLength('{}') + await valueBytes(h.project);
    for (const task of notes.keys()) allBytes += await valueBytes(task.id);
    const full = await readControlSource(h.root);
    const extra = {
        dependencies: { after: [], started: false, waiting: false },
        deliverables: [],
        checklist: { summary: { ok: 0, ng: 0, unchecked: 0, excluded: 0 }, items: [] },
        checklistSubmissions: {},
    };
    for (const options of [{}, { log: 2, runs: 1 }, { include: ['usage'] as const },
        { include: ['files'] as const }, { include: ['estimateExamples'] as const }, { include: ['openObligations'] as const }])
        assert.deepEqual(await readTaskView(h.root, h.child.id, options, null), {
            ...taskView(full, h.child.id, options), ...extra,
        });
    for (const options of [{}, { under: h.child.id, depth: 1 }, { text: 'search' }, { text: '' },
        { depth: 1 }, { all: true, state: ['all'] as const }, { kind: 'project' as const }])
        assert.deepEqual(await readTaskListView(h.root, options, null), taskListView(full, options));
    // Non-aggregate task get reads only target + ancestors (4 rows: P1, project, top, child); aggregate reads keep all 6.
    for (const [options, view, expectedRows] of [[[], {}, 4], [['--log', '0', '--runs', '0'], { log: 0, runs: 0 }, 4],
        [['--include', 'usage'], { include: ['usage'] as const }, 6], [['--include', 'files'], { include: ['files'] as const }, 4],
        [['--include', 'estimateExamples'], { include: ['estimateExamples'] as const }, 4],
        [['--include', 'openObligations'], { include: ['openObligations'] as const }, 6]] as const) {
        const result = await cli(h.root, ['task', 'get', '--task', h.child.id, ...options]);
        assert.equal(result.code, 0, result.stderr);
        assert.equal(result.json.task.values.notes, notes.get(h.child)!.trim());
        const { reads } = await taskBodyRead(() => readTaskView(h.root, h.child.id, view, null));
        assert.equal(reads.rows, expectedRows, `unexpected row count for ${options.join(' ') || 'default'}`);
        assert.equal(reads.bytes, childBytes);
    }
    for (const [options, view] of [[[], {}], [['--under', h.child.id, '--depth', '0'], { under: h.child.id, depth: 0 }], [['--state', 'all', '--all'], { state: ['all'] as const, all: true }]] as const) {
        const result = await cli(h.root, ['task', 'list', ...options]);
        assert.equal(result.code, 0, result.stderr);
        const { reads } = await taskBodyRead(() => readTaskListView(h.root, view, null));
        assert.equal(reads.rows, 6);
        assert.equal(reads.bytes, listBytes, 'a list without text search reads only project summaries');
    }
    const search = await taskBodyRead(() => readTaskListView(h.root, { text: 'search' }, null));
    assert.equal(search.reads.bytes, allBytes);
    assert.deepEqual((search.result as { tasks: { id: string }[] }).tasks.map(task => task.id), ['P1', h.project, h.top.id, h.child.id, h.grandchild.id]);
    assert.equal((await cli(h.root, ['task', 'get', '--task', 'T999'])).code, 2);
});

test('task get retains project Run diagnostics while metadata lists avoid unrelated execution data', async t => {
    const h = await setup(t);
    const ids = [h.child.id, h.sibling.id].map(taskId => responsibleOf(h.root, taskId).id);
    const runs = new RunStore(h.root, { busyTimeoutMs: 1000 });
    const records = runs.write(tx => [h.child.id, h.sibling.id].map((task, i) => {
        const queued = createFixtureRun(runs, tx, fields({ task, placementId: ids[i]!, agent: 'codex', cwd: h.root }), 'fixture');
        const started = { ...queued, state: 'running' as const, started_at: '2026-10-01T00:00:00Z' };
        tx.update(started);
        const ended = { ...started, state: 'succeeded' as const, ended_at: '2026-10-01T00:01:00Z', exit: { code: 0, signal: null } };
        tx.finish(ended, { state: 'present', text: 'reply' });
        return ended;
    }));
    runs.close();
    const db = prepareControlConnection(new DatabaseSync(controlDatabasePath(h.root)));
    t.after(() => db.close());
    const read = () => readTaskView(h.root, h.child.id, { include: ['openObligations'] as const }, null);
    assert.deepEqual((await read()).errors, []);
    assert.equal((await cli(h.root, ['task', 'get', '--task', h.child.id])).code, 0, 'read once before the sibling\'s corruption');
    db.prepare("UPDATE runs SET record=json_set(record,'$.agent','Invalid Agent') WHERE id=?").run(Number(records[1]!.id.slice(1)));
    const get = await cli(h.root, ['task', 'get', '--task', h.child.id, '--runs', '3', '--include', 'usage', '--include', 'estimateExamples', '--include', 'openObligations']);
    assert.equal(get.code, 4, get.stderr);
    assert.equal(get.json.errors[0].code, 'runs_unavailable');
    assert.equal(get.json.agents[0].runtime.displayState, 'unknown');
    assert.deepEqual(get.json.runs, []);
    assert.equal(get.json.openObligations, null, 'an unreadable project is unknown, never an empty successful list');
    const degraded = await read();
    assert.equal(degraded.openObligations, null);
    assert.equal(degraded.agents[0]!.runtime.displayState, 'unknown');
    assert.ok(degraded.errors.some(error => error.code === 'runs_unavailable'));
    assert.equal(get.json.estimateExamples, null, "no reference Run remains when the project Run read is unavailable");
    const list = await cli(h.root, ['task', 'list', '--under', h.child.id, '--depth', '0']);
    assert.equal(list.code, 0);
    assert.deepEqual(list.json.errors, []);
    db.prepare('UPDATE runs SET record=? WHERE id=?').run(JSON.stringify(records[1]), Number(records[1]!.id.slice(1)));
    assert.deepEqual((await read()).errors, []);
    // Corruption of the immutable source is rejected at the write boundary.
    assert.throws(() => db.prepare("UPDATE task_log SET entry='null' WHERE task_id=(SELECT id FROM tasks WHERE external_id=?)")
        .run(h.sibling.id), /immutable/);
    assert.throws(() => db.prepare("UPDATE requests SET author='{}' WHERE id=?").run(records[1]!.requestId), /immutable/);
    const recovered = await cli(h.root, ['task', 'get', '--task', h.child.id, '--include', 'openObligations']);
    assert.equal(recovered.code, 0, recovered.stderr);
    assert.deepEqual(recovered.json.openObligations, { requests: [], returns: [] });
    assert.deepEqual(recovered.json.errors, []);
});

test('unread values are explicit', async t => {
    const h = await setup(t);
    const source = await readControlSource(h.root);
    const partial = { ...source, tasks: source.tasks.map(task => task.id === h.child.id ? { ...task, values: undefined } : task) };
    assert.throws(() => taskView(partial, h.child.id), { code: 'read_failed' });
    assert.throws(() => taskListView(partial, { text: 'Child' }), { code: 'read_failed' });
});

test('non-aggregate task get ignores unrelated corrupt rows while affected reads, aggregates and list fail', async t => {
    const h = await setup(t);
    responsibleOf(h.root, h.sibling.id);
    const siblingChild = (await h.commands.create({ parentId: h.sibling.id, userRequested: false,
        tasks: [{ title: 'Sibling child' }] })).tasks[0]!;
    await url(h.root); // Start against a valid DB before injecting a read fault.
    const db = prepareControlConnection(new DatabaseSync(controlDatabasePath(h.root)));
    const originalRevision = Number(db.prepare('SELECT revision FROM tasks WHERE external_id=?').get(h.sibling.id)!.revision);
    const unsafeRevision = 9007199254740993n;
    try {
        // The existing STRICT schema permits this positive 64-bit integer while keeping external_id intact.
        db.prepare('UPDATE tasks SET revision=? WHERE external_id=?').run(unsafeRevision, h.sibling.id);
        assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        await assert.rejects(() => readControlSource(h.root), { code: 'ERR_OUT_OF_RANGE' });
        // Non-aggregate get outside R succeeds.
        for (const args of [['get', '--task', h.top.id], ['get', '--task', h.top.id, '--log', '0'],
            ['get', '--task', h.child.id]]) {
            const result = await cli(h.root, ['task', ...args]);
            assert.equal(result.code, 0, result.stderr);
        }
        // Reads whose scope includes the corrupt row (itself, its child, aggregate get, and list) fail with code 3.
        for (const args of [['get', '--task', h.sibling.id], ['get', '--task', siblingChild.id],
            ['get', '--task', h.top.id, '--include', 'usage'], ['get', '--task', h.top.id, '--include', 'openObligations'],
            ['list'], ['list', '--text', 'Top']]) {
            const result = await cli(h.root, ['task', ...args]);
            assert.equal(result.code, 3, `${args.join(' ')}: ${result.stderr}`);
            assert.equal(result.json, null);
            assert.equal(result.error.error.code, 'unavailable');
            assert.match(result.error.error.message, /9007199254740993/);
        }
    } finally {
        db.prepare('UPDATE tasks SET revision=? WHERE external_id=?').run(originalRevision, h.sibling.id);
        db.close();
    }
});

test('task list validates opt-in scopes and positive limits through the CLI', async t => {
    const h = await setup(t);
    for (const args of [['--in', 'history'], ['--text', 'Child', '--in', 'prompt'],
        ['--text', 'Child', '--limit', '0'], ['--text', 'Child', '--limit', '-1'],
        ['--text', 'Child', '--limit', '1.5'], ['--text', '', '--in', 'history']]) {
        assert.equal((await cli(h.root, ['task', 'list', ...args])).code, 2, args.join(' '));
    }
    // The program itself exits with the refusal's status.
    assert.equal((await cliRun(await url(h.root), ['task', 'list', '--in', 'history'])).code, 2);
    const result = await cli(h.root, ['task', 'list', '--text', 'Child', '--in', 'history,runs', '--in', 'files', '--limit', '10']);
    assert.equal(result.code, 0, result.stderr);
    assert.ok(result.json.tasks.length <= 10);
    assert.deepEqual(result.json.tasks.filter((task: any) => task.match).map((task: any) => task.id), [h.child.id, h.grandchild.id]);
    assert.equal(result.json.tasks.at(-1).match.kind, 'title');
});

test('task list searches canonical history text, requests and results, never Run prompts', async t => {
    const h = await setup(t);
    await h.commands.update({ id: h.child.id, values: { decide: [{ decide_kind: 'choose', decide_question: 'fixed-question-only', decide_choices: [
        { decide_choice: 'Keep', decide_choice_detail: 'Nothing moves\nfixed-detail-only stays', decide_choice_recommended: 'fixed-reason-only' }],
    decide_stop: 'fixed-stop-only' }], notes: 'Original body' }, expectedTaskHash: h.child.hash });
    const question = await ask(h, h.child.id, 'old SEARCHMARK title', 'old SEARCHMARK description');
    await h.commands.update({ id: h.child.id, values: { decide: null, notes: 'Updated body' }, expectedTaskHash: (await new ControlTaskStore(h.root).get(h.child.id)).hash });
    const control = prepareControlConnection(new DatabaseSync(controlDatabasePath(h.root)));
    t.after(() => control.close());
    // Fixed question/answer texts and independent Requests are distinct canonical sources.
    // Fixture insertion is scoped to this synthetic root; immutable application records are never updated.
    const ordinal = Number(control.prepare('SELECT max(ordinal) AS n FROM task_log WHERE task_id=(SELECT id FROM tasks WHERE external_id=?)').get(h.child.id)!.n) + 1;
    const entry = { id: randomUUID(), kind: 'answered', questionId: question, at: '2099-01-01T00:00:00.000Z', title: 'new SEARCHMARK title',
        description: 'new SEARCHMARK description', actor: { kind: 'human' }, fromState: null, toState: null };
    control.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) SELECT ?,id,?,? FROM tasks WHERE external_id=?')
        .run(entry.id, ordinal, JSON.stringify(entry), h.child.id);
    control.prepare('INSERT INTO log_texts(log_id,text) VALUES(?,?)').run(entry.id, 'fixed-answer-only');
    control.prepare('INSERT INTO task_log_question(log_id,question_log_id) VALUES(?,?)').run(entry.id, question);
    const search = (text: string, places?: readonly ('history' | 'runs')[]) => readTaskListView(h.root, { text, in: places }, null);
    assert.equal((await search('SEARCHMARK')).tasks.length, 0);
    const history = await search('searchmark', ['history']);
    const matched = history.tasks.find(task => task.id === h.child.id)!.match!;
    assert.equal(matched.kind, 'history');
    assert.ok('at' in matched && matched.at === entry.at);
    assert.equal(matched.otherMatches, 3);
    const newest = { ...entry, id: randomUUID(), kind: 'reported', questionId: undefined,
        title: 'same-time newest SEARCHMARK title', description: null };
    control.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) SELECT ?,id,?,? FROM tasks WHERE external_id=?')
        .run(newest.id, ordinal + 1, JSON.stringify(newest), h.child.id);
    const tied = (await search('searchmark', ['history'])).tasks.find(task => task.id === h.child.id)!.match!;
    assert.match(tied.excerpt, /same-time newest/);
    assert.equal(tied.otherMatches, 4);

    assert.equal((await search('fixed-question-only', ['history'])).tasks.at(-1)!.id, h.child.id);
    // A question's words are every text its record fixed (a choice's description, why it is recommended, what stopping
    // means), found in History though the values no longer hold them.
    for (const word of ['fixed-detail-only', 'fixed-reason-only', 'fixed-stop-only']) {
        const found = (await search(word, ['history'])).tasks.find(task => task.id === h.child.id)?.match;
        assert.equal(found?.kind, 'history', word);
        assert.ok(found?.excerpt.includes(word), word);
        assert.equal((await search(word)).tasks.length, 0, word);
    }
    assert.equal((await search('fixed-answer-only', ['history'])).tasks.at(-1)!.id, h.child.id);
    // Requests and results created by ask use these texts; the launch prompt differs.
    assert.equal((await search('Work on it', ['history'])).tasks.at(-1)!.id, h.child.id);
    assert.equal((await search('reply', ['runs'])).tasks.at(-1)!.match!.kind, 'runs');
    const run = control.prepare('SELECT id FROM runs WHERE task_id=? LIMIT 1').get(h.child.id)!;
    assert.equal((await search('reply')).tasks.length, 0);
    assert.equal((await search('Work on it', ['runs'])).tasks.length, 0);
    assert.deepEqual((await search('reply', ['runs'])).tasks.at(-1)!.match,
        { kind: 'runs', runId: `R${run.id}`, excerpt: 'reply', otherMatches: 0 });
});

test('task list files/work respect document boundaries, visibility, ordinary hardlinks and representative priority', async t => {
    const h = await setup(t);
    const { symlinkSync, linkSync } = await import('node:fs');
    const folder = join(h.root, 'tasks', h.child.id);
    for (const path of ['', 'nested', 'node_modules', 'work', 'work/node_modules']) mkdirSync(join(folder, path), { recursive: true });
    for (const name of ['a.md', 'nested/b.txt', 'c.json', 'd.csv', 'e.html', 'work/f.md'])
        writeFileSync(join(folder, name), 'prefix FILEMARK suffix');
    for (const name of ['node_modules/excluded.md', 'work/node_modules/excluded.md', 'image.svg'])
        writeFileSync(join(folder, name), 'excluded-only');
    writeFileSync(join(folder, 'large.md'), 'oversize-only'.padEnd(1024 * 1024 + 1, 'x'));
    writeFileSync(join(folder, 'exact.md'), 'boundary-only'.padEnd(1024 * 1024, 'x'));
    symlinkSync('/does-not-exist', join(folder, 'unsafe.md'));
    linkSync(join(folder, 'a.md'), join(folder, 'hardlink.md'));
    const search = (text: string, places?: readonly ('files' | 'work')[], extra = {}) =>
        readTaskListView(h.root, { text, in: places, ...extra }, null);
    assert.deepEqual((await search('FILEMARK')).errors, []);
    const files = await search('filemark', ['files']);
    assert.deepEqual(files.tasks.at(-1)!.match, { kind: 'files', path: 'a.md', excerpt: 'prefix FILEMARK suffix', otherMatches: 5 });
    assert.deepEqual(files.errors, [], 'ordinary hardlinks are readable; descendant symbolic links are omitted by the recursive search');
    const work = await search('filemark', ['work']);
    assert.deepEqual(work.tasks.at(-1)!.match, { kind: 'work', path: 'work/f.md', excerpt: 'prefix FILEMARK suffix', otherMatches: 0 });
    assert.deepEqual(work.errors, []);
    assert.equal((await search('filemark', ['work', 'files'])).tasks.at(-1)!.match!.kind, 'files');
    assert.equal((await search('excluded-only', ['files', 'work'])).tasks.length, 0);
    assert.equal((await search('oversize-only', ['files'])).tasks.length, 0);
    assert.equal((await search('boundary-only', ['files'])).tasks.at(-1)!.id, h.child.id);
    assert.equal((await search('FILEMARK', ['files'], { under: h.sibling.id })).errors.length, 0);
    await h.commands.update({ id: h.child.id, values: { notes: 'FILEMARK' }, expectedTaskHash: (await new ControlTaskStore(h.root).get(h.child.id)).hash });
    assert.equal((await search('FILEMARK', ['work', 'files'])).tasks.at(-1)!.match!.kind, 'values');
    await h.commands.lifecycle({ id: h.grandchild.id, action: 'delete', expectedTaskHash: h.grandchild.hash });
    await h.commands.lifecycle({ id: h.child.id, action: 'archive', expectedTaskHash: (await new ControlTaskStore(h.root).get(h.child.id)).hash });
    assert.equal((await search('FILEMARK', ['files'])).errors.length, 0);
    assert.equal((await search('FILEMARK', ['files'], { all: true })).tasks.at(-1)!.id, h.child.id);
    const projectFolder = join(h.root, 'tasks', h.project);
    mkdirSync(projectFolder, { recursive: true });
    writeFileSync(join(projectFolder, 'foreign.md'), 'foreign-project-file-only');
    assert.equal((await readTaskListView(h.root, { text: 'foreign-project-file-only', in: ['files'] }, 'P1')).tasks.length, 0,
        'project headers in a Run tree do not grant access to another project folder');
    assert.equal((await readTaskListView(h.root, { text: 'FILEMARK', in: ['files'], all: true }, 'P1')).errors.length, 0,
        'a Run in another project never opens this Task folder');
});

test('task list pages ancestors and matching siblings without repeating earlier rows', async t => {
    const h = await setup(t);
    const created = (await h.commands.create({ parentId: h.child.id, userRequested: false,
        tasks: Array.from({ length: 55 }, (_, index) => ({ title: `limitneedle ${index}`, values: { notes: 'bodyneedle' } })) })).tasks;
    const query = { text: 'limitneedle', limit: 25 };
    const first = await cli(h.root, ['task', 'list', '--text', query.text, '--limit', String(query.limit)]);
    assert.equal(first.code, 0, first.stderr);
    assert.equal(first.json.tasks.length, 25);
    assert.equal(first.json.tasks.find((task: any) => task.id === h.child.id).match, undefined);
    const appended = (await h.commands.create({ parentId: h.child.id, userRequested: false,
        tasks: [{ title: 'limitneedle new sibling' }] })).tasks[0]!;
    const seen = first.json.tasks.filter((task: any) => task.match).map((task: any) => task.id);
    let cursor = first.json.cursor;
    await assert.rejects(readTaskListView(h.root, { ...query, text: 'other', cursor }, null), { code: 'invalid_input' });
    while (cursor) {
        const page = await readTaskListView(h.root, { ...query, cursor }, null);
        assert.ok(page.tasks.length <= query.limit);
        seen.push(...page.tasks.filter(row => row.match).map(row => row.id));
        cursor = page.cursor;
    }
    assert.deepEqual(seen, [...created, appended].map(task => task.id));
    const byId = await readTaskListView(h.root, { text: created.at(-1)!.id }, null);
    assert.equal(byId.tasks.at(-1)!.match!.kind, 'id');
    const byBody = await readTaskListView(h.root, { text: 'bodyneedle', in: ['history'] }, null);
    assert.equal(byBody.tasks.at(-1)!.match!.kind, 'values', '--in always adds to the base fields');
    assert.equal((await readTaskListView(h.root, { text: '0bodyneedle' }, null)).tasks.length, 0, 'one query cannot span fields');
});

test('task list default reads no history, requests, Runs, or files; scoped failures are partial CLI results', async t => {
    const h = await setup(t);
    let extraRows = 0;
    const prepare = DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare = function(query: string) {
        const statement = prepare.call(this, query), all = statement.all, iterate = statement.iterate;
        if (/\b(FROM|JOIN)\s+(task_log|log_texts|requests|runs)\b/i.test(query)) statement.all = function(...args) {
            const rows = all.apply(this, args); extraRows += rows.length; return rows;
        };
        statement.iterate = function(...args) { extraRows++; return iterate.apply(this, args); };
        return statement;
    };
    try {
        await readTaskListView(h.root, { text: 'Child' }, null);
        assert.equal(extraRows, 0, 'no additional records are returned by SQLite');
    } finally { DatabaseSync.prototype.prepare = prepare; }
    const runs = new RunStore(h.root, { busyTimeoutMs: 0 });
    try {
        runs.write(tx => {
            const run = createFixtureRun(runs, tx, fields({ task: h.child.id }), 'prompt-only-needle');
            const started = { ...run, state: 'running' as const, started_at: new Date().toISOString() };
            tx.update(started);
            tx.finish({ ...started, state: 'failed', reason: 'output', ended_at: new Date().toISOString() }, { state: 'unreadable', text: null });
        });
    } finally { runs.close(); }
    const plain = await cli(h.root, ['task', 'list', '--text', 'prompt-only-needle']);
    assert.equal(plain.code, 0);
    assert.deepEqual(plain.json.errors, []);
    const failed = await cli(h.root, ['task', 'list', '--text', 'prompt-only-needle', '--in', 'runs']);
    assert.equal(failed.code, 4);
    assert.deepEqual(failed.json.tasks, []);
    assert.equal(failed.json.errors.length, 1);
    assert.match(failed.json.errors[0].path, /^R\d+\/result$/);
    const request = await cli(h.root, ['task', 'list', '--text', 'prompt-only-needle', '--in', 'history']);
    assert.equal(request.code, 0);
    assert.equal(request.json.tasks.at(-1).id, h.child.id, 'Requests without a history reference remain searchable');
});

test('task list keeps Unicode, multiline substring and one-match-per-field semantics in file excerpts', async t => {
    const h = await setup(t);
    const folder = join(h.root, 'tasks', h.child.id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'unicode.md'), '😀'.repeat(90) + 'ÉCOLE\nnext' + '😀'.repeat(90) + '\nÉCOLE\nnext');
    const result = await readTaskListView(h.root, { text: 'école\nNEXT', in: ['files'] }, null);
    const match = result.tasks.at(-1)!.match!;
    assert.equal(match.kind, 'files');
    assert.match(match.excerpt, /ÉCOLE next/);
    assert.equal(match.otherMatches, 0, 'multiple occurrences in one file remain one matching field');
    assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(match.excerpt), false);
    assert.ok([...match.excerpt].length <= 82);
});

test('review 1: search refuses unpublished Task files through the same boundary as normal reads', async t => {
    const h = await setup(t);
    const { FileJournal } = await import('@alpacawork/backend/test-dist/control/file-journal.js');
    const { readTaskFile } = await import('@alpacawork/backend/test-dist/control/task-files.js');
    for (const name of ['pending.txt', 'work/pending.txt']) {
        assert.throws(() => new FileJournal(h.root, phase => { if (phase === 'renamed') throw Error('simulated crash'); })
            .putTaskFile({ task: h.child.id, name, opId: randomUUID(), bytes: Buffer.from('prepared-content'), result: {},
                grant: () => ({ actor: { kind: 'human' }, task: h.child.id }) }), /simulated crash/);
        writeFileSync(join(h.root, 'tasks', h.child.id, name), 'unconfirmed-marker');
    }
    assert.deepEqual(new FileJournal(h.root).recover(), { published: 0, needsReview: 2 });
    await assert.rejects(readTaskFile(h.root, h.child.id, 'pending.txt'), { code: 'busy' });
    const normal = await fetch(new URL(`/api/tasks/${h.child.id}/file?path=pending.txt`, await url(h.root)));
    assert.equal(normal.status, 409);
    for (const place of ['files', 'work']) {
        const result = await cli(h.root, ['task', 'list', '--text', 'unconfirmed-marker', '--in', place]);
        assert.equal(result.code, 4, result.stdout);
        assert.deepEqual(result.json.tasks, []);
        assert.equal(result.json.errors.length, 1);
        assert.match(result.json.errors[0].message, /publication is pending/);
    }
    const latePath = `tasks/${h.child.id}/late.txt`;
    new FileJournal(h.root).withFileReads(available => {
        assert.equal(available(latePath, () => 'not reserved yet'), 'not reserved yet');
        assert.throws(() => new FileJournal(h.root, phase => { if (phase === 'reserved') throw Error('late reservation'); })
            .putTaskFile({ task: h.child.id, name: 'late.txt', opId: randomUUID(), bytes: Buffer.from('later'), result: {},
                grant: () => ({ actor: { kind: 'human' }, task: h.child.id }) }), /late reservation/);
        assert.throws(() => available(latePath, () => assert.fail('reserved bytes must not be read')), { code: 'busy' });
    });
});

test('review 2: missing Run results are absent content while too_large and unreadable remain errors', async t => {
    const h = await setup(t);
    const add = (state: 'missing' | 'too_large' | 'unreadable') => {
        const runs = new RunStore(h.root, { busyTimeoutMs: 0 });
        try { return runs.write(tx => {
            const run = createFixtureRun(runs, tx, fields({ task: h.child.id }), 'not-a-result');
            const started = { ...run, state: 'running' as const, started_at: new Date().toISOString() };
            tx.update(started);
            tx.finish({ ...started, state: 'failed', reason: 'output', ended_at: new Date().toISOString() }, { state, text: null });
            return run.id;
        }); } finally { runs.close(); }
    };
    const missing = add('missing');
    const absent = await cli(h.root, ['task', 'list', '--text', 'no-such-needle', '--in', 'runs']);
    assert.equal(absent.code, 0, absent.stdout);
    assert.deepEqual(absent.json.errors, []);
    assert.deepEqual(absent.json.tasks, []);
    const tooLarge = add('too_large'), unreadable = add('unreadable');
    const failed = await cli(h.root, ['task', 'list', '--text', 'no-such-needle', '--in', 'runs']);
    assert.equal(failed.code, 4);
    assert.deepEqual(failed.json.errors.map((error: any) => error.path).sort(), [`${tooLarge}/result`, `${unreadable}/result`].sort());
    assert.equal(failed.json.errors.some((error: any) => error.path === `${missing}/result`), false);
});

test('review 3: invalid UTF-8 is an explicit read failure in files and work, never replacement text', async t => {
    const h = await setup(t), folder = join(h.root, 'tasks', h.child.id);
    mkdirSync(join(folder, 'work'), { recursive: true });
    for (const name of ['invalid.txt', 'work/invalid.txt']) writeFileSync(join(folder, name), Buffer.from([0xff]));
    assert.deepEqual((await readTaskListView(h.root, { text: '�' }, null)).errors, []);
    for (const place of ['files', 'work']) for (const text of ['�', 'no-such-needle']) {
        const result = await cli(h.root, ['task', 'list', '--text', text, '--in', place]);
        assert.equal(result.code, 4, result.stdout);
        assert.deepEqual(result.json.tasks, []);
        assert.equal(result.json.errors.length, 1);
        assert.match(result.json.errors[0].path, /invalid\.txt$/);
    }
});

test('review 4: unknown directory entry types use the same filesystem classification as taskFiles', async t => {
    const h = await setup(t), folder = join(h.root, 'tasks', h.child.id);
    const { taskFiles } = await import('@alpacawork/backend/test-dist/control/task-files.js');
    for (const name of ['nested', 'work/nested']) {
        mkdirSync(join(folder, name), { recursive: true });
        writeFileSync(join(folder, name, 'result.txt'), 'unknown-directory-marker');
    }
    const entries = FileWriter.prototype.entries;
    FileWriter.prototype.entries = function(fd: number) { return entries.call(this, fd).map(entry => ({ ...entry, type: 0 })); };
    try {
        const writer = new FileWriter(h.root);
        try { assert.deepEqual(taskFiles(writer, [`tasks/${h.child.id}`]).get(`tasks/${h.child.id}`)!.map(file => file.name),
            ['nested/result.txt', 'work/nested/result.txt']); } finally { writer.close(); }
        for (const place of ['files', 'work'] as const) {
            const result = await readTaskListView(h.root, { text: 'unknown-directory-marker', in: [place] }, null);
            assert.deepEqual(result.errors, []);
            const match = result.tasks.find(task => task.id === h.child.id)?.match;
            assert.ok(match, place);
            assert.equal(match.kind, place);
            assert.ok('path' in match && match.path === `${place === 'work' ? 'work/' : ''}nested/result.txt`);
        }
    } finally { FileWriter.prototype.entries = entries; }
});

test('review 5: excerpts map length-changing lowercase matches back to original text', async t => {
    const h = await setup(t), folder = join(h.root, 'tasks', h.child.id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'unicode.txt'), 'İ'.repeat(100) + 'NEEDLE');
    const result = await cli(h.root, ['task', 'list', '--text', 'needle', '--in', 'files']);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.json.tasks.at(-1).match.excerpt, /NEEDLE/);
    const { TaskTextMatches } = await import('@alpacawork/backend/test-dist/control/task-search.js');
    for (const kind of ['title', 'values', 'history', 'runs', 'files', 'work'] as const) {
        const matches = new TaskTextMatches('needle');
        const source = kind === 'history' ? { kind, at: new Date().toISOString(), type: 'reported' }
            : kind === 'runs' ? { kind, runId: 'R1' } : kind === 'files' || kind === 'work' ? { kind, path: 'a.txt' } : { kind };
        matches.add('T1', source, 'İ'.repeat(100) + '😀NEEDLE');
        assert.match(matches.matches.get('T1')!.excerpt, /😀NEEDLE/);
    }
    const reordered = new TaskTextMatches('needle');
    reordered.add('T1', { kind: 'work', path: 'work/a.txt' }, 'needle in work');
    reordered.add('T1', { kind: 'files', path: 'z.txt' }, 'needle in files');
    assert.equal(reordered.matches.get('T1')!.kind, 'files', 'shared traversal order cannot change source priority');
    assert.equal(reordered.matches.get('T1')!.otherMatches, 1);
    const expanded = new TaskTextMatches('\u0307');
    expanded.add('T1', { kind: 'values' }, 'İ');
    assert.equal(expanded.matches.get('T1')!.excerpt, 'İ', 'a match inside an expanded lowercase letter maps to that letter');
});


for (const place of ['files', 'work'] as const) for (const kind of ['symlink', 'file'] as const) {
    test(`review root: ${place} reports a ${kind} search origin without changing ordinary file access`, async t => {
        const h = await setup(t);
        const { symlinkSync } = await import('node:fs');
        const { taskFiles, readTaskFile } = await import('@alpacawork/backend/test-dist/control/task-files.js');
        const folder = `tasks/${h.child.id}`;
        const origin = place === 'work' ? `${folder}/work` : folder;
        const outside = join(h.root, 'outside');
        mkdirSync(outside);
        writeFileSync(join(outside, 'marker.txt'), 'outside-secret');
        mkdirSync(join(h.root, 'tasks'), { recursive: true });
        if (place === 'work') mkdirSync(join(h.root, folder), { recursive: true });
        if (kind === 'symlink') symlinkSync(outside, join(h.root, origin));
        else writeFileSync(join(h.root, origin), 'outside-secret');
        const writer = new FileWriter(h.root);
        try { assert.deepEqual(taskFiles(writer, [folder]).get(folder)!.map(file => file.name),
            place === 'work' && kind === 'file' ? ['work'] : []); }
        finally { writer.close(); }
        const filename = `${place === 'work' ? 'work/' : ''}marker.txt`;
        if (kind === 'symlink') assert.equal((await readTaskFile(h.root, h.child.id, filename)).toString('utf8'), 'outside-secret');
        else await assert.rejects(readTaskFile(h.root, h.child.id, filename), error => {
            assert.equal((error as { code: string }).code, 'unsafe_path');
            const ordinary = new FileWriter(h.root);
            try { assert.throws(() => ordinary.directory(origin), { code: 'ENOTDIR' }); } finally { ordinary.close(); }
            return true;
        });
        const result = await cli(h.root, ['task', 'list', '--under', h.child.id, '--text', 'outside-secret', '--in', place]);
        if (kind === 'symlink') {
            assert.equal(result.code, 0, result.stdout); assert.deepEqual(result.json.errors, []);
            assert.deepEqual(result.json.tasks, [], 'recursive search omits directory links instead of treating them as an access fault');
            rmSync(join(h.root, origin));
            const { renameSync } = await import('node:fs'); renameSync(outside, join(h.root, origin));
            const found = await cli(h.root, ['task', 'list', '--under', h.child.id, '--text', 'outside-secret', '--in', place]);
            assert.equal(found.code, 0, found.stdout); assert.deepEqual(found.json.errors, []);
            assert.equal(found.json.tasks.length, 1); assert.equal(found.json.tasks[0].id, h.child.id);
            assert.equal(found.json.tasks[0].match.kind, place);
        } else {
            assert.equal(result.code, 4, result.stdout); assert.deepEqual(result.json.tasks, []);
            assert.equal(result.json.errors.length, 1); assert.equal(result.json.errors[0].code, 'read_failed');
            assert.equal(result.json.errors[0].path, origin); assert.match(result.json.errors[0].message, /ENOTDIR/);
        }
    });
}

test('review root: missing origins and excluded descendant links remain empty without errors', async t => {
    const h = await setup(t);
    const { symlinkSync } = await import('node:fs');
    const folder = join(h.root, 'tasks', h.child.id);
    const search = (place: 'files' | 'work') => readTaskListView(h.root,
        { under: h.child.id, text: 'outside-secret', in: [place] }, null);
    for (const place of ['files', 'work'] as const) {
        const missing = await search(place);
        assert.deepEqual(missing.tasks, []);
        assert.deepEqual(missing.errors, []);
    }
    mkdirSync(folder, { recursive: true });
    assert.deepEqual((await search('work')).errors, [], 'a missing work origin is also absent content');
    mkdirSync(join(folder, 'work'));
    const outside = join(h.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'marker.txt'), 'outside-secret');
    for (const name of ['nested-link', 'work/nested-link']) symlinkSync(outside, join(folder, name));
    for (const place of ['files', 'work'] as const) {
        const excluded = await search(place);
        assert.deepEqual(excluded.tasks, []);
        assert.deepEqual(excluded.errors, [], 'links below the origin keep ordinary listing exclusion rules');
    }
});


for (const place of ['files', 'work'] as const) {
    test(`review root: ${place} origin disappearing before open is still ENOENT, not a read fault`, async t => {
        const h = await setup(t), folder = join(h.root, 'tasks', h.child.id);
        const origin = place === 'work' ? join(folder, 'work') : folder;
        mkdirSync(origin, { recursive: true });
        const entries = FileWriter.prototype.entries;
        let removed = false;
        FileWriter.prototype.entries = function(fd: number) {
            const result = entries.call(this, fd);
            if (!removed && result.some(entry => entry.name === (place === 'work' ? 'work' : h.child.id))) {
                rmSync(origin, { recursive: true }); removed = true;
            }
            return result;
        };
        try {
            const result = await readTaskListView(h.root, { under: h.child.id, text: 'absent', in: [place] }, null);
            assert.equal(removed, true);
            assert.deepEqual(result.tasks, []);
            assert.deepEqual(result.errors, []);
        } finally { FileWriter.prototype.entries = entries; }
    });
}

test('a follow-up to a returned member result needs a decision and links it to the right request', async t => {
    const h = await setup(t), service = new TaskRequestService(h.root), tasks = new ControlTaskStore(h.root);
    await asResponsible(h, h.top.id, async (actor, caller) => {
        const owner = responsibleOf(h.root, h.top.id);
        const { placement } = await new PlacementCommands(h.root).placeMember({ taskId: h.top.id,
            profileKey: 'codex', expectedTaskHash: (await tasks.get(h.top.id)).hash,
            expectedResponsibleRevision: owner.revision, placedAs: 'default' }, actor);
        const send = async (opId: string, taken?: 'fix') => service.request({
            task: h.top.id, body: taken ? 'Correct the handling of empty input' : 'Check this change',
            agent: placement.id, opId, newConversation: true, expectedTaskHash: (await tasks.get(h.top.id)).hash,
            expectedPlacementRevision: placement.revision, ...(taken && { decision: taken, cause: 'shortfall', aspects: ['behavior'] }),
        }, actor, caller);
        const first = randomUUID(), initial = await send(first);
        assert.equal(initial.outcome.kind, 'request_accepted');
        const run = initial.outcome.request.runId, store = new RunStore(h.root, { busyTimeoutMs: 1000 });
        try {
            store.write(tx => {
                const running = { ...tx.get(run)!, state: 'running' as const, started_at: new Date().toISOString() };
                tx.update(running);
                tx.finish({ ...running, state: 'succeeded', ended_at: new Date().toISOString() },
                    { state: 'present', text: 'The result' });
            });
        } finally { store.close(); }
        await assert.rejects(send(randomUUID()), { code: 'invalid_input' });
        const followUp = randomUUID();
        await send(followUp, 'fix');
        const reason = (await tasks.get(h.top.id)).meta.log.find(entry => entry.id === followUp)?.decisions?.[0];
        assert.deepEqual([reason?.taken, reason?.subjectRequest], [{ code: 'fix', cause: 'shortfall', aspects: ['behavior'] }, first]);
    });
});

test('readTaskView captures hash, placements and Runs from one read point when another connection commits mid-read', async t => {
    const h = await setup(t);
    const oldPlacement = responsibleOf(h.root, h.child.id);
    const oldHash = (await new ControlTaskStore(h.root).get(h.child.id)).hash;

    let newPlacementId = '';
    let newRunId = '';
    const commitConcurrentWrite = () => {
        const writerDb = openControlDatabase(h.root, { busyTimeoutMs: 0 });
        const store = new RunStore(h.root, { busyTimeoutMs: 0 }, false, writerDb);
        try {
            store.write(runs => {
                const replaced = new PlacementCommands(h.root).placeNewResponsibleIn({ store, runs }, {
                    taskId: h.child.id, profileKey: 'codex',
                    replacePlacementId: oldPlacement.id, expectedPlacementRevision: oldPlacement.revision,
                    expectedTaskHash: oldHash,
                }, { kind: 'human' });
                newPlacementId = replaced.placement.id;
                const created = createFixtureRun(store, runs, fields({
                    task: h.child.id, placementId: newPlacementId, requestId: randomUUID(),
                    cwd: h.root, agent: 'codex', role: 'owner',
                }), 'Concurrent');
                runs.update({ ...created, state: 'running', started_at: '2026-10-02T00:00:00.000Z' });
                runs.finish({ ...runs.get(created.id)!, state: 'succeeded', ended_at: '2026-10-02T00:01:00.000Z' },
                    { state: 'present', text: 'reply' });
                newRunId = created.id;
            });
        } finally {
            store.close();
            writerDb.close();
        }
    };

    const scope = new AsyncLocalStorage<boolean>();
    const prepare = DatabaseSync.prototype.prepare;
    let injected = false;
    DatabaseSync.prototype.prepare = function(sql: string) {
        const statement = prepare.call(this, sql);
        if (!scope.getStore() || !/^\s*(SELECT|WITH)\b/i.test(sql)) return statement;
        const db = this;
        const wrap = <F extends (...args: never[]) => unknown>(fn: F): F => (function(this: unknown, ...args: Parameters<F>) {
            const result = fn.apply(this, args);
            // Commit on a separate connection AFTER the first SELECT inside readControl's transaction returns,
            // so SQLite's read snapshot is already fixed.
            if (!injected && scope.getStore() && db.isTransaction) {
                injected = true;
                scope.run(false, commitConcurrentWrite);
            }
            return result;
        }) as F;
        statement.get = wrap(statement.get);
        statement.all = wrap(statement.all);
        return statement;
    };
    let view: Awaited<ReturnType<typeof readTaskView>>;
    try {
        view = await scope.run(true, () => readTaskView(h.root, h.child.id, { runs: 5 }, null));
    } finally {
        DatabaseSync.prototype.prepare = prepare;
    }
    assert.equal(injected, true);
    assert.equal(view.task.hash, oldHash);
    assert.deepEqual(view.agents.map(agent => [agent.id, agent.active]), [[oldPlacement.id, true]]);
    assert.deepEqual(view.runs, []);
    await assert.rejects(() => h.commands.update({ id: h.child.id, title: 'Stale write', expectedTaskHash: view.task.hash }),
        { code: 'conflict' });
    const latest = await readTaskView(h.root, h.child.id, { runs: 5 }, null);
    assert.notEqual(latest.task.hash, oldHash);
    assert.deepEqual(latest.agents.map(agent => [agent.id, agent.active]), [[newPlacementId, true]]);
    assert.deepEqual(latest.runs?.map(run => run.id), [newRunId]);
});

test('scoped task get matches full read on missing parent, cycle and 34-level project paths', async t => {
    // 1. Missing parent and cycle.
    const h = await setup(t);
    await h.commands.update({ id: h.child.id, values: { decide: [{ decide_kind: 'choose', decide_question: 'Cycle?' }] },
        expectedTaskHash: h.child.hash });
    await ask(h, h.child.id, 'Cycle question', 'Ensure questionHistories terminates on cycles');
    const db = prepareControlConnection(new DatabaseSync(controlDatabasePath(h.root)));
    t.after(() => db.close());
    const childRow = db.prepare('SELECT id, parent_id FROM tasks WHERE external_id=?').get(h.child.id)!;
    const topRow = db.prepare('SELECT id, parent_id FROM tasks WHERE external_id=?').get(h.top.id)!;
    const grandRow = db.prepare('SELECT id FROM tasks WHERE external_id=?').get(h.grandchild.id)!;

    const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name IN ('tasks_shape_update', 'tasks_parent_cycle')").all()
        .map(row => ({ name: String(row.name), sql: String(row.sql) }));
    db.exec('PRAGMA foreign_keys = OFF');
    for (const trigger of triggers) db.exec(`DROP TRIGGER ${trigger.name}`);
    try {
        // Missing parent -> parent_unavailable (same as full read).
        db.prepare('UPDATE tasks SET parent_id=? WHERE id=?').run('missing-parent-uuid', String(childRow.id));
        const fullMissing = await readControlSource(h.root);
        assert.throws(() => taskView(fullMissing, h.child.id), { code: 'parent_unavailable' });
        await assert.rejects(() => readTaskView(h.root, h.child.id, {}, null), { code: 'parent_unavailable' });
        db.prepare('UPDATE tasks SET parent_id=? WHERE id=?').run(String(childRow.parent_id), String(childRow.id));

        // Cycle (top -> grandchild -> child -> top) -> terminates and throws conflict (same as full read).
        db.prepare('UPDATE tasks SET parent_id=? WHERE id=?').run(String(grandRow.id), String(topRow.id));
        const fullCycle = await readControlSource(h.root);
        assert.throws(() => taskView(fullCycle, h.child.id), { code: 'conflict' });
        await assert.rejects(() => readTaskView(h.root, h.child.id, {}, null), { code: 'conflict' });
    } finally {
        db.prepare('UPDATE tasks SET parent_id=? WHERE id=?').run(String(childRow.parent_id), String(childRow.id));
        db.prepare('UPDATE tasks SET parent_id=? WHERE id=?').run(String(topRow.parent_id), String(topRow.id));
        for (const trigger of triggers) db.exec(trigger.sql);
        db.exec('PRAGMA foreign_keys = ON');
    }

    // 2. 34-level paths: 32nd-level project + 2 tasks succeeds (shelf built, proving no depth cutoff in ancestorIds);
    //    33rd-level project + task exceeds MAX_TASK_DEPTH (32) in ProjectShelf, matching full read.
    const deep = await setup(t);
    const deepDb = prepareControlConnection(new DatabaseSync(controlDatabasePath(deep.root)));
    t.after(() => deepDb.close());
    let nextNum = Number(deepDb.prepare('SELECT max(number) AS n FROM tasks').get()!.n) + 1;
    const p2Row = deepDb.prepare('SELECT id FROM tasks WHERE external_id=?').get(deep.project)!;
    let parentUuid = String(p2Row.id); // P1 (1) -> deep.project (2)
    const now = '2026-10-01T00:00:00.000Z';
    const insertRow = deepDb.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,revision,created_at,updated_at)
        VALUES (?,?,?,?,?,?,'active','todo',0,0,?,1,?,?)`);
    let proj32Uuid = '';
    for (let depth = 3; depth <= 32; depth++) {
        const uuid = randomUUID();
        insertRow.run(uuid, 'project', nextNum++, parentUuid, null, `Project depth ${depth}`, JSON.stringify({ color: '#39659b' }), now, now);
        if (depth === 32) proj32Uuid = uuid;
        parentUuid = uuid;
    }
    // 34-level path whose owning project is at depth 32 (P1..P32 -> T33 -> T34): full read & scoped read both build shelf.
    const t33Uuid = randomUUID(), t33Num = nextNum++;
    insertRow.run(t33Uuid, 'task', t33Num, proj32Uuid, proj32Uuid, 'Task depth 33 under P32', null, now, now);
    const t34OkUuid = randomUUID(), t34OkNum = nextNum++, t34OkId = `T${t34OkNum}`;
    insertRow.run(t34OkUuid, 'task', t34OkNum, t33Uuid, proj32Uuid, 'Task depth 34 under P32', null, now, now);
    deepDb.prepare('UPDATE task_sequence SET next_number=?').run(nextNum);

    const fullDeepOk = await readControlSource(deep.root);
    const okFull = taskView(fullDeepOk, t34OkId);
    const okScoped = await readTaskView(deep.root, t34OkId, {}, null);
    assert.deepEqual(okScoped.shelf, okFull.shelf);
    assert.equal(okScoped.shelf.listed, true);

    // 34-level path whose owning project is at depth 33 (P1..P33 -> T34): ProjectShelf.of(P33) hits depth > 32 -> too_deep.
    const proj33Uuid = randomUUID();
    insertRow.run(proj33Uuid, 'project', nextNum++, proj32Uuid, null, 'Project depth 33', JSON.stringify({ color: '#39659b' }), now, now);
    const t34DeepUuid = randomUUID(), t34DeepNum = nextNum++, t34DeepId = `T${t34DeepNum}`;
    insertRow.run(t34DeepUuid, 'task', t34DeepNum, proj33Uuid, proj33Uuid, 'Task depth 34 under P33', null, now, now);
    deepDb.prepare('UPDATE task_sequence SET next_number=?').run(nextNum);

    const fullDeepTooDeep = await readControlSource(deep.root);
    assert.throws(() => taskView(fullDeepTooDeep, t34DeepId), { code: 'too_deep' });
    await assert.rejects(() => readTaskView(deep.root, t34DeepId, {}, null), { code: 'too_deep' });
});
