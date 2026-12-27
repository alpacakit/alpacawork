import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { stringify } from 'yaml';
import { test } from 'node:test';
import { readControlDatabase } from '@alpacawork/db';
import { configSetInput } from '@alpacawork/contract/config-yaml';
import { FileJournal } from '@alpacawork/backend/test-dist/control/file-journal.js';
import { applyChangeRestore, planChangeRestore } from '@alpacawork/backend/test-dist/control/change-history.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { parseAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { ModelRules } from '@alpacawork/backend/test-dist/control/model-rules.js';
import { getCheck, writeCatalog } from '@alpacawork/backend/test-dist/control/check-catalog.js';
import { resultsOf } from '@alpacawork/backend/test-dist/coordinator/messages.js';
import { readServerSettings, saveServerSettings } from '@alpacawork/backend/test-dist/server-settings.js';
import { callerWorkspace, post } from './coordinator-caller.fixture.ts';

const changes = (root: string, id: string) => readControlDatabase(root, db => resultsOf(db, [id]).get(id)!.changes ?? []);
const setting = (area: string, project: string | null = null) => ({ kind: 'setting', area, project });

test('a screen reply links only the settings tabs and scopes actually changed by its writes', async t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: 'Set preferences', session: 'screen' });
  const url = await w.start();
  w.journal(head);
  const save = async (path: string, body: unknown, id = randomUUID()) => {
    const response = await post(url, '/api/commands/' + path, body, { ...head.headers, 'X-Alpacawork-Op-Id': id });
    assert.equal(response.status, 200, JSON.stringify(response.body.error));
    return response.body;
  };
  const theme = { key: 'theme', value: 'dark', expectedRevision: 'unsaved' };
  const initial = await save('settings/set', { ...theme, value: 'system' });
  assert.deepEqual(changes(w.root, head.requestId), []);
  const personal = await save('settings/set', { ...theme, expectedRevision: initial.revision });
  await save('settings/set', { ...theme, expectedRevision: personal.revision });
  const light = await save('settings/set', { ...theme, value: 'light', expectedRevision: personal.revision });
  const language = await save('settings/set', { key: 'language', value: 'ja', expectedRevision: light.revision });
  const zone = language.values.timezone === 'Asia/Tokyo' ? 'Europe/Paris' : 'Asia/Tokyo';
  const local = await save('settings/set', { key: 'timezone', value: zone.toLowerCase(), expectedRevision: language.revision });
  assert.deepEqual(changes(w.root, head.requestId)[0]?.summary, { kind: 'general', fields: [
    { key: 'theme', before: 'system', after: 'light' },
    { key: 'language', before: 'en', after: 'ja' },
    { key: 'timezone', before: language.values.timezone, after: zone },
  ] });
  await save('settings/set', { key: 'timezone', value: language.values.timezone, expectedRevision: local.revision });
  const stale = await post(url, '/api/commands/settings/set', { ...theme, expectedRevision: light.revision },
    { ...head.headers, 'X-Alpacawork-Op-Id': randomUUID() });
  assert.equal(stale.status, 409);
  const scoped = { project: w.project, expectedRevision: 0, values: { 'push.done': true, 'push.review': false, 'limits.run_minutes': 10 } };
  const op = randomUUID();
  await save('scoped-settings/set', scoped, op);
  await save('scoped-settings/set', scoped, op);
  await save('scoped-settings/set', { ...scoped, expectedRevision: 1 });
  const snippet = await save('snippet/set', { text: 'Private example', expectedRevision: 'unsaved' });
  await save('snippet/set', { snippet: snippet.snippets[0].id, text: 'Private example', expectedRevision: snippet.revision });
  const add = 'change-history/exclusions/add', rule = '*.example', addId = randomUUID();
  const added = await save(add, { rule }, addId);
  await save(add, { rule });
  const replaced = await save('change-history/exclusions/set', {
    rules: added.rules + '\n# comment\n\n!keep.example', expectedRevision: added.revision,
  });
  const repeated = await save(add, { rule });
  await save(add, { rule }, addId);
  await save('change-history/exclusions/set', { rules: replaced.rules, expectedRevision: repeated.revision });
  const before = await readServerSettings(w.root);
  const config = JSON.stringify({ limits: before.limits });
  const formatted = await save('config/set', { config, agents: '# profiles\n' + before.agentsText, expectedConfigHash: before.hash });
  const agents = { ...before.agents, codex: { ...before.agents.codex, enabled: false } };
  const limits = { ...before.limits, parallel: before.limits.parallel + 1 };
  await save('config/set', { config: JSON.stringify({ limits }), agents: stringify({ agents }), expectedConfigHash: formatted.hash });
  assert.deepEqual(changes(w.root, head.requestId), [
    { ...setting('general'), summary: { kind: 'general', fields: [
      { key: 'theme', before: 'system', after: 'light' },
      { key: 'language', before: 'en', after: 'ja' },
    ] } },
    setting('notifications', w.project), setting('behavior', w.project), setting('snippets'),
    { ...setting('exclusions'), summary: { kind: 'exclusions', added: 3, removed: 1 } }, setting('ai'),
  ]);
});

test('recovery records the original message’s config changes only when publication commits', async t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: 'Set limits', session: 'screen' });
  const before = await readServerSettings(w.root), op = randomUUID();
  const input = configSetInput.parse({ expectedConfigHash: before.hash, agents: before.agentsText,
    config: JSON.stringify({ limits: { ...before.limits, parallel: before.limits.parallel + 1 } }) });
  const actor = { kind: 'main', provider: 'screen', conversationId: head.conversation, message: head.requestId } as const;
  const put = FileJournal.prototype.putConfig;
  const interrupt = t.mock.method(FileJournal.prototype, 'putConfig', function (...args: Parameters<typeof put>) {
    return put.apply(new FileJournal(w.root, phase => { if (phase === 'renamed') throw new Error('interrupted'); }), args);
  });
  await assert.rejects(saveServerSettings(w.root, input, op, actor));
  interrupt.mock.restore();
  assert.deepEqual(changes(w.root, head.requestId), []);
  assert.equal(new FileJournal(w.root).recover().published, 1);
  await saveServerSettings(w.root, input, op, actor);
  assert.deepEqual(changes(w.root, head.requestId), [setting('general')]);
});

test('an earlier check receipt keeps its name but points to history after a separate deletion', async t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: 'Add a check', session: 'screen' });
  const actor = { kind: 'main', provider: 'screen', conversationId: head.conversation, message: head.requestId } as const;
  const human = { kind: 'human' } as const;
  const folder = await writeCatalog(w.root, w.project, 0, { kind: 'folder', path: 'Quality', when: 'Before release' },
    human, human, randomUUID());
  const text = 'Mobile layout stays usable';
  const added = await writeCatalog(w.root, w.project, folder.revision, { kind: 'added', definition: {
    path: 'Quality', text, when: 'Before release', pass: 'Controls fit on screen', how: 'test', command: 'private command', from: [],
  }, reason: 'Private reason' }, actor, human, randomUUID());
  const receipt = () => changes(w.root, head.requestId);
  const [entry] = receipt();
  assert.ok(entry?.kind === 'history');
  assert.deepEqual(entry, { kind: 'history', seq: entry.seq, target: { kind: 'check', id: added.entry },
    project: w.project, action: 'created', title: text,
    summary: { kind: 'check', path: 'Quality', pass: 'Controls fit on screen' } });
  const edited = await writeCatalog(w.root, w.project, added.revision, { kind: 'changed', check: added.entry,
    definition: { pass: 'No horizontal scrolling' } }, human, human, randomUUID());
  await writeCatalog(w.root, w.project, edited.revision, { kind: 'deleted', check: added.entry }, actor, human, randomUUID());
  const [original, removal] = receipt();
  assert.ok(removal?.kind === 'history');
  assert.deepEqual(removal.summary, { kind: 'check', path: 'Quality', pass: 'No horizontal scrolling' });
  assert.deepEqual(original, { ...entry, gone: true });
  const plan = readControlDatabase(w.root, db => planChangeRestore(db, w.root, { seq: entry.seq, mode: 'point' }));
  withControlWrite(w.root, tx => applyChangeRestore(tx, w.root, {
    ...plan.request, token: plan.token, reason: 'Restore registration',
    items: plan.items.map(item => ({ seq: item.entry.seq, expected: item.expected })),
  }, human));
  assert.deepEqual(receipt()[0], entry);
  const restored = readControlDatabase(w.root, db => getCheck(db, w.project, added.entry).check);
  await writeCatalog(w.root, w.project, restored.catalogRevision, { kind: 'deleted', check: added.entry }, actor, human, randomUUID());
  assert.deepEqual(receipt().at(-1)?.summary, entry.summary);
});

test('model receipts keep the named order and only its explicit choices across clearing and restoring', t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: 'Set models', session: 'screen' });
  const actor = { kind: 'main', provider: 'screen', conversationId: head.conversation, message: head.requestId } as const;
  withControlWrite(w.root, (_, db) => {
    const rules = new ModelRules(db, parseAgentsSettings('agents: {claude: {}, codex: {}}'));
    const write = { actor, caller: { kind: 'human' }, reason: 'Private reason' } as const;
    const row = { kind: 'row', project: null, work: 'W5' } as const;
    const key = { ...row, kind: 'order', coordinator: false, target: null } as const;
    const first = { expectedVersion: 0, expectedActiveVersion: null };
    const stamp = () => {
      const view = rules.view(key);
      return { key, expectedVersion: view.latestVersion, expectedActiveVersion: view.activeVersion };
    };
    const order = { exclude: [], preferTo: [] };
    rules.set([
      { key: row, ...first, content: { name: 'Build', description: 'Private description', parent: null, deleted: false } },
      { key, ...first, content: { ...order, prefix: [
        { agent: 'claude', values: { model: 'sonnet', effort: 'high' } }, { agent: 'codex' }, 'stop',
      ] } },
    ], write);
    rules.set([{ ...stamp(), content: { ...order, prefix: [{ agent: 'codex' }] } }], write);
    rules.set([{ ...stamp(), content: { ...order, cleared: true, prefix: [] } }], write);
    rules.set([{ ...stamp(), to: 1 }], write);
  });
  const choices = [{ agent: 'claude', model: 'sonnet', effort: 'high' }, { agent: 'codex', model: null, effort: null }];
  const receipts = changes(w.root, head.requestId);
  assert.deepEqual(receipts.map(change => change.kind === 'history' && [change.title, change.action, change.summary]), [
    ['Build', 'created', undefined],
    ['Build', 'created', { kind: 'model', before: [], after: choices }],
    ['Build', 'updated', { kind: 'model', before: choices, after: choices.slice(1) }],
    ['Build', 'removed', { kind: 'model', before: choices.slice(1), after: [] }],
    ['Build', 'restored', { kind: 'model', before: [], after: choices }],
  ]);
  assert.doesNotMatch(JSON.stringify(receipts), /Private/);
});

test('a linked check receipt keeps the local folder and the global pass condition at the time of the change', async t => {
  const w = callerWorkspace(t), head = w.screenRun({ words: 'Share checks', session: 'screen' });
  const actor = { kind: 'main', provider: 'screen', conversationId: head.conversation, message: head.requestId } as const;
  const human = { kind: 'human' } as const;
  const other = (await new ControlTaskCommands(w.root, human).create({
    kind: 'project', parentId: 'P1', userRequested: false, tasks: [{ title: 'Another project' }],
  })).tasks[0]!.id;
  const add = async (project: string, path: string) => {
    const when = 'Before release';
    const folder = await writeCatalog(w.root, project, 0, { kind: 'folder', path, when }, human, human, randomUUID());
    return writeCatalog(w.root, project, folder.revision, { kind: 'added', definition: {
      path, text: 'Inspect ' + path, when, pass: 'Local condition', how: 'self', from: [],
    } }, human, human, randomUUID());
  };
  const sources = [await add(w.project, 'Signup'), await add(other, 'Accounts')];
  const global = await writeCatalog(w.root, w.project, 0, { kind: 'promoted', input: {
    checks: sources.map(source => source.entry), fit: sources.map(source => source.entry + '@' + source.revision + '=Inspect form'),
    path: 'Accounts', text: 'Inspect the form', when: 'Before release', pass: 'Form submits',
  } }, actor, human, randomUUID());
  await writeCatalog(w.root, w.project, global.revision, { kind: 'changed', check: global.entry,
    definition: { pass: 'A new condition' } }, human, human, randomUUID());
  const receipts = changes(w.root, head.requestId);
  const local = receipts.find(change => change.project === w.project);
  assert.deepEqual(local?.summary, { kind: 'check', path: 'Signup', pass: 'Form submits' });
  const folder = receipts.find(change => change.kind === 'history' && change.target.id === '/Accounts');
  assert.ok(folder && !folder.summary);

  const check = sources[0]!.entry;
  const revision = readControlDatabase(w.root, db => getCheck(db, w.project, check).check.catalogRevision);
  await writeCatalog(w.root, w.project, revision, { kind: 'deleted', check }, actor, human, randomUUID());
  const removed = changes(w.root, head.requestId).slice(receipts.length);
  assert.deepEqual(removed.map(change => change.summary), [{ kind: 'check', path: 'Signup', pass: 'A new condition' }]);
});
