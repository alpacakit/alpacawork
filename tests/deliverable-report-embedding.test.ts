import { prepareVersion, type VersionInput } from '@alpacawork/backend/test-dist/control/deliverable-versions.js';
import { writeDeliverable, type DeliverableMutation } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { ControlStore } from '@alpacawork/db';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { taskFlow } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;

test('reports pin the latest sibling deliverable, refuse an unversioned image or a foreign one, and replay after a newer version', async t => {
  const f = await taskFlow(t);
  const store = new ControlStore(f.root);
  t.after(() => store.close());
  type Mutation = DeliverableMutation<VersionInput>;
  const write = async (input: Mutation) => writeDeliverable(store, human, randomUUID(),
    input.kind === 'add' ? { ...input, ...prepareVersion(f.root, input) } : input);
  const part = (text: string) => ({ label: 'body', role: 'whole' as const, kind: 'file' as const, path: 'body.txt', bytes: Buffer.from(text) });

  const owner = await f.task('Owner');
  const sibling = await f.task('Sibling');
  const unversionedReader = await f.task('Unversioned reader');
  const foreignReader = await f.task('Foreign reader');
  const first = (await write({ kind: 'add', target: { task: owner.id, name: 'Preview' }, parts: [part('first')] })).body;
  const empty = (await write({ kind: 'declare', task: owner.id, name: 'Empty' })).body;
  const foreignProject = (await f.commands.create({ kind: 'project', color: '#39659b', parentId: 'P1', userRequested: null,
    tasks: [{ title: 'Foreign project' }] })).tasks[0]!;
  const foreignOwner = await f.plan('Foreign owner', { parentId: foreignProject.id });
  const foreign = (await write({ kind: 'add', target: { task: foreignOwner, name: 'Foreign preview' }, parts: [part('foreign')] })).body;

  const seat = await f.work(sibling);
  const report = (seat: Awaited<ReturnType<typeof f.work>>, description: string, expectedTaskHash: string, opId = randomUUID()) =>
    new TaskReportService(f.root).report({ task: seat.id, state: 'doing', title: 'Embed the preview', description, opId,
      expectedTaskHash }, { kind: 'placement', placementId: seat.placementId },
    { kind: 'run', runId: seat.runId, placementId: seat.placementId, taskId: seat.id, role: 'owner', responsible: true });

  const before = await f.get(sibling.id);
  const description = `![preview](<deliverable:D${first.id}> "latest preview")`;
  const opId = randomUUID();
  await report(seat, description, before.hash, opId);
  const pinned = (await f.get(sibling.id)).meta.log.find(entry => entry.id === opId)?.description;
  assert.equal(pinned, `![preview](<deliverable:D${first.id}@1> "latest preview")`);

  await write({ kind: 'add', target: { id: first.id }, parts: [part('second')] });
  const replayed = await f.get(sibling.id);
  await report(seat, description, before.hash, opId);
  const afterReplay = await f.get(sibling.id);
  assert.equal(afterReplay.hash, replayed.hash);
  assert.equal(afterReplay.meta.log.length, replayed.meta.log.length);

  const unversioned = await f.work(unversionedReader);
  await assert.rejects(report(unversioned, `![empty](deliverable:D${empty.id})`, (await f.get(unversionedReader.id)).hash),
    { code: 'invalid_input' });

  const foreignSeat = await f.work(foreignReader);
  await assert.rejects(report(foreignSeat, `![foreign](deliverable:D${foreign.id})`, (await f.get(foreignReader.id)).hash),
    { code: 'invalid_input' });
});
