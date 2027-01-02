import { installAgentStub } from './agent-stub.ts';
import { ControlStore } from '@alpacawork/db';
import { initialControlDocument, type TaskActor, type TaskValues } from '@alpacawork/raw';
import { DEFAULT_FIELDS } from '@alpacawork/contract';
import { writeFieldDef } from '@alpacawork/backend/test-dist/control/task-values-store.js';
import type { placeAgentReceiptSchema } from '@alpacawork/contract/control';
import type { z } from 'zod';
import { TaskRepository } from '@alpacawork/backend/test-dist/control/task-store.js';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { TaskTransition } from '@alpacawork/backend/test-dist/control/task-transition.js';
import type { RunStore, RunTransaction } from '@alpacawork/runs';

/** Low-level execution fixtures also seed the admission fence that a real RequestService records. */
export function grantFixtureRequest(store: RunStore, runs: RunTransaction, requestId: string): void {
  const request = runs.getRequest(requestId);
  if (!request) throw new Error('Fixture Request must exist before its grant');
  new TaskTransition().captureStartGrant({ store, runs }, request.taskId, request.id, request.author);
}

/**
 * Seed the current Task/Run store for tests that construct their own workspace: the root project P1, as a new
 * workspace starts, and a project below it for the test's Tasks. Returns that project's ID.
 */
export function initializeControlFixture(root: string): string {
  process.env.PATH = installAgentStub(root, 'claude');
  const store = new ControlStore(root, { busyTimeoutMs: 1_000 }, false, true);
  try {
    return store.write(db => {
      const tasks = new TaskRepository(root, db);
      const project = (parentId: string | null, title: string) => tasks.create('project', id => ({ values: {}, settings: { color: '#39659b' },
        meta: initialControlDocument(id, parentId, title, { kind: 'project', userRequested: false, actor: { kind: 'human' } }) }));
      // Tests report done without writing the fields a done report needs; the required check has its own tests
      // (required-fields), which turn it back on.
      for (const def of DEFAULT_FIELDS) if (def.required) writeFieldDef(db, { ...def, required: false }, new Date().toISOString());
      return project(project(null, 'alpacawork'), 'Test project');
    });
  } finally { store.close(); }
}

/** Work rows W1 to W4 as an upgrade left them in a workspace already in use: saved by no one, so History has no entry. */
export function seedFixtureWorkRows(store: ControlStore): void {
  store.write(db => ['指揮する', '考える', '実行する', '点検する'].forEach((name, at) => db.prepare(`INSERT INTO model_rule_versions
    (kind,project,coordinator,work,version,content,state,origin,reason,change_id,created_at)
    VALUES ('row',NULL,0,?,1,?,'normal','automatic','Initialize work rows','model-row-tree','2026-12-21T00:00:00.000Z')`)
    .run(`W${at + 1}`, JSON.stringify({ name, description: '', parent: null, deleted: false }))));
}

/**
 * Places a responsible on `task` (its ID and current hash) as a person does with agent assign --role responsible: one
 * write that records the change on the Task, so the Task's hash moves. `profileKey` must be in config.yaml.
 */
export async function assignResponsible(root: string, task: { id: string; hash: string },
  profileKey: string): Promise<z.infer<typeof placeAgentReceiptSchema>['placement']> {
  return (await new PlacementCommands(root).placeNewResponsible({ taskId: task.id, profileKey,
    expectedTaskHash: task.hash }, { kind: 'human' })).placement;
}

/** A real repository read at the point a fixture prepares a new, distinct Request. */
export function currentTaskHash(root: string, taskId: string): string {
  const store = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
  try { return store.read(db => new TaskRepository(root, db).get(taskId).hash); }
  finally { store.close(); }
}
/** The Task's History as stored now; a write's receipt carries none. */
export function currentTaskLog(root: string, taskId: string) {
  const store = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
  try { return store.read(db => new TaskRepository(root, db).get(taskId).meta.log); }
  finally { store.close(); }
}


/** Seed Task facts without posing as a human creating a child through command authorization. */
export function seedFixtureTask(root: string, parentId: string, title: string, values: TaskValues = {},
  actor: TaskActor = { kind: 'human' }): { id: string; hash: string } {
  const control = new ControlStore(root, { busyTimeoutMs: 1000 });
  try {
    return control.write(db => {
      const tasks = new TaskRepository(root, db), parent = tasks.get(parentId);
      const id = tasks.create('task', id => ({ values, meta: initialControlDocument(id, parentId, title,
        { kind: 'task', userRequested: parent.meta.kind === 'project', actor }) }));
      return { id, hash: tasks.get(id).hash };
    });
  } finally { control.close(); }
}
