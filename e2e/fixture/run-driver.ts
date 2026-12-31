/**
 * Drives real Runs on a fixture workspace through the real services: Requests by the user or an owner, reports, and the
 * starts and ends a Run's manager writes, without launching a process. A Run goes while its manager lock is held.
 */
import { closeSync, constants, openSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assignResponsible } from '../../tests/helpers/control-fixture.ts';
import { reconcileLinks } from '../../tests/return-handling.fixture.ts';
import { RunStore } from '@alpacawork/runs';
import { RUN_FILES } from '@alpacawork/contract/run';
import { tryLock, unlock } from '@alpacawork/core';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { decideTask } from '@alpacawork/backend/test-dist/control/task-decide.js';

export function runDriver(root: string, project: string) {
  const commands = new ControlTaskCommands(root, { kind: 'human' });
  const store = new RunStore(root, { busyTimeoutMs: 1000 });
  const requests = new TaskRequestService(root), reports = new TaskReportService(root);
  const person = { kind: 'human' } as const;
  const current = (id: string) => new ControlTaskStore(root).get(id);
  const locks = new Map<string, number>();
  /** A Run goes while its manager lock is held. */
  const start = async (id: string) => {
    store.write(tx => tx.update({ ...tx.get(id)!, state: 'running', started_at: new Date().toISOString(), pids: { manager: 1, agent: 2 } }));
    store.prepareFolder(id);
    const fd = openSync(join(store.folder(id), RUN_FILES.managerLock), constants.O_RDWR | constants.O_CREAT, 0o600);
    if (!tryLock(fd)) throw new Error(`Manager lock of ${id} is taken`);
    locks.set(id, fd);
    await reconcileLinks(root, project);
  };
  const release = (id: string) => { const fd = locks.get(id)!; unlock(fd); closeSync(fd); locks.delete(id); };
  /** The Run ends with its result, or fails with none. */
  const end = async (id: string, text = 'result', failed = false) => {
    release(id);
    store.write(tx => tx.finish({ ...tx.get(id)!, ...(failed ? { state: 'failed', reason: 'exit' } as const : { state: 'succeeded', reason: null } as const),
      ended_at: new Date().toISOString() }, failed ? { state: 'missing', text: null } : { state: 'present', text }));
    await reconcileLinks(root, project);
  };
  const accepted = (result: { outcome: unknown }) => {
    const outcome = result.outcome as { kind: string; request: { runId: string } };
    if (outcome.kind !== 'request_accepted') throw new Error(JSON.stringify(outcome));
    return outcome.request.runId;
  };
  type Owned = { id: string; placementId: string; runId: string; run: Extract<Parameters<TaskRequestService['request']>[2], { kind: 'run' }> };
  /** A Task whose owner's Run exists: a top one on the user's request, or a child of `from` on its owner's. */
  const task = async (title: string, from?: Owned, go = true): Promise<Owned> => {
    const made = (await commands.create({ parentId: from?.id ?? project, userRequested: !from, tasks: [{ title, values: { decide: [{ decide_kind: 'choose', decide_question: 'Which one?', decide_note: 'A or B.' }] } }] })).tasks[0]!;
    const owner = await assignResponsible(root, await current(made.id), 'fake');
    const input = { task: made.id, body: 'Work', opId: randomUUID(), expectedTaskHash: (await current(made.id)).hash, expectedPlacementRevision: owner.revision };
    const runId = accepted(await (from ? requests.request(input, { kind: 'placement', placementId: from.placementId }, from.run) : requests.request(input, person, person)));
    if (go) await start(runId);
    return { id: made.id, placementId: owner.id, runId, run: { kind: 'run', runId, placementId: owner.id, taskId: made.id, role: 'owner', responsible: true } };
  };
  const report = async (on: Owned, fields: { state: 'doing' | 'waiting' | 'done'; title: string; description: string; estimateMinutes?: number; askTo?: 'user' }) =>
    reports.report({ task: on.id, ...fields, opId: randomUUID(), expectedTaskHash: (await current(on.id)).hash }, { kind: 'placement', placementId: on.placementId }, on.run);
  const askMember = async (on: Owned, placement: { id: string; revision: number }, body: string) =>
    accepted(await requests.request({ task: on.id, agent: placement.id, body, opId: randomUUID(),
      expectedTaskHash: (await current(on.id)).hash, expectedPlacementRevision: placement.revision }, { kind: 'placement', placementId: on.placementId }, on.run));
  /** A member on `on`, asked by its owner, with a Run of its own. */
  const member = async (on: Owned, go = true) => {
    const expectedResponsibleRevision = store.write(tx => tx.getPlacement(on.placementId)!.revision);
    const placement = (await new PlacementCommands(root).placeMember({ taskId: on.id, placedAs: 'default', expectedTaskHash: (await current(on.id)).hash, expectedResponsibleRevision },
      { kind: 'placement', placementId: on.placementId })).placement;
    const runId = await askMember(on, placement, 'Help');
    if (go) await start(runId);
    return runId;
  };

  /** A further Request by the user to a Task's owner, as the screen sends one. */
  const instruct = async (on: Owned, text: string) => {
    const revision = store.write(tx => tx.getPlacement(on.placementId)!.revision);
    return accepted(await requests.request({ task: on.id, body: text, opId: randomUUID(), expectedTaskHash: (await current(on.id)).hash,
      expectedPlacementRevision: revision }, person, person));
  };
  /** The user accepts the Task's result, so words sent next are a new request. */
  const accept = async (on: Owned, result: string) => decideTask(root, { task: on.id, decision: 'adopted', result, expectedTaskHash: (await current(on.id)).hash,
    expectedPlacementRevision: store.write(tx => tx.getPlacement(on.placementId)!.revision) } as Parameters<typeof decideTask>[1], randomUUID(), person, person);
  const close = () => { for (const id of [...locks.keys()]) release(id); store.close(); };
  return { store, current, start, release, end, task, report, askMember, member, instruct, accept, close };
}
