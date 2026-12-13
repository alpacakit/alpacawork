/** Read-only preflight planner for v0.1.15 -> v0.2.0 migration (`alpacawork migrate plan`). */
import { existsSync, readFileSync, readdirSync, realpathSync, statfsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fieldCatalog, fieldDefSchema, RUN_ENDED_STATES, type FieldDef } from '@alpacawork/contract';
import { platform } from '@alpacawork/core';
import {
  classifyWorkspaceEntries,
  detachedReleaseSwitchJournalPath,
  directorySizeBytes,
  entryExists,
  hasTable,
  inspectControlDatabaseVersion,
  isLegacyReleaseJournal,
  nextWorkspacePath,
  oldWorkspacePath,
  readMigrationJournal,
  isMigrationVerifying,
  releaseSwitchJournalPath,
  scanPriorDocCollisions,
  type EntryClassification,
} from './state.js';
import { currentCliVersion, formatBytes, planInstallationTransition, resolveMigrationTarget } from './resolve.js';
import { TERMINAL_PHASES, type Phase } from '../release/journal.js';
import { readUpdateRecord } from '../release/update-record.js';
import { linkTarget } from '../release/layout.js';
import { readSetupSkills } from '../installation/setup-skills.js';
import { estimateMigratedBlobBytes, scanDanglingRunReferences, schemaFieldIds, walkNestedLegacyKeys } from './transform-v020.js';
import type { ControlDbVersionInfo, DanglingRunReference, InstallationTransition, MigrationPhase } from './types.js';

export type UnfinishedRunInfo = {
  id: string;
  taskId: string | null;
  state: string;
  role: string;
  startedAt: string | null;
};

export type LegacyFieldFinding = {
  location: string;
  kind: 'field_def_override' | 'composite_member' | 'project_schema' | 'task_value' | 'nested_task_value' | 'task_value_version';
  fields: string[];
  detail: string;
  impact: string;
};

export type WindowsNameIssue = {
  path: string;
  reason: 'reserved_name' | 'trailing_dot_or_space' | 'case_collision';
  detail: string;
};

export type MigratePlan = {
  ok: boolean;
  workspace: string;
  nextWorkspace: string;
  oldWorkspace: string;
  targetVersion: string;
  db: ControlDbVersionInfo;
  installation: InstallationTransition;
  journalPhase: MigrationPhase | null;
  verifying: boolean;
  /** Release records that would make 0.2.0 reject the workspace or the next deploy; copy and switch refuse on them. */
  releaseRecordsBlockers: string[];
  sizes: {
    dbBytes: number;
    blobBytes: number;
    workspaceBytes: number;
    freeBytes: number;
    requiredFreeBytes: number;
    enoughSpace: boolean;
  };
  sameFilesystemRename: boolean;
  unfinishedRuns: UnfinishedRunInfo[];
  danglingRunReferences: DanglingRunReference[];
  entries: EntryClassification;
  priorDocCollisions: string[];
  windowsNameIssues: WindowsNameIssue[];
  legacyFieldUsage: LegacyFieldFinding[];
  counts: {
    tasks: number;
    runs: number;
    checklistEvents: number;
  };
  estimatedSeconds: {
    copy: number;
    verify: number;
    switchDowntime: number;
  };
  blockers: string[];
  warnings: string[];
};

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const REMOVED_LEGACY_FIELDS = new Set(['artifact', 'pr']);

function scanWindowsNameIssues(workspace: string): WindowsNameIssue[] {
  const issues: WindowsNameIssue[] = [];
  const roots = [
    { dir: workspace, prefix: '', depthLimit: 1 },
    { dir: join(workspace, 'tasks'), prefix: 'tasks', depthLimit: 6 },
  ];
  for (const item of roots) {
    if (!existsSync(item.dir)) continue;
    const queue: Array<{ dir: string; rel: string; depth: number }> = [{ dir: item.dir, rel: item.prefix, depth: 0 }];
    while (queue.length) {
      const { dir, rel, depth } = queue.pop()!;
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      const lowerSeen = new Map<string, string>();
      for (const entry of entries) {
        const name = entry.name;
        const entryRel = rel ? `${rel}/${name}` : name;
        const lower = name.toLowerCase();
        const prior = lowerSeen.get(lower);
        if (prior !== undefined) {
          issues.push({ path: entryRel, reason: 'case_collision', detail: `Collides case-insensitively with ${rel ? `${rel}/${prior}` : prior}` });
        } else {
          lowerSeen.set(lower, name);
        }
        if (WINDOWS_RESERVED.test(name)) {
          issues.push({ path: entryRel, reason: 'reserved_name', detail: `"${name}" is a reserved Windows device name` });
        }
        if (/[. ]$/.test(name)) {
          issues.push({ path: entryRel, reason: 'trailing_dot_or_space', detail: `"${name}" ends with a dot or space (disallowed on Windows)` });
        }
        if (entry.isDirectory() && depth < item.depthLimit && !entry.isSymbolicLink()) {
          queue.push({ dir: join(dir, name), rel: entryRel, depth: depth + 1 });
        }
      }
    }
  }
  return issues;
}

function inspectLegacyFieldUsage(db: DatabaseSync): LegacyFieldFinding[] {
  const findings: LegacyFieldFinding[] = [];
  if (!hasTable(db, 'field_defs') || !hasTable(db, 'project_fields') || !hasTable(db, 'task_values')) return findings;

  const storedDefs: FieldDef[] = [];
  for (const row of db.prepare('SELECT id, definition FROM field_defs ORDER BY id').all()) {
    try {
      const def = fieldDefSchema.parse(JSON.parse(String(row.definition)));
      storedDefs.push(def);
    } catch { /* ignore malformed row; report via raw id if artifact/pr */ }
  }
  const catalog = fieldCatalog(storedDefs);

  // 1. Direct overrides of artifact / pr in field_defs (required, direction, hint).
  for (const def of storedDefs) {
    if (!REMOVED_LEGACY_FIELDS.has(def.id)) continue;
    const parts: string[] = [];
    if (def.required) parts.push('required=true');
    if (def.direction) parts.push('direction=true');
    if (def.hint) parts.push(`hint=${JSON.stringify(def.hint.slice(0, 80))}`);
    findings.push({
      location: `field_defs.${def.id}`,
      kind: 'field_def_override',
      fields: [def.id],
      detail: parts.length ? `Stored override (${parts.join(', ')})` : 'Stored field override',
      impact: def.required
        ? `Field "${def.id}" was required on completion; in 0.2.0 it is removed and replaced by Deliverable entities and checklist verification.`
        : `Field "${def.id}" is removed in 0.2.0; deliverables and PR links live on Deliverable entities.`,
    });
  }

  // 2. Composite schema fields referencing artifact / pr in members (directly or transitively).
  const compositeHolders = new Map<string, Set<string>>();
  for (const def of catalog.values()) {
    if (def.type !== 'schema') continue;
    const visited = new Set<string>();
    const refs = new Set<string>();
    const walk = (id: string) => {
      if (visited.has(id)) return;
      visited.add(id);
      const current = catalog.get(id);
      if (!current) return;
      for (const member of current.members) {
        if (REMOVED_LEGACY_FIELDS.has(member)) refs.add(member);
        walk(member);
      }
    };
    walk(def.id);
    if (refs.size) {
      compositeHolders.set(def.id, refs);
      findings.push({
        location: `field_defs.${def.id}.members`,
        kind: 'composite_member',
        fields: [...refs].sort(),
        detail: `Composite schema field "${def.id}" includes [${[...refs].sort().join(', ')}] in its members tree`,
        impact: `Remove [${[...refs].sort().join(', ')}] from "${def.id}" before or during 0.2.0 migration; those fields no longer exist in 0.2.0.`,
      });
    }
  }

  // 3. Project schemas explicitly naming artifact / pr or a composite field referencing them.
  const projectRows = db.prepare(`
    SELECT t.external_id AS project, f.field_id AS field
    FROM project_fields f
    JOIN tasks t ON t.id = f.project_task_id
    ORDER BY t.number, f.position
  `).all();
  const byProject = new Map<string, Set<string>>();
  for (const row of projectRows) {
    const project = String(row.project);
    const field = String(row.field);
    if (REMOVED_LEGACY_FIELDS.has(field) || compositeHolders.has(field)) {
      let set = byProject.get(project);
      if (!set) { set = new Set(); byProject.set(project, set); }
      set.add(field);
    }
  }
  for (const [project, fields] of byProject) {
    const list = [...fields].sort();
    findings.push({
      location: `project_fields.${project}`,
      kind: 'project_schema',
      fields: list,
      detail: `Project ${project} schema includes [${list.join(', ')}]`,
      impact: `In 0.2.0, [${list.join(', ')}] will be removed from project ${project}'s schema; deliverables are tracked as Deliverable entities instead.`,
    });
  }

  // 4. Stored values in task_values (both top-level artifact/pr and nested JSON inside composite fields).
  const directCounts = db.prepare(`
    SELECT field_id, count(*) AS cnt FROM task_values
    WHERE field_id IN ('artifact', 'pr')
    GROUP BY field_id ORDER BY field_id
  `).all();
  for (const row of directCounts) {
    const field = String(row.field_id);
    const count = Number(row.cnt);
    findings.push({
      location: `task_values.${field}`,
      kind: 'task_value',
      fields: [field],
      detail: `${count} task(s) have a current "${field}" field value`,
      impact: field === 'artifact'
        ? 'Converted to Deliverable entities (source=import) in 0.2.0; unconverted lines stay in deliverable notes.'
        : 'Linked as PR parts on existing task deliverables, or created as standalone PR deliverables in 0.2.0.',
    });
  }

  const schemaFields = schemaFieldIds(db);
  const nestedRows = db.prepare(`
    SELECT t.external_id AS task, v.field_id AS field, v.value AS val
    FROM task_values v
    JOIN tasks t ON t.id = v.task_id
    WHERE v.field_id NOT IN ('artifact', 'pr')
  `).all();
  const nestedMatches = new Map<string, { tasks: number; fields: Set<string> }>();
  for (const row of nestedRows) {
    const fieldId = String(row.field);
    if (!schemaFields.has(fieldId)) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(String(row.val)); } catch { continue; }
    const { extracted } = walkNestedLegacyKeys(parsed, fieldId);
    if (extracted.length > 0) {
      const entry = nestedMatches.get(fieldId) ?? { tasks: 0, fields: new Set() };
      entry.tasks++;
      for (const item of extracted) entry.fields.add(item.field);
      nestedMatches.set(fieldId, entry);
    }
  }
  for (const [field, info] of nestedMatches) {
    const list = [...info.fields].sort();
    findings.push({
      location: `task_values.${field}`,
      kind: 'nested_task_value',
      fields: list,
      detail: `${info.tasks} task(s) contain nested [${list.join(', ')}] key(s) inside composite field "${field}"`,
      impact: `Nested [${list.join(', ')}] entries inside "${field}" will be converted to Deliverable entities (or preserved with reasons in migration/0.1-deliverables.md on open).`,
    });
  }

  // 5. Prior values in task_value_versions for artifact/pr.
  if (hasTable(db, 'task_value_versions')) {
    const prior = db.prepare(`
      SELECT count(DISTINCT task_id) AS tasks, count(*) AS rows
      FROM task_value_versions
      WHERE field_id IN ('artifact', 'pr')
    `).get() as { tasks: number; rows: number } | undefined;
    if (prior && Number(prior.rows) > 0) {
      findings.push({
        location: 'task_value_versions',
        kind: 'task_value_version',
        fields: ['artifact', 'pr'],
        detail: `${prior.rows} historical value version(s) across ${prior.tasks} task(s)`,
        impact: 'Exported to tasks/<id>/migration/0.1-deliverables.md on open; artifact/pr keys are omitted from 0.2.0 task_value_versions.',
      });
    }
  }

  return findings;
}

function sameRealPath(a: string, b: string): boolean {
  try { return realpathSync(a) === realpathSync(b); } catch { return resolve(a) === resolve(b); }
}

/**
 * Single check for the release records that 0.2.0 reads at startup or at the next deploy.
 * Reads raw JSON because the 0.2.0 parser rejects the 0.1.x `control.version` marker.
 * `legacyDigest` is this migration's recorded 0.1.x journal digest (undefined before a switch starts).
 */
export function detectReleaseRecordsBlockers(
  releasesDir: string | null,
  workspace: string,
  targetRelease: string | null,
  legacyDigest: string | null | undefined,
): string[] {
  if (!releasesDir) return [];
  const blockers: string[] = [];
  const journalPath = releaseSwitchJournalPath(releasesDir);
  const locatorPath = join(workspace, '.alpacawork', 'release-location.json');
  const locatorExists = existsSync(locatorPath);
  if (locatorExists) {
    try {
      const locator = JSON.parse(readFileSync(locatorPath, 'utf8')) as { releases?: unknown } | null;
      if (!locator || typeof locator !== 'object' || typeof locator.releases !== 'string') {
        blockers.push(`Workspace release location ${locatorPath} is invalid; finish or remove that release switch before migrating.`);
      } else if (realpathSync(locator.releases) !== realpathSync(releasesDir)) {
        blockers.push(`Workspace release location ${locatorPath} names ${locator.releases}, not the installation releases directory ${releasesDir}; finish or remove that release switch before migrating.`);
      }
    } catch {
      blockers.push(`Workspace release location ${locatorPath} does not resolve to the installation releases directory ${releasesDir}; finish or remove that release switch before migrating.`);
    }
  }
  if (!existsSync(journalPath)) {
    if (locatorExists) {
      blockers.push(`Workspace has a release location at ${locatorPath} but no release switch journal at ${journalPath}; finish or remove that release switch before migrating.`);
    }
  } else {
    let record: { version?: unknown; phase?: unknown; workspace?: unknown; target?: unknown } = {};
    try {
      const parsed = JSON.parse(readFileSync(journalPath, 'utf8')) as unknown;
      if (parsed !== null && typeof parsed === 'object') record = parsed as typeof record;
    } catch { /* An unreadable journal fails closed below. */ }
    if (record.version !== 4) {
      blockers.push(`Existing release switch journal ${journalPath} has version ${String(record.version)} (expected 4); finish or remove that release switch before migrating.`);
    } else {
      const phase = record.phase;
      const journalWorkspace = record.workspace;
      const terminal = typeof phase === 'string' && TERMINAL_PHASES.includes(phase as Phase);
      const sameWorkspace = typeof journalWorkspace === 'string' && resolve(journalWorkspace) === workspace;
      if (!terminal || !sameWorkspace) {
        const detail = `phase ${typeof phase === 'string' ? `"${phase}"` : '(unreadable)'}, workspace ${typeof journalWorkspace === 'string' ? journalWorkspace : '(unreadable)'}`;
        blockers.push(`Existing release switch journal ${journalPath} is not a finished journal for this workspace (${detail}); finish or remove that release switch before migrating.`);
      } else if (phase === 'committed') {
        let current: string | null = null;
        try { current = linkTarget(releasesDir, 'current'); } catch { current = null; }
        const target = record.target;
        if (!current || typeof target !== 'string' || !sameRealPath(current, target)) {
          blockers.push(`Existing release switch journal ${journalPath} is committed but does not select the current release (${typeof target === 'string' ? target : '(unreadable target)'} vs ${current ?? '(none)'}); finish or remove that release switch before migrating.`);
        }
      }
    }
  }

  const detachedPath = detachedReleaseSwitchJournalPath(releasesDir);
  if (entryExists(detachedPath) && !isLegacyReleaseJournal(detachedPath, legacyDigest)) {
    blockers.push(`Unexpected detached release switch journal ${detachedPath}; finish or remove that release switch before migrating.`);
  }

  try {
    if (platform.paths.contains(realpathSync(workspace), realpathSync(releasesDir))) {
      blockers.push(`The releases directory ${releasesDir} is inside the workspace ${workspace}; move it outside the workspace before migrating.`);
    }
  } catch {
    blockers.push(`Cannot resolve the workspace ${workspace} and releases directory ${releasesDir} by real path; inspect them before migrating.`);
  }

  try {
    const state = readUpdateRecord(releasesDir);
    if (state.offer || state.operation) {
      blockers.push(`Leftover update state in ${releasesDir} has a pending offer or operation; finish or clear it before migrating.`);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    blockers.push(`Leftover update state in ${releasesDir} is rejected by the update reader (${detail}); finish or clear it before migrating.`);
  }

  let pendingSetup = false;
  try { pendingSetup = readSetupSkills(releasesDir) !== null; } catch { pendingSetup = true; }
  if (pendingSetup) blockers.push(`A saved setup record in ${releasesDir} must be completed before migrating.`);

  let targetParent: string | null = targetRelease ? dirname(resolve(targetRelease)) : null;
  if (targetRelease) {
    try { targetParent = dirname(realpathSync(targetRelease)); } catch { /* use the resolved parent */ }
  }
  if (!targetParent || !sameRealPath(targetParent, releasesDir)) {
    blockers.push(`The planned target release ${targetRelease ?? '(none)'} is outside the releases directory ${releasesDir}. Run the migration from the packaged release (for example \`alpacawork release build\`, then \`node <release>/bin/backend.mjs migrate ...\`).`);
  }

  return blockers;
}

export function runMigratePlan(options: {
  workspace?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Walk the entire workspace to sum `workspaceBytes` (true for `migrate plan`; false for internal preflight calls). */
  includeWorkspaceSize?: boolean;
  /** Planned target release; switch passes the staged copy manifest's target. */
  targetRelease?: string | null;
} = {}): MigratePlan {
  const target = resolveMigrationTarget(options);
  const workspace = resolve(target.workspace);
  const nextWorkspace = nextWorkspacePath(workspace);
  const oldWorkspace = oldWorkspacePath(workspace);
  const targetVersion = currentCliVersion();
  const includeWorkspaceSize = options.includeWorkspaceSize !== false;
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (!existsSync(workspace)) {
    blockers.push(`Workspace directory does not exist: ${workspace}`);
  }

  const dbInfo = inspectControlDatabaseVersion(workspace);
  if (dbInfo.kind === '0.1.older') {
    blockers.push(`${dbInfo.message} Run normal update to 0.1.15 first, then re-run migrate plan.`);
  } else if (dbInfo.kind === '0.2.0_or_newer') {
    blockers.push(`${dbInfo.message}. No 0.1.15 -> 0.2.0 migration is needed.`);
  } else if (dbInfo.kind !== '0.1.15') {
    blockers.push(dbInfo.message);
  }

  const journal = readMigrationJournal(workspace);
  const verifying = existsSync(workspace) ? isMigrationVerifying(workspace) : false;
  const installation = planInstallationTransition(target, options.targetRelease);
  const releaseRecordsBlockers = detectReleaseRecordsBlockers(
    target.releasesDir,
    workspace,
    installation.afterRelease,
    journal?.legacyReleaseJournalSha256,
  );
  blockers.push(...releaseRecordsBlockers);

  const dbFile = join(workspace, '.alpacawork', 'alpacawork.sqlite');
  let dbBytes = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    const file = dbFile + suffix;
    if (existsSync(file)) dbBytes += statSync(file).size;
  }
  const workspaceBytes = includeWorkspaceSize && existsSync(workspace) ? directorySizeBytes(workspace) : 0;

  let freeBytes = 0;
  const parentDir = dirname(workspace);
  if (existsSync(parentDir)) {
    const fsStats = statfsSync(parentDir);
    freeBytes = Number(fsStats.bavail) * Number(fsStats.bsize);
  }

  let sameFilesystemRename = false;
  if (existsSync(workspace) && existsSync(parentDir)) {
    try {
      const wsStat = statSync(workspace);
      const parentStat = statSync(parentDir);
      sameFilesystemRename = wsStat.dev === parentStat.dev;
      if (!sameFilesystemRename) {
        blockers.push(`Workspace ${workspace} is on a different filesystem/mount than its parent ${parentDir}; atomic directory rename is not possible.`);
      }
    } catch {
      sameFilesystemRename = false;
    }
  }

  const entries = classifyWorkspaceEntries(workspace);
  const priorDocCollisions = scanPriorDocCollisions(workspace);
  if (priorDocCollisions.length) {
    blockers.push(`Existing file(s) collide with migration/0.1-deliverables.md: ${priorDocCollisions.join(', ')}`);
  }

  const windowsNameIssues = includeWorkspaceSize ? scanWindowsNameIssues(workspace) : [];
  if (windowsNameIssues.length) {
    warnings.push(`${windowsNameIssues.length} Windows filename compatibility issue(s) found.`);
  }

  let unfinishedRuns: UnfinishedRunInfo[] = [];
  let danglingRunReferences: DanglingRunReference[] = [];
  let legacyFieldUsage: LegacyFieldFinding[] = [];
  let blobBytes = 0;
  const counts = { tasks: 0, runs: 0, checklistEvents: 0 };

  if (existsSync(dbFile) && (dbInfo.kind === '0.1.15' || dbInfo.kind === '0.1.older')) {
    const db = new DatabaseSync(dbFile, { readOnly: true, timeout: 1000 });
    try {
      if (hasTable(db, 'runs')) {
        const placeholders = RUN_ENDED_STATES.map(() => '?').join(',');
        unfinishedRuns = db.prepare(`
          SELECT id, task_id, state, json_extract(record, '$.role') AS role, json_extract(record, '$.startedAt') AS started_at
          FROM runs
          WHERE state IS NULL OR state NOT IN (${placeholders})
          ORDER BY id
        `).all(...RUN_ENDED_STATES).map(row => ({
          id: `R${row.id}`,
          taskId: row.task_id === null ? null : String(row.task_id),
          state: row.state === null ? 'unknown' : String(row.state),
          role: row.role === null ? 'unknown' : String(row.role),
          startedAt: row.started_at === null ? null : String(row.started_at),
        }));
        counts.runs = Number(db.prepare('SELECT count(*) AS n FROM runs').get()!.n);
      }
      if (hasTable(db, 'tasks')) counts.tasks = Number(db.prepare('SELECT count(*) AS n FROM tasks').get()!.n);
      if (hasTable(db, 'checklist_events')) counts.checklistEvents = Number(db.prepare('SELECT count(*) AS n FROM checklist_events').get()!.n);
      legacyFieldUsage = inspectLegacyFieldUsage(db);
      danglingRunReferences = scanDanglingRunReferences(db);
      blobBytes = estimateMigratedBlobBytes(db, workspace);
    } finally {
      db.close();
    }
  }

  // Enough space for copied DB, transformed DB, copied blob files, staging docs, and SQLite temporary space.
  const requiredFreeBytes = Math.max(64 * 1024 * 1024, Math.ceil(dbBytes * 2.5 + blobBytes * 1.1));
  const enoughSpace = freeBytes >= requiredFreeBytes;
  if (!enoughSpace) {
    blockers.push(`Insufficient free disk space in ${parentDir}: ${formatBytes(freeBytes)} free, at least ${formatBytes(requiredFreeBytes)} required.`);
  }

  for (const ref of danglingRunReferences) {
    const sampleText = ref.samples.slice(0, 5).map(s => `${s.rowId}=${s.rawValue}`).join(', ');
    blockers.push(
      `Dangling Run ID reference in ${ref.table}.${ref.column}: ${ref.count} row(s) reference missing or invalid Run IDs (${sampleText}${ref.count > 5 ? ', ...' : ''}). Fix or remove these rows before running migrate copy.`,
    );
  }

  if (unfinishedRuns.length) {
    warnings.push(`${unfinishedRuns.length} unfinished Run(s) present; switch will wait for them to finish before stopping the old server.`);
  }
  if (entries.root.unknown.length || entries.data.unknown.length) {
    warnings.push(`Unknown workspace entries will be moved by rename: ${[
      ...entries.root.unknown,
      ...entries.data.unknown.map(n => `.alpacawork/${n}`),
    ].join(', ')}`);
  }

  // Rough conservative estimate based on DB + blob copy size (10 MiB/s copy + transform + verify).
  const copyMiB = (dbBytes + blobBytes) / (1024 * 1024);
  const copySec = Math.max(5, Math.ceil(copyMiB / 10 + counts.tasks * 0.02));
  const verifySec = Math.max(3, Math.ceil(copyMiB / 20 + Math.min(50, counts.tasks) * 0.05));
  const switchDowntimeSec = Math.max(5, Math.ceil((dbBytes / (1024 * 1024)) / 10 * 0.6 + 5));

  return {
    ok: blockers.length === 0,
    workspace,
    nextWorkspace,
    oldWorkspace,
    targetVersion,
    db: dbInfo,
    installation,
    journalPhase: journal?.phase ?? null,
    verifying,
    releaseRecordsBlockers,
    sizes: {
      dbBytes,
      blobBytes,
      workspaceBytes,
      freeBytes,
      requiredFreeBytes,
      enoughSpace,
    },
    sameFilesystemRename,
    unfinishedRuns,
    danglingRunReferences,
    entries,
    priorDocCollisions,
    windowsNameIssues,
    legacyFieldUsage,
    counts,
    estimatedSeconds: {
      copy: copySec,
      verify: verifySec,
      switchDowntime: switchDowntimeSec,
    },
    blockers,
    warnings,
  };
}

export function formatMigratePlan(plan: MigratePlan): string {
  const lines: string[] = [
    `Migration plan (0.1.15 -> ${plan.targetVersion})`,
    `  Workspace:       ${plan.workspace}`,
    `  Staging folder:  ${plan.nextWorkspace}`,
    `  Backup folder:   ${plan.oldWorkspace}`,
    `  Database schema: ${plan.db.kind} (${plan.db.message})`,
    `  Database size:   ${formatBytes(plan.sizes.dbBytes)} (blobs to copy: ${formatBytes(plan.sizes.blobBytes)}, workspace total: ${formatBytes(plan.sizes.workspaceBytes)})`,
    `  Disk free:       ${formatBytes(plan.sizes.freeBytes)} (required: >= ${formatBytes(plan.sizes.requiredFreeBytes)}, ${plan.sizes.enoughSpace ? 'OK' : 'INSUFFICIENT'})`,
    `  Rename feasible: ${plan.sameFilesystemRename ? 'yes (same filesystem)' : 'NO'}`,
    `  Unfinished Runs: ${plan.unfinishedRuns.length}${plan.unfinishedRuns.length ? ` (${plan.unfinishedRuns.map(r => `${r.id}:${r.state}`).join(', ')})` : ''}`,
    `  Estimated time:  copy ~${plan.estimatedSeconds.copy}s, verify ~${plan.estimatedSeconds.verify}s, switch downtime ~${plan.estimatedSeconds.switchDowntime}s`,
    '',
    'Entries moved by rename (rule: everything not in the recreated list):',
    `  Root:        ${plan.entries.root.moved.join(', ') || '(none)'}`,
    `  .alpacawork: ${plan.entries.data.moved.join(', ') || '(none)'}`,
    `  Unknown (moved by rename): ${[
      ...plan.entries.root.unknown,
      ...plan.entries.data.unknown.map(n => `.alpacawork/${n}`),
    ].join(', ') || '(none)'}`,
    `  host.sqlite: ${plan.entries.hostSqliteDecision}`,
    '',
    'Entries recreated (not moved from old workspace):',
    `  Root:        ${plan.entries.root.recreated.join(', ') || '(none)'}`,
    `  .alpacawork: ${plan.entries.data.recreated.join(', ') || '(none)'}`,
    '',
    'Installation record and service transition:',
    `  Record path:       ${plan.installation.recordPath}`,
    `  workspaceIdentity: ${plan.installation.workspaceIdentity ?? '(none)'} (preserved unchanged)`,
    `  Release pointer:   ${plan.installation.beforeRelease ?? '(unmanaged)'} -> ${plan.installation.afterRelease ?? '(unmanaged)'}`,
    ...(plan.installation.before && plan.installation.after
      ? [
          `  releases:          ${plan.installation.before.releases ?? '(none)'} -> ${plan.installation.after.releases ?? '(none)'}`,
          `  workspace:         ${plan.installation.before.workspace} -> ${plan.installation.after.workspace}`,
          `  nodeExecutable:    ${plan.installation.before.nodeExecutable} -> ${plan.installation.after.nodeExecutable}`,
          `  service (before):  ${plan.installation.before.service ? `${plan.installation.before.service.name} (port ${plan.installation.before.service.port}${plan.installation.before.service.publicHost ? `, publicHost ${plan.installation.before.service.publicHost}` : ''}${plan.installation.before.service.mcp ? ', mcp' : ''})` : '(none)'}`,
          `  service (after):   ${plan.installation.after.service ? `${plan.installation.after.service.name} (port ${plan.installation.after.service.port}${plan.installation.after.service.publicHost ? `, publicHost ${plan.installation.after.service.publicHost}` : ''}${plan.installation.after.service.mcp ? ', mcp' : ''})` : '(none)'}`,
          ...(plan.installation.serviceBefore || plan.installation.serviceAfter
            ? [
                `  service exec:      ${plan.installation.serviceBefore?.executable ?? '(none)'} -> ${plan.installation.serviceAfter?.executable ?? '(none)'}`,
                `  service args:      ${plan.installation.serviceAfter ? plan.installation.serviceAfter.args.join(' ') : '(none)'}`,
              ]
            : []),
        ]
      : ['  Installation record: not registered for this workspace (will not be modified)']),
  ];

  if (plan.legacyFieldUsage.length) {
    lines.push('', 'Legacy artifact/pr field usage:');
    for (const item of plan.legacyFieldUsage) {
      lines.push(`  - [${item.location}] ${item.detail}`);
      lines.push(`    Impact: ${item.impact}`);
    }
  } else {
    lines.push('', 'Legacy artifact/pr field usage: none');
  }

  if (plan.danglingRunReferences.length) {
    lines.push('', 'Dangling Run ID references (missing from runs table — must resolve before copy):');
    for (const ref of plan.danglingRunReferences) {
      const sampleText = ref.samples.slice(0, 10).map(s => `${s.rowId}=${s.rawValue}`).join(', ');
      lines.push(`  - ${ref.table}.${ref.column}: ${ref.count} row(s) (${sampleText}${ref.count > 10 ? ', ...' : ''})`);
    }
  }

  if (plan.priorDocCollisions.length) {
    lines.push('', 'Collisions with tasks/<id>/migration/0.1-deliverables.md:');
    for (const path of plan.priorDocCollisions) lines.push(`  - ${path}`);
  }

  if (plan.windowsNameIssues.length) {
    lines.push('', 'Windows filename compatibility warnings:');
    for (const issue of plan.windowsNameIssues.slice(0, 20)) {
      lines.push(`  - ${issue.path} (${issue.reason}): ${issue.detail}`);
    }
    if (plan.windowsNameIssues.length > 20) lines.push(`  ... and ${plan.windowsNameIssues.length - 20} more`);
  }

  if (plan.warnings.length) {
    lines.push('', 'Warnings:');
    for (const warning of plan.warnings) lines.push(`  - ${warning}`);
  }

  if (plan.blockers.length) {
    lines.push('', 'Blockers (must resolve before migrate copy/switch):');
    for (const blocker of plan.blockers) lines.push(`  - ${blocker}`);
  } else {
    lines.push('', 'Status: ready for `migrate copy`.');
  }

  return lines.join('\n');
}
