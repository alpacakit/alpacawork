/** What a Run and field get read of projects: the Tasks' fields at a project, and the projects above a Run's own. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SCHEMA } from '@alpacawork/contract';
import { authorize } from '@alpacawork/backend/test-dist/control/authorize.js';
import { readSchema } from '@alpacawork/backend/test-dist/control/field-commands.js';
import { readControl, TaskRepository } from '@alpacawork/backend/test-dist/control/task-store.js';
import { readTaskView } from '@alpacawork/backend/test-dist/control/task-views.js';
import { taskFlow } from './task-flow.fixture.ts';
import { assignResponsible } from './helpers/control-fixture.ts';

test('field get at a project answers with the fields its Tasks write', async t => {
  const f = await taskFlow(t);
  assert.deepEqual([readSchema(f.root, f.project).fields, readSchema(f.root, f.project).from], [[...DEFAULT_SCHEMA], null]);
  const reordered = [...DEFAULT_SCHEMA].reverse();
  await f.commands.setSchema({ task: f.project, fields: reordered, expectedTaskHash: (await f.get(f.project)).hash });
  const read = readSchema(f.root, f.project);
  assert.deepEqual([read.fields, read.from], [reordered, f.project]);
  assert.deepEqual(Object.keys((read.schema as { properties: object }).properties), reordered);
});

test('a Run reads the projects above its own, whose policies its launches carry, and no other project', async t => {
  const f = await taskFlow(t);
  const create = async (parentId: string, title: string) => (await f.commands.create({ kind: 'project', color: '#39659b',
    parentId, userRequested: null, tasks: [{ title }] })).tasks[0]!.id as string;
  const child = await create(f.project, 'Child project'), beside = await create('P1', 'Unrelated project');
  const work = await f.task('Work', { parentId: child });
  const caller = { kind: 'run' as const, runId: 'R1', placementId: work.placementId, taskId: work.id, role: 'owner' as const, responsible: true };
  const read = (task: string) => readControl(f.root, db => {
    try { authorize(db, caller, { name: 'task.read' }, { task, quote: null }); return true; }
    catch (error) { if ((error as { code?: string }).code === 'forbidden') return false; throw error; }
  });
  assert.deepEqual([child, f.project, 'P1', beside].map(read), [true, true, true, false]);
  // The read itself, in the Run's scope (its own project): the project above comes back with its policy.
  await f.commands.update({ id: f.project, values: { project_policy: 'Ask before pushing' }, expectedTaskHash: (await f.get(f.project)).hash });
  // Only what it is and the policy its Tasks work under: none of its state, settings or dependencies.
  const above = await f.get(f.project);
  assert.deepEqual(await readTaskView(f.root, f.project, {}, child), { task: { id: f.project, kind: 'project',
    parentId: above.meta.parentId, title: above.meta.title, values: { project_policy: 'Ask before pushing' } }, errors: [] });
});

test('work on a project reads its own Tasks and not those of the projects nested in it, which its usage counts', async t => {
  const f = await taskFlow(t);
  const nested = (await f.commands.create({ kind: 'project', color: '#39659b', parentId: f.project, userRequested: null,
    tasks: [{ title: 'Nested project' }] })).tasks[0]!.id as string;
  const own = await f.task('Own work'), inside = await f.task('Nested work', { parentId: nested });
  // The nested project's own Requests stay its work.
  const nestedSeat = await f.work({ id: nested, placementId: (await assignResponsible(f.root, await f.get(nested), 'fake')).id });
  await f.request(inside, nestedSeat);
  const related = (below?: 'nested') => readControl(f.root, db => new TaskRepository(f.root, db).relatedIds([f.project], below));
  assert.deepEqual([own.id, nested, inside.id].map(id => related().includes(id)), [true, true, false]);
  assert.ok(related('nested').includes(inside.id));
  // Upward, the project above is hierarchy only: its own Requests are not the nested project's work.
  const aboveSeat = await f.work({ id: f.project, placementId: (await assignResponsible(f.root, await f.get(f.project), 'fake')).id });
  await f.request(own, aboveSeat);
  const fromNested = readControl(f.root, db => new TaskRepository(f.root, db).relatedIds([inside.id]));
  assert.deepEqual([inside.id, nested, f.project, own.id].map(id => fromNested.includes(id)), [true, true, true, false]);
});
