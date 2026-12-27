import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { stringify } from 'yaml';
import { test } from 'node:test';
import { readControlDatabase } from '@alpacawork/db';
import { configSetInput } from '@alpacawork/contract/config-yaml';
import { FileJournal } from '@alpacawork/backend/test-dist/control/file-journal.js';
import { applyChangeRestore, planChangeRestore } from '@alpacawork/backend/test-dist/control/change-history.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { writeCatalog } from '@alpacawork/backend/test-dist/control/check-catalog.js';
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
    path: 'Quality', text, when: 'Before release', pass: 'Private instructions', how: 'self', from: [],
  }, reason: 'Private reason' }, actor, human, randomUUID());
  const receipt = () => changes(w.root, head.requestId);
  const [entry] = receipt();
  assert.ok(entry?.kind === 'history');
  assert.deepEqual(entry, { kind: 'history', seq: entry.seq, target: { kind: 'check', id: added.entry },
    project: w.project, action: 'created', title: text });
  await writeCatalog(w.root, w.project, added.revision, { kind: 'deleted', check: added.entry }, human, human, randomUUID());
  assert.deepEqual(receipt(), [{ ...entry, gone: true }]);
  const plan = readControlDatabase(w.root, db => planChangeRestore(db, w.root, { seq: entry.seq, mode: 'point' }));
  withControlWrite(w.root, tx => applyChangeRestore(tx, w.root, {
    ...plan.request, token: plan.token, reason: 'Restore registration',
    items: plan.items.map(item => ({ seq: item.entry.seq, expected: item.expected })),
  }, human));
  assert.deepEqual(receipt(), [entry]);
});
