/**
 * Single authoritative Owner of migration state, verification-mode marker, 0.1.15 schema fingerprint,
 * and the moved-vs-recreated workspace entry classification.
 */
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { platform, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { ControlStore } from '@alpacawork/db';
import { loadJournal, type SwitchJournal } from '../release/journal.js';
import { linkTarget } from '../release/layout.js';
import type { ControlDbVersionInfo, MigrationJournal, MigrationVerifyMarker } from './types.js';

/** Single helper for checking whether a table exists in a SQLite database. */
export function hasTable(db: DatabaseSync, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
}

export const CONTROL_0_1_15_USER_VERSION = 16;

/** Exact ordered Drizzle migration history of alpacawork 0.1.15 (frozen independent of 0.2.0 packaged SQL). */
export const CONTROL_0_1_15_MIGRATIONS: readonly string[] = [
  '20261031000000_control_baseline',
  '20261103000000_dependency_history',
  '20261106000000_operation_storage',
  '20261106010000_retire_control_ledger',
  '20261106020000_agent_settings',
  '20261106020001_return_hold',
  '20261108000000_task_values',
  '20261108010000_drop_task_values_evidence',
  '20261111000000_question_structure',
  '20261122000000_request_attempts',
  '20261124000000_compactions',
  '20261126000000_task_value_versions',
  '20261126010000_analysis_subject',
  '20261126020000_action_reasons',
  '20261126060000_coordinator_reset',
  '20261201000000_message_tasks',
  '20261202070000_result_decisions',
  '20261203103000_run_usage_observations',
  '20261203103000_task_checklists',
  '20261205090000_placement_adapters',
  '20261209000000_automations',
  '20261210000000_automation_stats',
  '20261210000001_global_automations',
];

export const nextWorkspacePath = (workspace: string) => `${resolve(workspace)}.next-0.2.0`;
export const oldWorkspacePath = (workspace: string) => `${resolve(workspace)}.old-0.1.x`;
export const migrationJournalPath = (workspace: string) => {
  const full = resolve(workspace);
  return join(dirname(full), `.${basename(full)}.migration-0.2.0.json`);
};
export const verifyMarkerPath = (workspace: string) => join(resolve(workspace), '.alpacawork', 'migration-verify.json');
export const copyManifestPath = (nextWorkspace: string) => join(resolve(nextWorkspace), '.alpacawork', 'migration', 'copy-manifest.json');
export const migrationReportPath = (nextWorkspace: string) => join(resolve(nextWorkspace), '.alpacawork', 'migration', 'migration-report.md');
export const priorValuesStagingDir = (nextWorkspace: string) => join(resolve(nextWorkspace), '.alpacawork', 'migration', '0.1-deliverables');
/** The 0.1.x release switch journal read by 0.2.0 startup through `release-location.json`. */
export const releaseSwitchJournalPath = (releasesDir: string) => join(resolve(releasesDir), 'switch.json');
/** Where `migrate switch` keeps the detached 0.1.x release switch journal until rollback or remove-old. */
export const detachedReleaseSwitchJournalPath = (releasesDir: string) => join(resolve(releasesDir), 'switch-0.1.x.json');

/**
 * Single rule for separating moved-by-rename entries from recreated entries:
 * everything NOT in the recreated sets below is moved by rename (including unknown entries).
 * host.sqlite schema (episodes, minutes) is unchanged in 0.2.0, so host.sqlite is moved by rename
 * after cleanly closing its WAL; only its transient sidecars are recreated/excluded.
 */
export const RECREATED_ROOT_ENTRIES: ReadonlySet<string> = new Set([
  '.alpacawork',
  'serve.pid',
]);

export const KNOWN_MOVED_ROOT_ENTRIES: ReadonlySet<string> = new Set([
  'tasks',
  'projects',
  'config.yaml',
  '.automations',
  '.claude',
]);

/**
 * Data entries recreated in the 0.2.0 workspace rather than moved with the 0.1.x directory.
 * `release-location.json` belongs to the 0.1.x release journal: if moved, the 0.2.0 server would
 * read the 0.1.x `switch.json` at startup and refuse to serve. Leaving it behind lets `migrate back`
 * restore it with the directory swap and `migrate remove-old` delete it; the 0.2.0 release Owner
 * (`saveJournal`) writes a fresh locator at the next deploy.
 */
export const RECREATED_DATA_ENTRIES: ReadonlySet<string> = new Set([
  'alpacawork.sqlite',
  'alpacawork.sqlite-wal',
  'alpacawork.sqlite-shm',
  'alpacawork.sqlite-journal',
  'host.sqlite-wal',
  'host.sqlite-shm',
  'host.sqlite-journal',
  'lock',
  'writer.lock',
  'serve.pid',
  'connection.json',
  'release-location.json',
  'runtime',
  'migration',
  'migration-verify.json',
  'blobs',
]);

export const KNOWN_MOVED_DATA_ENTRIES: ReadonlySet<string> = new Set([
  'runs',
  'coordinator',
  'host.sqlite',
  'run-credential.key',
  'person',
  'push',
  'push.json',
  'telemetry',
  'first-run.json',
  'notices.json',
  'settings.json',
  'snippets.json',
]);

export const HOST_SQLITE_DECISION =
  'host.sqlite is moved by rename (its schema — episodes and minutes — is unchanged in 0.2.0; WAL is checkpointed when stopping the old server).';

export type EntryClassification = {
  root: { moved: string[]; recreated: string[]; unknown: string[] };
  data: { moved: string[]; recreated: string[]; unknown: string[] };
  hostSqliteDecision: string;
};

export function classifyWorkspaceEntries(workspace: string): EntryClassification {
  const full = resolve(workspace);
  const rootNames = existsSync(full) ? readdirSync(full).sort() : [];
  const dataDir = join(full, '.alpacawork');
  const dataNames = existsSync(dataDir) ? readdirSync(dataDir).sort() : [];

  const classify = (names: string[], recreatedSet: ReadonlySet<string>, knownMoved: ReadonlySet<string>) => {
    const moved: string[] = [];
    const recreated: string[] = [];
    const unknown: string[] = [];
    for (const name of names) {
      if (recreatedSet.has(name)) recreated.push(name);
      else {
        moved.push(name);
        if (!knownMoved.has(name)) unknown.push(name);
      }
    }
    return { moved, recreated, unknown };
  };

  return {
    root: classify(rootNames, RECREATED_ROOT_ENTRIES, KNOWN_MOVED_ROOT_ENTRIES),
    data: classify(dataNames, RECREATED_DATA_ENTRIES, KNOWN_MOVED_DATA_ENTRIES),
    hostSqliteDecision: HOST_SQLITE_DECISION,
  };
}

/**
 * Safety guard before any recursive deletion of a staging directory (`.next-0.2.0`).
 * Refuses if any moved-by-rename entry (such as `tasks/`, `.alpacawork/runs/`, `config.yaml`, `host.sqlite`)
 * is currently located inside `dir`, preventing permanent loss after an interrupted swap.
 */
export function assertNoMovedEntriesIn(dir: string, operation: string): void {
  if (!existsSync(dir)) return;
  const entries = classifyWorkspaceEntries(dir);
  const found = [
    ...entries.root.moved,
    ...entries.data.moved.map(name => `.alpacawork/${name}`),
  ];
  if (found.length > 0) {
    throw new Problem(
      PROBLEM_CODE.conflict,
      `Refusing to delete ${dir} during ${operation}: it still contains moved workspace entries (${found.join(', ')}). Recover them before retrying.`,
      { dir, operation, entries: found },
    );
  }
}

/** Single Owner for recursive file/directory size calculation (ignores symlinks). */
export function directorySizeBytes(path: string): number {
  if (!existsSync(path)) return 0;
  let total = 0;
  const stack = [path];
  while (stack.length) {
    const current = stack.pop()!;
    let stat;
    try { stat = lstatSync(current); } catch { continue; }
    if (stat.isSymbolicLink()) continue;
    if (stat.isFile()) { total += stat.size; continue; }
    if (!stat.isDirectory()) continue;
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) stack.push(join(current, entry.name));
  }
  return total;
}

const STREAM_CHUNK_BYTES = 256 * 1024;

/** Compute SHA-256 and byte length by reading in fixed-size chunks without loading whole files into memory. */
export function sha256FileStream(filePath: string): { digest: string; bytes: number } {
  const hash = createHash('sha256');
  const buf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
  const fd = openSync(filePath, 'r');
  let bytes = 0;
  try {
    for (;;) {
      const read = readSync(fd, buf, 0, buf.length, null);
      if (read === 0) break;
      hash.update(read === buf.length ? buf : buf.subarray(0, read));
      bytes += read;
    }
  } finally {
    closeSync(fd);
  }
  return { digest: hash.digest('hex'), bytes };
}

/** SHA-256 of the 0.1.x release switch journal at preflight, or null when there is none. */
export function releaseJournalDigest(releasesDir: string | null): string | null {
  if (!releasesDir) return null;
  const path = releaseSwitchJournalPath(releasesDir);
  return existsSync(path) ? sha256FileStream(path).digest : null;
}

/** Any entry at a path, including a dangling symlink, counts as present. */
export function entryExists(path: string): boolean {
  try { lstatSync(path); return true; } catch { return false; }
}

/** Single identity check for the 0.1.x release journal this migration recorded at preflight. */
export function isLegacyReleaseJournal(path: string, digest: string | null | undefined): boolean {
  if (!digest) return false;
  let stat;
  try { stat = lstatSync(path); } catch { return false; }
  if (!stat.isFile() || stat.isSymbolicLink()) return false;
  try { return sha256FileStream(path).digest === digest; } catch { return false; }
}

export type ReleaseJournalState =
  | { kind: 'untouched' }
  | { kind: 'legacy-detached'; path: string }
  | { kind: 'partly-handed-over'; path: string }
  | { kind: 'handed-over'; path: string }
  | { kind: 'foreign'; path: string; reason: string };

function sameRealPath(a: string, b: string): boolean {
  try { return realpathSync(a) === realpathSync(b); } catch { return resolve(a) === resolve(b); }
}

type LocatorState = 'absent' | 'matches' | 'foreign';

function locatorState(workspace: string, releasesDir: string): LocatorState {
  const path = join(resolve(workspace), '.alpacawork', 'release-location.json');
  if (!entryExists(path)) return 'absent';
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { releases?: unknown };
    if (!parsed || typeof parsed !== 'object' || typeof parsed.releases !== 'string') return 'foreign';
    return sameRealPath(parsed.releases, releasesDir) ? 'matches' : 'foreign';
  } catch { return 'foreign'; }
}

function currentSelects(releasesDir: string, targetRelease: string | null): boolean {
  if (!targetRelease) return false;
  try { const current = linkTarget(releasesDir, 'current'); return current !== null && sameRealPath(current, targetRelease); } catch { return false; }
}

function readHandoverJournal(releasesDir: string, workspace: string): SwitchJournal | null {
  try { return loadJournal({ releases: releasesDir, workspace: resolve(workspace) }); } catch { return null; }
}

/**
 * Single Owner of the release files a migration may change: the workspace locator,
 * `<releases>/switch.json`, and `<releases>/switch-0.1.x.json`.
 * The migration journal and its recorded digest say which of the fixed states they are in.
 */
export function releaseJournalState(input: {
  releasesDir: string;
  workspace: string;
  migrationId: string | null;
  targetRelease: string | null;
  legacyReleaseJournalSha256: string | null | undefined;
}): ReleaseJournalState {
  const releasesDir = resolve(input.releasesDir);
  const switchPath = releaseSwitchJournalPath(releasesDir);
  const detachedPath = detachedReleaseSwitchJournalPath(releasesDir);
  const locatorPath = join(resolve(input.workspace), '.alpacawork', 'release-location.json');
  const digest = input.legacyReleaseJournalSha256 ?? null;
  const switchExists = entryExists(switchPath);
  const detachedExists = entryExists(detachedPath);
  const detachedMatches = detachedExists && isLegacyReleaseJournal(detachedPath, digest);
  if (detachedExists && !detachedMatches) {
    return { kind: 'foreign', path: detachedPath, reason: 'the detached release switch journal does not match the digest recorded at preflight' };
  }

  const locator = locatorState(input.workspace, releasesDir);
  if (locator === 'foreign') {
    return { kind: 'foreign', path: locatorPath, reason: 'the workspace locator names another releases directory or is invalid' };
  }
  if (switchExists) {
    const journal = readHandoverJournal(releasesDir, input.workspace);
    if (journal && journal.phase === 'committed' && journal.opId === input.migrationId
        && sameRealPath(journal.workspace, input.workspace)
        && input.targetRelease !== null && sameRealPath(journal.target, input.targetRelease)
        && currentSelects(releasesDir, input.targetRelease) && locator === 'matches'
        && (digest === null || detachedMatches)) {
      return { kind: 'handed-over', path: switchPath };
    }
  }

  if (detachedMatches) {
    if (!switchExists) {
      return locator === 'matches'
        ? { kind: 'partly-handed-over', path: detachedPath }
        : { kind: 'legacy-detached', path: detachedPath };
    }
    return { kind: 'foreign', path: switchPath, reason: `both ${switchPath} and ${detachedPath} exist` };
  }

  if (digest === null) {
    if (!switchExists) return { kind: 'untouched' };
    return { kind: 'foreign', path: switchPath, reason: 'a release switch journal exists but the migration recorded none at preflight' };
  }
  if (isLegacyReleaseJournal(switchPath, digest)) return { kind: 'untouched' };
  return { kind: 'foreign', path: switchPath, reason: 'the release switch journal does not match the digest recorded at preflight' };
}

/** Copy a file in fixed-size chunks while computing its SHA-256 digest and byte length in a single read pass. */
export function copyFileStreamingWithSha256(sourcePath: string, destinationPath: string): { digest: string; bytes: number } {
  const hash = createHash('sha256');
  const buf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
  const srcFd = openSync(sourcePath, 'r');
  let dstFd: number | null = null;
  let bytes = 0;
  try {
    dstFd = openSync(destinationPath, 'w', 0o600);
    for (;;) {
      const read = readSync(srcFd, buf, 0, buf.length, null);
      if (read === 0) break;
      const chunk = read === buf.length ? buf : buf.subarray(0, read);
      hash.update(chunk);
      let written = 0;
      while (written < read) {
        written += writeSync(dstFd, chunk, written, read - written);
      }
      bytes += read;
    }
  } finally {
    if (dstFd !== null) closeSync(dstFd);
    closeSync(srcFd);
  }
  return { digest: hash.digest('hex'), bytes };
}

/** List external IDs (tasks and projects) whose staged `0.1-deliverables.md` files exist in `root`. */
export function listStagedPriorDocTaskIds(root: string): string[] {
  const stagingDir = priorValuesStagingDir(root);
  if (!existsSync(stagingDir)) return [];
  return readdirSync(stagingDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .map(entry => entry.name.slice(0, -3))
    .sort();
}

/**
 * Single Owner for checking collisions with `tasks/<id>/migration/0.1-deliverables.md`.
 * When `taskIds` is provided, checks only those IDs; otherwise scans every folder under `tasks/`.
 */
export function scanPriorDocCollisions(workspace: string, taskIds?: readonly string[]): string[] {
  const full = resolve(workspace);
  const collisions: string[] = [];
  if (taskIds !== undefined) {
    for (const id of taskIds) {
      const rel = `tasks/${id}/migration/0.1-deliverables.md`;
      if (existsSync(join(full, rel))) collisions.push(rel);
    }
    return collisions.sort();
  }
  const tasksDir = join(full, 'tasks');
  if (!existsSync(tasksDir)) return [];
  let entries;
  try { entries = readdirSync(tasksDir, { withFileTypes: true }); } catch { return []; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const rel = `tasks/${entry.name}/migration/0.1-deliverables.md`;
    if (existsSync(join(full, rel))) collisions.push(rel);
  }
  return collisions.sort();
}

/** Read-only inspection of the control SQLite database against the frozen 0.1.15 migration history. */
export function inspectControlDatabaseVersion(workspaceOrDbPath: string): ControlDbVersionInfo {
  const dbPath = workspaceOrDbPath.endsWith('.sqlite')
    ? resolve(workspaceOrDbPath)
    : join(resolve(workspaceOrDbPath), '.alpacawork', 'alpacawork.sqlite');
  if (!existsSync(dbPath)) {
    return { kind: 'missing', userVersion: null, migrationsCount: 0, latestMigration: null, message: `Control database not found at ${dbPath}` };
  }
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 });
  try {
    const userVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (!hasTable(db, '__drizzle_migrations')) {
      return { kind: 'unknown', userVersion, migrationsCount: 0, latestMigration: null, message: 'Database has no __drizzle_migrations table' };
    }
    const rows = db.prepare('SELECT name FROM __drizzle_migrations ORDER BY id').all().map(row => String(row.name));
    const latestMigration = rows.at(-1) ?? null;

    if (userVersion === CONTROL_0_1_15_USER_VERSION
        && rows.length === CONTROL_0_1_15_MIGRATIONS.length
        && rows.every((name, i) => name === CONTROL_0_1_15_MIGRATIONS[i])) {
      return { kind: '0.1.15', userVersion, migrationsCount: rows.length, latestMigration, message: 'Control database matches 0.1.15 schema' };
    }
    if (userVersion > CONTROL_0_1_15_USER_VERSION
        || (rows.length === 1 && !CONTROL_0_1_15_MIGRATIONS.includes(rows[0]!) && rows[0]! > CONTROL_0_1_15_MIGRATIONS[CONTROL_0_1_15_MIGRATIONS.length - 1]!)) {
      return { kind: '0.2.0_or_newer', userVersion, migrationsCount: rows.length, latestMigration, message: `Control database is already v0.2.0 or newer (user_version=${userVersion})` };
    }
    const isPrefix = rows.length < CONTROL_0_1_15_MIGRATIONS.length
      && rows.every((name, i) => name === CONTROL_0_1_15_MIGRATIONS[i]);
    if (isPrefix || (userVersion > 0 && userVersion < CONTROL_0_1_15_USER_VERSION)) {
      return {
        kind: '0.1.older',
        userVersion,
        migrationsCount: rows.length,
        latestMigration,
        message: `Control database is older than 0.1.15 (${rows.length}/${CONTROL_0_1_15_MIGRATIONS.length} migrations, user_version=${userVersion}). Upgrade to 0.1.15 first using the normal update before migrating to 0.2.0.`,
      };
    }
    return {
      kind: 'unknown',
      userVersion,
      migrationsCount: rows.length,
      latestMigration,
      message: `Unrecognized control database history (${rows.length} migrations, latest=${latestMigration ?? 'none'}, user_version=${userVersion})`,
    };
  } finally {
    db.close();
  }
}

function parseMajorMinor(version: string): { major: number; minor: number } | null {
  const match = /^v?(\d+)\.(\d+)\.\d+/.exec(version.trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]) };
}

export function isVersionV02OrNewer(version: string): boolean {
  const parsed = parseMajorMinor(version);
  return parsed !== null && (parsed.major > 0 || parsed.minor >= 2);
}

/** Fail closed: a corrupt verify marker throws rather than silently enabling writes. */
export function readVerifyMarker(workspace: string): MigrationVerifyMarker | null {
  const path = verifyMarkerPath(workspace);
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (cause) {
    throw new Problem(PROBLEM_CODE.conflict, `Corrupt migration verification marker at ${path}`, undefined, { cause });
  }
  if (!parsed || typeof parsed !== 'object' || (parsed as { version?: unknown }).version !== 1
      || typeof (parsed as { migrationId?: unknown }).migrationId !== 'string') {
    throw new Problem(PROBLEM_CODE.conflict, `Invalid migration verification marker at ${path}`);
  }
  return parsed as MigrationVerifyMarker;
}

export function isMigrationVerifying(workspace: string): boolean {
  return readVerifyMarker(workspace) !== null;
}

export function writeVerifyMarker(workspace: string, marker: MigrationVerifyMarker): void {
  platform.files.writePrivate(verifyMarkerPath(workspace), JSON.stringify(marker, null, 2) + '\n');
}

export function removeVerifyMarker(workspace: string): void {
  rmSync(verifyMarkerPath(workspace), { force: true });
}

export function readMigrationJournal(workspaceOrPath: string): MigrationJournal | null {
  const path = workspaceOrPath.endsWith('.migration-0.2.0.json')
    ? resolve(workspaceOrPath)
    : migrationJournalPath(workspaceOrPath);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<MigrationJournal>;
    if (!parsed || parsed.version !== 1 || typeof parsed.migrationId !== 'string' || typeof parsed.phase !== 'string') {
      throw new Problem(PROBLEM_CODE.conflict, `Invalid migration journal at ${path}`);
    }
    return parsed as MigrationJournal;
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(PROBLEM_CODE.conflict, `Corrupt migration journal at ${path}`, undefined, { cause: error });
  }
}

export function writeMigrationJournal(workspaceOrPath: string, journal: MigrationJournal): void {
  const path = workspaceOrPath.endsWith('.migration-0.2.0.json')
    ? resolve(workspaceOrPath)
    : migrationJournalPath(workspaceOrPath);
  platform.files.writePrivate(path, JSON.stringify({ ...journal, updatedAt: new Date().toISOString() }, null, 2) + '\n');
}

export function removeMigrationJournal(workspaceOrPath: string): void {
  const path = workspaceOrPath.endsWith('.migration-0.2.0.json')
    ? resolve(workspaceOrPath)
    : migrationJournalPath(workspaceOrPath);
  rmSync(path, { force: true });
}

export type MigrationOpenRecord = {
  migrationId: string;
  fromVersion: string;
  toVersion: string;
  openedAt: string;
  placedPriorDocs: string[];
};

function recordMigrationOpenedInDb(workspace: string, record: MigrationOpenRecord): void {
  const full = resolve(workspace);
  const dbPath = join(full, '.alpacawork', 'alpacawork.sqlite');
  if (!existsSync(dbPath)) return;
  const store = new ControlStore(full, { busyTimeoutMs: 5_000 }, false);
  try {
    store.writeOperation(
      {
        opId: `migration-open:${record.migrationId}`,
        operation: 'migration/open',
        fingerprint: record.migrationId,
      },
      () => ({ status: 200, body: record }),
    );
  } finally {
    store.close();
  }
}

/** Read the latest durable migration-open record stored inside the workspace's control SQLite database. */
export function readMigrationOpenRecord(workspace: string): MigrationOpenRecord | null {
  const full = resolve(workspace);
  const dbPath = join(full, '.alpacawork', 'alpacawork.sqlite');
  if (!existsSync(dbPath)) return null;
  const store = new ControlStore(full, { busyTimeoutMs: 2_000 }, true);
  try {
    return store.read(db => {
      if (!hasTable(db, 'cli_operations')) return null;
      const row = db.prepare(`
        SELECT response_json FROM cli_operations
        WHERE operation = 'migration/open'
        ORDER BY committed_at DESC
        LIMIT 1
      `).get() as { response_json?: string } | undefined;
      if (!row?.response_json) return null;
      return JSON.parse(row.response_json) as MigrationOpenRecord;
    });
  } finally {
    store.close();
  }
}

/**
 * Single authoritative transition out of verification mode into normal writable operation.
 * Called by BOTH POST /api/migration/open (UI "Start using" button and CLI migrate open against a live server)
 * and offline `alpacawork migrate open`.
 *
 * Places staged prior-value docs (`tasks/<id>/migration/0.1-deliverables.md`) only at open time so
 * `migrate back` never leaves migration artifacts behind in 0.1.x task folders, and records the
 * durable completion receipt in the new control DB so `migrate remove-old` does not erase it.
 */
export function commitMigrationOpen(workspace: string): { opened: true; openedAt: string; placedPriorDocs: string[] } {
  const full = resolve(workspace);
  const marker = readVerifyMarker(full);
  const journalPath = marker?.journalPath ?? migrationJournalPath(full);
  const journal = readMigrationJournal(journalPath);
  if (journal?.phase !== 'verifying') {
    throw new Problem(PROBLEM_CODE.conflict, 'Workspace is not in migration verification mode', { phase: journal?.phase ?? null });
  }
  if (journal.releasesDir) {
    const state = releaseJournalState({
      releasesDir: journal.releasesDir,
      workspace: full,
      migrationId: journal.migrationId,
      targetRelease: journal.targetRelease,
      legacyReleaseJournalSha256: journal.legacyReleaseJournalSha256,
    });
    if (state.kind !== 'handed-over') {
      const detail = state.kind === 'foreign' ? `${state.path}: ${state.reason}` : state.kind;
      throw new Problem(
        PROBLEM_CODE.conflict,
        `Cannot open workspace: the release journal is not handed over (${detail}). Run \`alpacawork migrate back\` or restore the release journal.`,
        { state },
      );
    }
  }

  const stagingDir = priorValuesStagingDir(full);
  const stagedTaskIds = listStagedPriorDocTaskIds(full);
  const collisions = scanPriorDocCollisions(full, stagedTaskIds);
  if (collisions.length > 0) {
    throw new Problem(
      PROBLEM_CODE.conflict,
      `Cannot open workspace: ${collisions.length} task(s) already contain migration/0.1-deliverables.md (${collisions.join(', ')})`,
      { collisions },
    );
  }

  const placedPriorDocs: string[] = [];
  for (const taskId of stagedTaskIds) {
    const relPath = `tasks/${taskId}/migration/0.1-deliverables.md`;
    const dest = join(full, relPath);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(stagingDir, `${taskId}.md`), dest);
    placedPriorDocs.push(relPath);
  }

  const openedAt = new Date().toISOString();
  recordMigrationOpenedInDb(full, {
    migrationId: journal?.migrationId ?? marker?.migrationId ?? 'unknown',
    fromVersion: journal?.fromVersion ?? marker?.fromVersion ?? '0.1.15',
    toVersion: journal?.toVersion ?? marker?.toVersion ?? '0.2.0',
    openedAt,
    placedPriorDocs,
  });

  if (journal) {
    writeMigrationJournal(journalPath, {
      ...journal,
      phase: 'opened',
      openedAt,
      updatedAt: openedAt,
      placedPriorDocs,
      lastError: undefined,
    });
  }
  removeVerifyMarker(full);
  return { opened: true, openedAt, placedPriorDocs };
}
