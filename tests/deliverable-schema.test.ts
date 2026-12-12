import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openControlDatabase } from '@alpacawork/db';
import { copyWorkspace, createOriginal, profiles, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';

test('a dropped deliverable releases its name and keeps its previous versions fixed', t => {
  const temp = mkdtempSync(join(tmpdir(), 'deliverable-schema-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const original = createOriginal({ ...profiles.small, seed: 'deliverable-schema' }, join(temp, 'cache')).root;
  const root = join(temp, 'workspace');
  copyWorkspace(original, root);
  t.after(() => { removeWorkspace(root); removeWorkspace(original); });
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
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
