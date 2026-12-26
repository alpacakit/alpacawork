/**
 * The one place that writes what is known of a commit or pull request itself (git_refs). Deliverable parts and history
 * entries name it by its whole SHA or its address, and read the rest from here.
 */
import type { DatabaseSync } from 'node:sqlite';

export type GitRef = {
  ref: string;
  /** Where a commit's repository is hosted. */
  remote?: string | null;
  /** The commit that merged a pull request. */
  mergeSha?: string | null;
  /** The local repository its files were read from, with them. */
  repo?: string;
  patchId?: string | null;
  files?: readonly string[];
};

/** Adds what a source knows to what is known already. */
export function saveGitRef(db: DatabaseSync, { ref, remote, mergeSha, repo, patchId, files = [] }: GitRef): void {
  db.prepare(`INSERT INTO git_refs(ref,remote,merge_sha,repo,patch_id) VALUES (?,?,?,?,?)
    ON CONFLICT(ref) DO UPDATE SET remote=coalesce(remote,excluded.remote),merge_sha=coalesce(excluded.merge_sha,merge_sha),
      repo=coalesce(excluded.repo,repo),patch_id=coalesce(excluded.patch_id,patch_id)`)
    .run(ref, remote ?? null, mergeSha ?? null, repo ?? null, patchId ?? null);
  const save = db.prepare('INSERT OR IGNORE INTO git_ref_files(ref,path) VALUES (?,?)');
  for (const path of files) save.run(ref, path);
}

/** Whether another commit took this one's place: amended, or the same difference applied again. */
export const isReplaced = (db: DatabaseSync, ref: string): boolean =>
  db.prepare('SELECT 1 FROM git_refs WHERE ref=? AND replaced_by IS NOT NULL').get(ref) !== undefined;

export function markReplaced(db: DatabaseSync, ref: string, by: string): void {
  db.prepare('INSERT INTO git_refs(ref,replaced_by) VALUES (?,?) ON CONFLICT(ref) DO UPDATE SET replaced_by=excluded.replaced_by').run(ref, by);
}

/**
 * `ref` took the place of an amended commit, whose entry goes. A rebase gives a commit a new SHA with nothing recorded
 * of it, so the amended one is also found by its difference. `keepRuns`: an agent's own record of it stays, when nothing
 * will record the new one.
 */
export function replaceCommit(db: DatabaseSync, previous: { sha: string; patchId?: string | null }, ref: string, keepRuns = false): void {
  const old = db.prepare('SELECT ref FROM git_refs WHERE replaced_by IS NULL AND ref<>? AND patch_id=?').all(ref, previous.patchId ?? null);
  for (const sha of new Set([previous.sha, ...old.map(row => String(row.ref))])) {
    db.prepare(`DELETE FROM change_history WHERE action='committed' AND target_id=?${keepRuns ? ' AND run_id IS NULL' : ''}`).run(sha);
    markReplaced(db, sha, ref);
  }
}
