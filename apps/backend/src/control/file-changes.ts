/**
 * The one place that writes what changed in files into the change history: a skill or a watched place has one row a
 * day, a work copy has one row for what it has not committed in each place, and a commit has one row however many
 * sources tell of it. The watcher (changes/watcher.ts) finds the changes; these rows follow them.
 */
import type { DatabaseSync } from 'node:sqlite';
import { gitTargetKey } from '@alpacawork/contract';
import { calendar, serverZone } from '../analysis/calendar.js';
import type { Writer } from '../changes/writers.js';
import { commitTitle } from '../git-references.js';
import { insertHistoryEntry } from './change-history-record.js';

export type FoundFiles = { kind: 'skill' | 'file'; path: string; title: string; at: number; writer: Writer | null;
  files: { path: string; before: string | null; after: string | null }[] };
export type FoundCommit = { copy: string; repository: string; sha: string; subject: string; at: number; files: string[]; patchId: string | null; writer: Writer | null;
  /** Whether it changed a watched place; one that does not is only told so that the commit it replaces goes. */
  touched: boolean; project: string | null; replaces: { sha: string; patchId: string | null } | null };
export type FoundState = { copy: string; place: string; target: string; title: string; project: string | null;
  /** Each uncommitted file, by its path in the copy, with the stamp it had. */ state: Record<string, string>;
  /** The files the row shows. */ files: string[];
  /** When a file was last written; null when files only left, by a commit or an undo. */ at: number | null; writer: Writer | null };
export type FoundRef = { ref: string; repository: string; sha: string; patchId: string | null; files: string[] };
export type ChangeBatch = {
  started: { path: string; since: number }[];
  stopped: string[];
  /** What files held that is no change to show; null for one that is gone. */
  baseline: { path: string; digest: string | null }[];
  /** The text of files by its digest, compressed. */
  contents: { digest: string; body: Uint8Array }[];
  files: FoundFiles[];
  commits: FoundCommit[];
  states: FoundState[];
  logs: { copy: string; line: string | null }[];
  /** Work copies that are gone. */
  gone: string[];
  refs: FoundRef[];
  named: { kind: 'skill' | 'file' | 'git'; target: string; at: number; writer: Writer }[];
};

/** What a work copy's row for a place is of. */
export const worktreeTarget = (copy: string, place: string) => `worktree:${copy}//${place}`;

/** The test of `column` naming a place or a file in it: "0" follows "/", so the range holds all that starts with "<place>/". */
export const inPlace = (column: string) => `(${column}=? OR ${column}>=? AND ${column}<?)`;
export const placeRange = (place: string): [string, string, string] => [place, `${place}/`, `${place}0`];

/** Changes by one writer less than this apart are one stretch. */
const STRETCH_MS = 5 * 60_000;

/** The task's project, else the one whose code it is in. */
function projectOf(db: DatabaseSync, writer: Writer | null, fallback: string | null): string | null {
  if (!writer?.task) return fallback;
  const row = db.prepare(`SELECT p.external_id AS project FROM tasks t JOIN tasks p ON p.id=coalesce(t.project_task_id,t.id)
    WHERE t.external_id=?`).get(writer.task);
  return row ? String(row.project) : fallback;
}

/** Notes that `writer` changed the row's files at `at`, on the day the row is of. */
function noteTime(db: DatabaseSync, seq: number, at: number, writer: Writer | null, day: (at: number) => string): void {
  const last = db.prepare('SELECT started_at,at,actor,task FROM change_times WHERE seq=? ORDER BY started_at DESC LIMIT 1').get(seq);
  const actor = writer?.actor ?? null, task = writer?.task ?? null;
  if (last && last.actor === actor && last.task === task && at - Number(last.at) < STRETCH_MS)
    db.prepare('UPDATE change_times SET at=max(at,?) WHERE seq=? AND started_at=?').run(at, seq, last.started_at!);
  else db.prepare(`INSERT INTO change_times(seq,started_at,at,actor,task) VALUES (?,?,?,?,?)
    ON CONFLICT(seq,started_at) DO UPDATE SET at=max(at,excluded.at),actor=excluded.actor,task=excluded.task`).run(seq, at, at, actor, task);
  for (const { started_at, at: until } of db.prepare('SELECT started_at,at FROM change_times WHERE seq=?').all(seq))
    if (day(Number(until)) < day(at)) db.prepare('DELETE FROM change_times WHERE seq=? AND started_at=?').run(seq, started_at!);
}

/** `released` takes the digests that a file or a row stops naming. */
function recordFiles(db: DatabaseSync, found: FoundFiles, day: (at: number) => string, released: Set<string>): void {
  const saveFile = db.prepare(`INSERT INTO change_place_files(path,digest) VALUES (?,?) ON CONFLICT(path) DO UPDATE SET digest=excluded.digest`);
  const dropFile = db.prepare('DELETE FROM change_place_files WHERE path=?');
  for (const { path, after } of found.files) if (after === null) dropFile.run(path); else saveFile.run(path, after);

  const latest = db.prepare('SELECT seq,at FROM change_history WHERE kind=? AND target_id=? ORDER BY at DESC,seq DESC LIMIT 1').get(found.kind, found.path);
  const same = latest && day(Number(latest.at)) === day(found.at);
  // Rewritten, the row stands later than before, so that whoever read it as it was has not read this.
  const at = same ? Math.max(Number(latest.at) + 1, found.at) : found.at;
  const seq = same ? Number(latest.seq) : insertHistoryEntry(db, { at, kind: found.kind, targetId: found.path, project: null, title: found.title,
    action: 'updated', actor: found.writer?.actor ?? null, task: found.writer?.task ?? null });
  const save = db.prepare(`INSERT INTO change_files(seq,path,before_digest,after_digest) VALUES (?,?,?,?)
    ON CONFLICT(seq,path) DO UPDATE SET after_digest=excluded.after_digest`);
  const held = db.prepare('SELECT before_digest,after_digest FROM change_files WHERE seq=? AND path=?');
  for (const { path, before, after } of found.files) {
    const row = held.get(seq, path);
    for (const digest of [before, row?.before_digest, row?.after_digest]) if (typeof digest === 'string') released.add(digest);
    save.run(seq, path, before, after);
  }
  // A file that holds again what it held before the day's first change did not change that day.
  db.prepare('DELETE FROM change_files WHERE seq=? AND before_digest IS after_digest').run(seq);
  const { files, added, removed } = db.prepare(`SELECT count(*) AS files, count(*) FILTER (WHERE before_digest IS NULL) AS added,
    count(*) FILTER (WHERE after_digest IS NULL) AS removed FROM change_files WHERE seq=?`).get(seq)!;
  if (!files) { db.prepare('DELETE FROM change_history WHERE seq=?').run(seq); return; }
  const now = Number(db.prepare(`SELECT count(*) AS total FROM change_place_files WHERE ${inPlace('path')}`)
    .get(...placeRange(found.path))!.total);
  const before = now - Number(added) + Number(removed);
  db.prepare('UPDATE change_history SET at=?,action=?,actor=?,task=? WHERE seq=?')
    .run(at, before === 0 ? 'created' : now === 0 ? 'removed' : 'updated', found.writer?.actor ?? null, found.writer?.task ?? null, seq);
  noteTime(db, seq, at, found.writer, day);
}

function saveReference(db: DatabaseSync, found: FoundRef): void {
  db.prepare(`INSERT INTO git_refs(ref,repo,sha,patch_id) VALUES (?,?,?,?)
    ON CONFLICT(ref) DO UPDATE SET repo=excluded.repo,sha=excluded.sha,patch_id=excluded.patch_id`).run(found.ref, found.repository, found.sha, found.patchId);
  const save = db.prepare('INSERT OR IGNORE INTO git_ref_files(ref,path) VALUES (?,?)');
  for (const path of found.files) save.run(found.ref, path);
}

const COMMIT_ROWS = "kind='git' AND action='committed' AND substr(target_id,1,7)=?";

/** Whoever is known to have written what a commit holds, for one that no output says who made. */
function uncommittedWriter(db: DatabaseSync, { copy, files }: FoundCommit): Writer | null {
  const row = db.prepare(`SELECT actor,task FROM change_history h WHERE work_copy=? AND action='uncommitted' AND actor IS NOT NULL
    AND EXISTS (SELECT 1 FROM change_files f WHERE f.seq=h.seq AND f.path IN (SELECT value FROM json_each(?))) ORDER BY at DESC LIMIT 1`).get(copy, JSON.stringify(files));
  return row ? { actor: row.actor as Writer['actor'], task: row.task as string | null } : null;
}

function recordCommit(db: DatabaseSync, found: FoundCommit): void {
  const ref = gitTargetKey(found.sha);
  if (found.replaces) {
    // A rebase gives a commit a new SHA with nothing recorded of it, so an amended one is also found by its difference.
    const replaced = gitTargetKey(found.replaces.sha);
    const old = db.prepare('SELECT ref FROM git_refs WHERE replaced_by IS NULL AND ref<>?1 AND (ref=?2 OR patch_id=?3)')
      .all(ref, replaced, found.replaces.patchId).map(row => String(row.ref));
    // An agent's own record of the old commit stays when nothing will record the new one.
    const goes = found.touched || found.writer ? '' : ' AND run_id IS NULL';
    for (const key of new Set([...old, replaced])) {
      db.prepare(`DELETE FROM change_history WHERE ${COMMIT_ROWS}${goes}`).run(key);
      db.prepare(`INSERT INTO git_refs(ref,repo,sha,replaced_by) VALUES (?,?,?,?) ON CONFLICT(ref) DO UPDATE SET replaced_by=excluded.replaced_by`)
        .run(key, found.repository, key === replaced ? found.replaces.sha : key, ref);
    }
  }
  if (!found.touched) return;
  const twin = found.patchId === null ? undefined : db.prepare(`SELECT r.ref FROM git_refs r WHERE r.patch_id=? AND r.ref<>? AND r.replaced_by IS NULL
    AND EXISTS (SELECT 1 FROM change_history WHERE kind='git' AND action='committed' AND substr(target_id,1,7)=r.ref)`).get(found.patchId, ref);
  if (twin) {
    db.prepare('INSERT INTO git_refs(ref,repo,sha,patch_id,replaced_by) VALUES (?,?,?,?,?) ON CONFLICT(ref) DO NOTHING')
      .run(ref, found.repository, found.sha, found.patchId, twin.ref!);
    return;
  }
  saveReference(db, { ref, repository: found.repository, sha: found.sha, patchId: found.patchId, files: found.files });
  if (db.prepare(`SELECT 1 FROM change_history WHERE ${COMMIT_ROWS}`).get(ref)) return;
  const writer = found.writer ?? uncommittedWriter(db, found);
  insertHistoryEntry(db, { at: found.at, kind: 'git', targetId: found.sha, project: projectOf(db, writer, found.project), title: found.subject || commitTitle(found.sha),
    action: 'committed', actor: writer?.actor ?? null, task: writer?.task ?? null, workCopy: found.copy });
}

function recordState(db: DatabaseSync, found: FoundState, day: (at: number) => string): void {
  if (Object.keys(found.state).length) db.prepare(`INSERT INTO change_copy_places(copy,place,state) VALUES (?,?,?)
    ON CONFLICT(copy,place) DO UPDATE SET state=excluded.state`).run(found.copy, found.place, JSON.stringify(found.state));
  else db.prepare('DELETE FROM change_copy_places WHERE copy=? AND place=?').run(found.copy, found.place);
  const row = db.prepare("SELECT seq,actor,task FROM change_history WHERE target_id=? AND action='uncommitted'").get(found.target);
  if (!found.files.length) { if (row) db.prepare('DELETE FROM change_history WHERE seq=?').run(row.seq!); return; }
  if (!row && found.at === null) { takeOver(db, found); return; }
  // The last known writer keeps the row: what follows without one is taken as the same work going on.
  const writer: Writer | null = found.writer ?? (row?.actor ? { actor: row.actor as Writer['actor'], task: row.task as string | null } : null);
  const project = projectOf(db, writer, found.project);
  const seq = row ? Number(row.seq) : insertHistoryEntry(db, { at: found.at!, kind: 'git', targetId: found.target, project, title: found.title,
    action: 'uncommitted', actor: writer?.actor ?? null, task: writer?.task ?? null, workCopy: found.copy });
  if (found.at !== null) {
    db.prepare('UPDATE change_history SET at=max(at,?),actor=?,task=?,project=? WHERE seq=?').run(found.at, writer?.actor ?? null, writer?.task ?? null, project, seq);
    noteTime(db, seq, found.at, found.writer, day);
  }
  db.prepare('DELETE FROM change_files WHERE seq=?').run(seq);
  saveStateFiles(db, seq, found.files);
}
function saveStateFiles(db: DatabaseSync, seq: number, files: readonly string[]): void {
  const save = db.prepare('INSERT INTO change_files(seq,path) VALUES (?,?)');
  for (const path of files) save.run(seq, path);
}

/** A place that begins has a row at once when another place showed what the copy had not committed there. */
function takeOver(db: DatabaseSync, found: FoundState): void {
  const prior = db.prepare(`SELECT seq,at,actor,task,project FROM change_history h WHERE work_copy=? AND action='uncommitted'
    AND EXISTS (SELECT 1 FROM change_files f WHERE f.seq=h.seq AND ${inPlace('f.path')}) ORDER BY at DESC LIMIT 1`).get(found.copy, ...placeRange(found.place));
  if (!prior) return;
  const seq = insertHistoryEntry(db, { at: Number(prior.at), kind: 'git', targetId: found.target, project: prior.project as string | null, title: found.title,
    action: 'uncommitted', actor: prior.actor as Writer['actor'] | null, task: prior.task as string | null, workCopy: found.copy });
  db.prepare('INSERT INTO change_times(seq,started_at,at,actor,task) SELECT ?,started_at,at,actor,task FROM change_times WHERE seq=?').run(seq, prior.seq!);
  saveStateFiles(db, seq, found.files);
}

/** A writer found after the change was recorded. */
function nameWriter(db: DatabaseSync, { kind, target, at, writer }: ChangeBatch['named'][number]): void {
  const row = db.prepare(`SELECT h.seq,h.project,t.started_at,t.at=(SELECT max(at) FROM change_times WHERE seq=h.seq) AS last
    FROM change_history h JOIN change_times t ON t.seq=h.seq AND t.actor IS NULL AND ? BETWEEN t.started_at AND t.at
    WHERE h.kind=? AND h.target_id=? ORDER BY h.at DESC LIMIT 1`).get(at, kind, target);
  if (!row) return;
  db.prepare('UPDATE change_times SET actor=?,task=? WHERE seq=? AND started_at=?').run(writer.actor, writer.task, row.seq!, row.started_at!);
  if (row.last) db.prepare('UPDATE change_history SET actor=?,task=?,project=? WHERE seq=?')
    .run(writer.actor, writer.task, kind === 'git' ? projectOf(db, writer, row.project as string | null) : null, row.seq!);
}

function stopFiles(db: DatabaseSync, path: string, released: Set<string>): void {
  db.prepare('DELETE FROM change_places WHERE path=?').run(path);
  for (const { digest } of db.prepare(`DELETE FROM change_place_files WHERE ${inPlace('path')} RETURNING digest`).all(...placeRange(path))) released.add(String(digest));
}
function stopCopies(db: DatabaseSync, path: string): void {
  const drop = db.prepare("DELETE FROM change_history WHERE action='uncommitted' AND target_id=?");
  for (const { copy } of db.prepare('SELECT copy FROM change_copy_places WHERE place=?').all(path)) drop.run(worktreeTarget(String(copy), path));
  db.prepare('DELETE FROM change_copy_places WHERE place=?').run(path);
}

/** Records what one look found, all of it or none. */
export function recordFileChanges(db: DatabaseSync, batch: ChangeBatch): void {
  if (!db.isTransaction) throw new Error('Recording file changes requires a write transaction');
  const day = calendar(serverZone());
  const saveContent = db.prepare('INSERT OR IGNORE INTO change_contents(digest,body) VALUES (?,?)');
  const released = new Set<string>();
  for (const { digest, body } of batch.contents) { saveContent.run(digest, body); released.add(digest); }
  for (const path of batch.stopped) stopFiles(db, path, released);
  for (const { path, since } of batch.started) db.prepare('INSERT OR IGNORE INTO change_places(path,since) VALUES (?,?)').run(path, since);
  const held = db.prepare('SELECT digest FROM change_place_files WHERE path=?');
  for (const { path, digest } of batch.baseline) {
    const before = held.get(path);
    if (before) released.add(String(before.digest));
    if (digest === null) db.prepare('DELETE FROM change_place_files WHERE path=?').run(path);
    else db.prepare('INSERT INTO change_place_files(path,digest) VALUES (?,?) ON CONFLICT(path) DO UPDATE SET digest=excluded.digest').run(path, digest);
  }
  for (const files of batch.files) recordFiles(db, files, day, released);
  for (const copy of batch.gone) {
    db.prepare("DELETE FROM change_history WHERE work_copy=? AND action='uncommitted'").run(copy);
    db.prepare('DELETE FROM change_copy_places WHERE copy=?').run(copy);
    db.prepare('DELETE FROM change_copies WHERE copy=?').run(copy);
  }
  for (const commit of batch.commits) recordCommit(db, commit);
  for (const state of batch.states) recordState(db, state, day);
  // After the places that take over from them took their rows.
  for (const path of batch.stopped) stopCopies(db, path);
  for (const { copy, line } of batch.logs) db.prepare(`INSERT INTO change_copies(copy,log_line) VALUES (?,?)
    ON CONFLICT(copy) DO UPDATE SET log_line=excluded.log_line`).run(copy, line);
  for (const ref of batch.refs) saveReference(db, ref);
  for (const named of batch.named) nameWriter(db, named);
  // Only what a place holds now, and what a row shows, is kept.
  const drop = db.prepare(`DELETE FROM change_contents WHERE digest=?1 AND NOT EXISTS (SELECT 1 FROM change_place_files WHERE digest=?1)
    AND NOT EXISTS (SELECT 1 FROM change_files WHERE before_digest=?1) AND NOT EXISTS (SELECT 1 FROM change_files WHERE after_digest=?1)`);
  for (const digest of released) drop.run(digest);
}

/** What the watcher compares with, as last recorded. */
export type WatchedState = {
  places: [string, number][];
  files: [string, string][];
  logs: [string, string | null][];
  states: Map<string, Map<string, Record<string, string>>>;
};
export function readWatchedState(db: DatabaseSync): WatchedState {
  const states: WatchedState['states'] = new Map();
  for (const row of db.prepare('SELECT copy,place,state FROM change_copy_places').iterate()) {
    const copy = String(row.copy), held = states.get(copy) ?? new Map<string, Record<string, string>>();
    held.set(String(row.place), JSON.parse(String(row.state)) as Record<string, string>);
    states.set(copy, held);
  }
  return {
    places: db.prepare('SELECT path,since FROM change_places').all().map(row => [String(row.path), Number(row.since)]),
    files: db.prepare('SELECT path,digest FROM change_place_files').all().map(row => [String(row.path), String(row.digest)]),
    logs: db.prepare('SELECT copy,log_line FROM change_copies').all().map(row => [String(row.copy), row.log_line as string | null]),
    states,
  };
}

/** The Git references of the history whose files are not known yet. */
export function unresolvedReferences(db: DatabaseSync): { ref: string; at: number }[] {
  const known = new Set(db.prepare('SELECT ref FROM git_refs').all().map(row => String(row.ref)));
  return db.prepare("SELECT target_id,min(at) AS at FROM change_history WHERE kind='git' AND action<>'uncommitted' GROUP BY target_id").all()
    .map(row => ({ ref: String(row.target_id), at: Number(row.at) })).filter(({ ref }) => !known.has(gitTargetKey(ref)));
}
