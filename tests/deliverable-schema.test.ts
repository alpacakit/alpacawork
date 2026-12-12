import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { openControlDatabase } from '@alpacawork/db';
import { copyWorkspace, createOriginal, profiles, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';

function database(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'deliverable-schema-'));
  const original = createOriginal({ ...profiles.small, seed: 'deliverable-schema' }, join(temp, 'cache')).root;
  const root = join(temp, 'workspace');
  copyWorkspace(original, root);
  t.after(() => {
    removeWorkspace(root);
    removeWorkspace(original);
    rmSync(temp, { recursive: true });
  });
  return openControlDatabase(root, { busyTimeoutMs: 1000 });
}

test('only tasks can own deliverables and crops can only be linked as changes', t => {
  const db = database(t);
  try {
    const { id: task, project_task_id: project } = db.prepare("SELECT id,project_task_id FROM tasks WHERE kind='task' LIMIT 1").get()!;
    const declare = db.prepare("INSERT INTO deliverables(task_id,name,created_at) VALUES(?,'Image','2026-09-25')");
    assert.throws(() => declare.run(project), /must belong to a task/);
    const id = declare.run(task).lastInsertRowid;
    const version = db.prepare("INSERT INTO deliverable_versions(deliverable_id,number,created_at,source) VALUES(?,1,'2026-09-25','person')")
      .run(id).lastInsertRowid;
    const digest = 'a'.repeat(64);
    db.prepare("INSERT INTO blobs(digest,bytes,stored_at) VALUES(?,1,'2026-09-25')").run(digest);
    const file = db.prepare("INSERT INTO deliverable_parts(kind,blob,path,source_version_id,source_label) VALUES('file',?,?,?,?)");
    const link = db.prepare('INSERT INTO version_parts(version_id,role,label,ordinal,part_id) VALUES(?,?,?,?,?)');
    const whole = file.run(digest, 'image.png', null, null).lastInsertRowid;
    link.run(version, 'whole', 'image', 0, whole);
    const crop = file.run(digest, 'crop.png', version, 'image').lastInsertRowid;
    assert.throws(() => link.run(version, 'whole', 'detail', 1, crop), /crop must be a change part/);
    link.run(version, 'change', 'detail', 1, crop);
  } finally { db.close(); }
});

test('a dropped deliverable releases its name and keeps its previous versions fixed', t => {
  const db = database(t);
  try {
    const task = db.prepare("SELECT id FROM tasks WHERE kind='task' LIMIT 1").get()!.id;
    const declare = db.prepare("INSERT INTO deliverables(task_id,name,created_at) VALUES(?,'Draft','2026-09-25')");
    const id = declare.run(task).lastInsertRowid;
    assert.throws(() => declare.run(task), /UNIQUE/);
    const add = db.prepare("INSERT INTO deliverable_versions(deliverable_id,number,based_on,created_at,source) VALUES(?,?,?,'2026-09-25','person')");
    const version = add.run(id, 1, null).lastInsertRowid;
    db.prepare("UPDATE deliverables SET dropped_at='2026-09-26',drop_reason='Archived' WHERE id=?").run(id);
    assert.throws(() => add.run(id, 2, version), /dropped/);
    declare.run(task);
    assert.throws(() => db.prepare('UPDATE deliverables SET dropped_at=NULL,drop_reason=NULL WHERE id=?').run(id), /UNIQUE/);
    assert.throws(() => db.prepare("UPDATE deliverable_versions SET change='Replacement' WHERE id=?").run(version), /immutable/i);
    assert.throws(() => db.prepare('DELETE FROM deliverable_versions WHERE id=?').run(version), /immutable/i);
  } finally { db.close(); }
});
