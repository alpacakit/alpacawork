/** A small analysis workspace with completed inert Runs and a movable observation date. */
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ControlStore } from '@alpacawork/db';
import { runRecordSchema } from '@alpacawork/contract/run';
import { appendChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { declareDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { appendVersion, prepareVersion } from '@alpacawork/backend/test-dist/control/deliverable-versions.js';
import { inertFixtureLaunch } from '../../tests/helpers/agent-stub.ts';
import { copyWorkspace, createOriginal, removeWorkspace } from './fixture.ts';

export function createStatsScene(destination: string, now = Date.now()) {
  const cache = mkdtempSync(join(tmpdir(), 'stats-original-'));
  const original = createOriginal({ tasks: 9, logs: 12, runs: 24, seed: 'stats-v1' }, cache);
  const root = resolve(destination);
  try { copyWorkspace(original.root, root); }
  finally { removeWorkspace(original.root); rmdirSync(cache); }
  const store = new ControlStore(root);
  try {
    store.write(db => {
      const day = (ago: number, seconds = 0) => new Date(now - ago * 86_400_000 - seconds * 1000).toISOString();
      db.prepare('UPDATE tasks SET created_at=?,updated_at=?').run(day(30), day(0));
      const link = db.prepare(`INSERT INTO verdict_versions(event_seq,version_id,role)
        SELECT ?,id,? FROM deliverable_versions WHERE deliverable_id=? AND number=?`);
      for (let n = 1; n <= 8; n++) {
        const task = 'T' + (n + 1);
        const uuid = String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(task)!.id);
        function run(id: number, ago: number, fast: boolean) {
          const record = JSON.parse(String(db.prepare('SELECT record FROM runs WHERE id=?').get(id)!.record));
          const started = day(ago, 120);
          const launch = inertFixtureLaunch('codex', fast ? { model: 'gpt-6.2-sol', effort: 'medium' }
            : { model: 'gpt-6.3-astra', effort: 'high' });
          const usage = id === 14 ? null : { run: { input: 600, cacheRead: 300, cacheWrite: 100, output: 200 },
            includesEarlier: false, conversation: null };
          const value = runRecordSchema.parse({ ...record, created_at: started, started_at: started, ended_at: day(ago),
            launch, usage, pids: { manager: 2000000000 + 2 * id, agent: 2000000001 + 2 * id } });
          db.prepare('UPDATE runs SET record=? WHERE id=?').run(JSON.stringify(value), id);
          return { run: 'R' + id, at: day(ago, 10), because: null };
        }
        const first = run(n, n === 1 ? 8 : 8 - n, true);
        const last = run(n + 8, Math.max(0, 6 - n), n % 2 === 0);
        const extra = run(n + 16, 0, false);
        function add(item: number, text: string, path: string | null, check?: string) {
          return appendChecklistEvent(db, uuid, { ...first, item, kind: 'added', detail: {
            text, pass: text, how: 'self', path, source: check
              ? { kind: 'catalog', project: 'P' + 1, check, revision: 1, catalogRevision: 1 } : { kind: 'none' },
          } });
        }
        function vote(work: typeof first, item: number, kind: 'ok' | 'ng', generation = 0) {
          return appendChecklistEvent(db, uuid, { ...work, item, kind, detail: { how: 'self', via: kind, version: 1,
            generation, receivedVersion: 1, receivedGeneration: generation, note: kind === 'ok' ? 'Verified.' : 'A label is missing.' } });
        }
        const added = add(1, 'Every field has a visible label', 'Interface', 'K1');
        if (n === 1) {
          const form = declareDeliverable(db, { task, name: 'Registration form' }, first.at, n);
          const proof = declareDeliverable(db, { task, name: 'Field inspection', forItem: added }, first.at, n);
          const notes = declareDeliverable(db, { task, name: 'Release notes' }, last.at, n + 8);
          function save(id: number, run: number, at: string, path: string, content: string, change: string) {
            const input = prepareVersion(root, { parts: [{ label: 'Text', kind: 'file', role: 'whole', path,
              bytes: Buffer.from(content) }], change });
            appendVersion(db, id, input, run, at, () => {});
          }
          save(form, n, first.at, 'draft.txt', 'Name', 'Initial draft');
          save(proof, n, first.at, 'review.txt', 'Missing email label', 'Inspection');
          const ng = vote(first, 1, 'ng');
          link.run(ng, 'subject', form, 1);
          link.run(ng, 'evidence', proof, 1);
          save(form, n + 8, last.at, 'form.txt', 'Name', 'Rename draft');
          save(form, n + 8, last.at, 'form.txt', 'Name, email', 'Add email label');
          save(notes, n + 8, last.at, 'notes.txt', 'Form labels updated', 'Release note');
          const ok = vote(last, 1, 'ok', 1);
          for (const version of [2, 3]) link.run(ok, 'subject', form, version);
          link.run(ok, 'subject', notes, 1);
        } else {
          if (n <= 3 || n === 8) vote(first, 1, 'ng');
          if (n === 2) vote(last, 1, 'ng'); // Earlier pin, counted as a call only.
          if (n !== 8) vote(last, 1, 'ok', n <= 3 ? 1 : 0);
        }
        if (n === 3) {
          appendChecklistEvent(db, uuid, { ...extra, item: 1, kind: 'reopened', detail: { version: 1, generation: 1 } });
          vote(extra, 1, 'ng', 2);
        }
        if (n === 4) {
          add(2, 'All links open', 'Navigation', 'K2');
          vote(first, 2, 'ng');
          vote(extra, 2, 'ok', 1);
        }
        if (n >= 5) {
          add(2, 'Check the section title', n === 5 ? null : 'Interface');
          vote(extra, 2, n === 8 ? 'ng' : 'ok');
        }
      }
    });
  } finally { store.close(); }
  return root;
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1]!)).href) {
  const { values } = parseArgs({ options: { dest: { type: 'string' } } });
  if (!values.dest) throw Error('Supply --dest with a new workspace path');
  console.log(JSON.stringify({ root: createStatsScene(values.dest) }));
}
