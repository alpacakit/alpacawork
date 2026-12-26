import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { checkListResultSchema, checkWriteResultSchema, historyRestorePlanSchema, historyRestoreResultSchema } from '@alpacawork/contract';
import { ControlStore } from '@alpacawork/db';
import { readChangeHistory } from '@alpacawork/backend/test-dist/control/change-history.js';
import { validateChangeReason } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { callerWorkspace } from './coordinator-caller.fixture.ts';
import { seedFixtureTask } from './helpers/control-fixture.ts';

test('only a human caller can omit a configuration change reason', () => {
  assert.equal(validateChangeReason({ kind: 'human' }, undefined), null);
  assert.equal(validateChangeReason({ kind: 'human' }, ' \t '), null);
  for (const kind of ['run', 'coordinator', 'automation_agent_run', 'automation_coordinator_run', 'program'] as const) {
    assert.throws(() => validateChangeReason({ kind }, ' \n '), { code: 'invalid_input', issues: [{ path: 'reason', code: 'required', message: 'Provide a change reason' }] });
    assert.equal(validateChangeReason({ kind }, '  Revise the release procedure  '), 'Revise the release procedure');
  }
});

test('bulk restore commits one reason with both settings and rolls everything back if the second write fails', async t => {
  const { root, project, start } = callerWorkspace(t);
  const { id: sourceTask } = seedFixtureTask(root, project, 'Synthetic release procedure');
  const url = await start();
  const store = new ControlStore(root);
  t.after(() => store.close());
  const post = (path: string, body: unknown, opId = randomUUID()) =>
    fetch(new URL(`/api/${path}`, url), { method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Alpacawork-Op-Id': opId } });
  const ok = async (request: Promise<Response>) => {
    const response = await request;
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const savePolicy = (text: string, expectedRevision: number) => post('commands/policy/set', {
    project, text, expectedRevision, reason: 'Revise the release calendar',
  });
  const catalog = checkListResultSchema.parse(await ok(fetch(new URL(`/api/commands/checklist/list?project=${project}`, url))));
  const folder = checkWriteResultSchema.parse(await ok(post('commands/checklist/folder/set', {
    project, path: 'Release', when: 'Before release', expectedRevision: catalog.projects.find(entry => entry.project === project)!.revision,
    reason: 'Group release checks',
  })));
  const check = checkWriteResultSchema.parse(await ok(post('commands/checklist/set', {
    project, path: 'Release', when: 'Before release', text: 'Review the release', pass: 'Review is recorded', how: 'self',
    expectedRevision: folder.revision, sourceTasks: [sourceTask], reason: 'Record the release review',
  })));
  await ok(savePolicy('Review before release.', 0));
  const baseline = store.read(db => Number(db.prepare('SELECT max(seq) AS seq FROM change_history').get()!.seq));
  await ok(post('commands/checklist/set', {
    project, check: check.entry, pass: 'Review and approval are recorded', expectedRevision: check.revision,
    reason: 'Require approval too',
  }));
  await ok(savePolicy('Review and approve before release.', 1));
  const plan = historyRestorePlanSchema.parse(await ok(post('change-history/restore-plan', { mode: 'point', seq: baseline })));
  const selections = plan.items.filter(item => item.status === 'ready');
  assert.equal(selections.length, 2);
  const reason = 'Release postponed. Restore the review-only procedure.';
  const input = { ...plan.request, token: plan.token, reason,
    items: selections.map(({ entry, expected }) => ({ seq: entry.seq, expected })) };
  const snapshot = () => store.read(db => db.prepare(`SELECT
    (SELECT count(*) FROM change_operations) AS operations,
    (SELECT count(*) FROM change_reasons) AS reasons,
    (SELECT count(*) FROM change_history) AS entries,
    (SELECT count(*) FROM check_catalog_events) AS checkVersions,
    (SELECT count(*) FROM policy_versions) AS policyVersions
  `).get());

  const before = snapshot();
  store.write(db => db.exec(`CREATE TRIGGER fail_policy_restore BEFORE INSERT ON change_history
    WHEN NEW.kind='policy' AND NEW.action='restored'
    BEGIN SELECT RAISE(ABORT,'simulated policy write failure'); END`));
  assert.equal((await post('change-history/restore', input)).status, 503);
  assert.deepEqual(snapshot(), before);
  store.write(db => db.exec('DROP TRIGGER fail_policy_restore'));

  const opId = randomUUID();
  const result = historyRestoreResultSchema.parse(await ok(post('change-history/restore', input, opId)));
  assert.equal(result.restored.length, 2);
  assert.deepEqual(await ok(post('change-history/restore', input, opId)), result);
  assert.equal((await post('change-history/restore', { ...input, reason: 'Another reason' }, opId)).status, 409);
  assert.equal(snapshot()!.reasons, Number(before!.reasons) + 1);
  for (const seq of result.restored) {
    const detail = store.read(db => readChangeHistory(db, root, seq, () => true));
    assert.deepEqual(detail.reason, { status: 'recorded', source: 'user', text: reason });
    assert.equal(detail.relatedEntries?.length, 1);
    assert.ok(detail.changes.length);
    const onlyThisTarget = store.read(db => readChangeHistory(db, root, seq, scope => scope.kind === detail.entry.target.kind));
    assert.deepEqual(onlyThisTarget.reason, { status: 'restricted' });
    assert.equal(onlyThisTarget.relatedEntries, undefined);
  }

  // A check put back alone moves no task, so nothing else tells the open screens.
  const checkSeq = result.restored.find(seq => store.read(db => readChangeHistory(db, root, seq, () => true)).entry.target.kind === 'check')!;
  const undo = historyRestorePlanSchema.parse(await ok(post('change-history/restore-plan', { mode: 'undo', seq: checkSeq })));
  const events = (await fetch(new URL('/api/events', url), { signal: AbortSignal.timeout(10_000) })).body!.getReader();
  await ok(post('change-history/restore', { ...undo.request, token: undo.token,
    items: undo.items.map(({ entry, expected }) => ({ seq: entry.seq, expected })) }));
  for (let heard = ''; !heard.includes('event: changes\ndata: entries\n');) {
    const { done, value } = await events.read();
    assert.equal(done, false);
    heard += Buffer.from(value!).toString('utf8');
  }
  await events.cancel();
});
