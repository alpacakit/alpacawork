/** Counterexamples driven through the public `workspace returns` entry. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignResponsible } from './helpers/control-fixture.ts';
import { pass, requestAttempt, fixture } from './return-repro.fixture.ts';
test('a responsible Run cannot instruct itself, an unrelated Task, or a grandchild; a worker cannot instruct anyone', async (t) => {
    const h = await fixture(t);
    const grandchild = (await h.commands.create({ parentId: h.C.id, userRequested: false, tasks: [{ title: 'D' }] })).tasks[0];
    const OD = await assignResponsible(h.root, await h.current(grandchild.id), 'fake');
    const owner = await h.human(h.T.id, h.OT.revision);
    h.start(owner.runId);
    const worker = await h.agent(h.T.id, h.WT.id, h.WT.revision, owner.runId);
    h.start(worker.runId);
    for (const [target, revision] of [[h.T.id, h.OT.revision], [h.U.id, h.OU.revision],
        [grandchild.id, OD.revision]] as const) {
        const result = (await requestAttempt(h.root, target, (await h.current(target)).hash, revision, { run: owner.runId }));
        assert.equal(result.status, 2, result.stderr);
        assert.match(result.stderr, /forbidden/);
    }
    const result = (await requestAttempt(h.root, h.C.id, (await h.current(h.C.id)).hash, h.OC.revision, { run: worker.runId }));
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /forbidden/);
    assert.equal(h.store.readRequests().filter(item => item.taskId === h.C.id || item.taskId === grandchild.id).length, 0);
});
test('F12: a child a person stopped before its answer is routed closes the parent request as stopped', async (t) => {
    const h = await fixture(t);
    const parent = await h.human(h.T.id, h.OT.revision);
    h.start(parent.runId);
    const child = await h.agent(h.C.id, h.OC.id, h.OC.revision, parent.runId);
    h.start(child.runId);
    h.end(parent.runId);
    await h.personReport(h.C.id, 'stopped', 'human marked stopped');
    h.end(child.runId);
    (await pass(h.root));
    assert.deepEqual(h.store.readReturns().filter(row => row.requestId === child.requestId).map(row => [row.outcome, row.toTaskId]),
        [['stopped', h.T.id]]);
});
