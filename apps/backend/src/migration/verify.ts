/**
 * Verification of the staged 0.2.0 copy (`alpacawork migrate verify`).
 * Checks row-count parity, transform completeness, blob/file hashes, SQLite integrity & foreign keys,
 * reads up to 50 tasks via the real ControlStore read path, and writes migration-report.md.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { ControlStore } from '@alpacawork/db';
import { platform, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { readTableCounts } from './copy.js';
import { runMigratePlan, type LegacyFieldFinding } from './plan.js';
import { readWorkspaceIdentityRows, resolveMigrationTarget } from './resolve.js';
import { copyManifestPath, migrationReportPath, nextWorkspacePath, priorValuesStagingDir, sha256FileStream } from './state.js';
import { v020DataTransform } from './transform-v020.js';
import { PARITY_TABLES, RUN_ID_INTEGER_COLUMNS, type CopyManifest, type MigrateDataTransform } from './types.js';

export type VerifyCheckResult = {
  name: string;
  ok: boolean;
  detail: string;
};

export type MigrateVerifyResult = {
  ok: boolean;
  workspace: string;
  nextWorkspace: string;
  reportPath: string;
  checks: VerifyCheckResult[];
  failures: string[];
  tasksSampled: number;
  manifest: CopyManifest;
};

export function verifyWorkspaceIdentityRows(sourceDbPath: string, targetDbPath: string): { ok: boolean; detail: string } {
  const sourceRows = readWorkspaceIdentityRows(sourceDbPath);
  const targetRows = readWorkspaceIdentityRows(targetDbPath);
  if (sourceRows.length === 0) {
    return { ok: false, detail: 'Source database has no workspace_identity row' };
  }
  if (!isDeepStrictEqual(sourceRows, targetRows)) {
    return { ok: false, detail: `workspace_identity row mismatch (source=${JSON.stringify(sourceRows)}, target=${JSON.stringify(targetRows)})` };
  }
  return { ok: true, detail: `preserved unchanged (${targetRows.length} row)` };
}

/**
 * Single-pass streaming blob verification: hashes each blob file on disk once and verifies both
 * DB `blobs` table completeness (every recorded digest exists with matching bytes & SHA-256)
 * and disk integrity (no corrupted content-addressed blob files).
 */
export function verifyBlobs(nextWorkspace: string, targetDbPath?: string): { checked: number; failures: string[] } {
  const failures: string[] = [];
  const checkedPaths = new Set<string>();
  let checked = 0;

  if (targetDbPath && existsSync(targetDbPath)) {
    const db = new DatabaseSync(targetDbPath, { readOnly: true, timeout: 2_000 });
    try {
      const hasBlobs = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='blobs'").get();
      if (hasBlobs) {
        for (const row of db.prepare('SELECT digest, bytes FROM blobs').all()) {
          const digest = String(row.digest);
          const expectedBytes = Number(row.bytes);
          const blobPath = join(nextWorkspace, '.alpacawork', 'blobs', digest.slice(0, 2), digest);
          if (!existsSync(blobPath)) {
            failures.push(`Blob file missing on disk for digest ${digest}: ${blobPath}`);
            continue;
          }
          checkedPaths.add(resolve(blobPath));
          checked++;
          const actual = sha256FileStream(blobPath);
          if (actual.bytes !== expectedBytes || actual.digest !== digest) {
            failures.push(`Blob content/size mismatch for digest ${digest} at ${blobPath} (expected ${expectedBytes}B, got ${actual.bytes}B / ${actual.digest})`);
          }
        }
      }
    } finally {
      db.close();
    }
  }

  const blobsDir = join(nextWorkspace, '.alpacawork', 'blobs');
  if (existsSync(blobsDir)) {
    const stack = [blobsDir];
    while (stack.length) {
      const dir = stack.pop()!;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) { stack.push(full); continue; }
        if (!entry.isFile()) continue;
        if (checkedPaths.has(resolve(full))) continue;
        checked++;
        if (/^[a-f0-9]{64}$/.test(entry.name)) {
          const actual = sha256FileStream(full);
          if (actual.digest !== entry.name) failures.push(`Blob hash mismatch: ${full} (actual ${actual.digest})`);
        }
      }
    }
  }
  return { checked, failures };
}

function readSampleTasksFromDb(db: DatabaseSync, limit: number): number {
  let sampled = 0;
  const hasDeliverables = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='deliverables'").get();
  const rows = db.prepare('SELECT id, external_id, title, kind, state FROM tasks ORDER BY number LIMIT ?').all(limit);
  for (const row of rows) {
    const id = String(row.id);
    db.prepare('SELECT field_id, value FROM task_values WHERE task_id = ?').all(id);
    db.prepare('SELECT id, kind, at FROM task_log WHERE task_id = ? ORDER BY ordinal DESC LIMIT 10').all(id);
    db.prepare('SELECT seq, item, kind, run_id FROM checklist_events WHERE task_id = ? ORDER BY seq LIMIT 20').all(id);
    if (hasDeliverables) {
      const deliverables = db.prepare('SELECT id, name, note, for_item, created_at FROM deliverables WHERE task_id = ? ORDER BY id').all(id);
      for (const deliv of deliverables) {
        const versions = db.prepare('SELECT id, number, source, run_id, change FROM deliverable_versions WHERE deliverable_id = ? ORDER BY number').all(Number(deliv.id));
        for (const ver of versions) {
          db.prepare(`
            SELECT vp.label, vp.role, vp.ordinal, dp.kind, dp.blob, dp.path, dp.ref, dp.repo
            FROM version_parts vp
            JOIN deliverable_parts dp ON dp.id = vp.part_id
            WHERE vp.version_id = ?
            ORDER BY vp.ordinal
          `).all(Number(ver.id));
        }
      }
    }
    sampled++;
  }
  return sampled;
}

function readSampleTasksThroughStore(
  nextWorkspace: string,
  limit = 50,
): { sampled: number; failures: string[] } {
  const failures: string[] = [];
  let sampled = 0;
  const store = new ControlStore(nextWorkspace, { busyTimeoutMs: 1_000 }, true);
  try {
    store.read(db => {
      sampled = readSampleTasksFromDb(db, limit);
    });
  } catch (error) {
    failures.push(`ControlStore read path failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    store.close();
  }
  return { sampled, failures };
}

/**
 * Single authoritative Owner for verifying a staged v0.2.0 copy and writing `migration-report.md`.
 * Called by BOTH `alpacawork migrate verify` AND the final stopped-DB verification in `alpacawork migrate switch`
 * so the traceability report always survives the final rebuild and cutover.
 */
export async function verifyStagedCopyAndWriteReport(options: {
  workspace: string;
  nextWorkspace: string;
  manifest: CopyManifest;
  transform: MigrateDataTransform;
  legacyFieldUsage?: readonly LegacyFieldFinding[];
}): Promise<MigrateVerifyResult> {
  const workspace = resolve(options.workspace);
  const nextWorkspace = resolve(options.nextWorkspace);
  const { manifest, transform } = options;
  const sourceDbPath = join(workspace, '.alpacawork', 'alpacawork.sqlite');
  const targetDbPath = join(nextWorkspace, '.alpacawork', 'alpacawork.sqlite');

  if (!existsSync(targetDbPath)) {
    throw new Problem(PROBLEM_CODE.notFound, `Copied database missing at ${targetDbPath}`);
  }

  const checks: VerifyCheckResult[] = [];
  const failures: string[] = [];

  // 1. SQLite integrity_check & foreign_key_check
  const db = new DatabaseSync(targetDbPath, { readOnly: true, timeout: 2_000 });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all().map(row => String(row.integrity_check));
    const integrityOk = integrity.length === 1 && integrity[0] === 'ok';
    checks.push({
      name: 'sqlite_integrity_check',
      ok: integrityOk,
      detail: integrityOk ? 'ok' : integrity.join('; '),
    });
    if (!integrityOk) failures.push(`PRAGMA integrity_check failed: ${integrity.join('; ')}`);

    const fkRows = db.prepare('PRAGMA foreign_key_check').all();
    const fkOk = fkRows.length === 0;
    checks.push({
      name: 'sqlite_foreign_key_check',
      ok: fkOk,
      detail: fkOk ? '0 violations' : `${fkRows.length} violation(s)`,
    });
    if (!fkOk) failures.push(`PRAGMA foreign_key_check found ${fkRows.length} violation(s)`);
  } finally {
    db.close();
  }

  // 2. workspace_identity row preservation & row counts parity against backup-time source counts
  const identityCheck = verifyWorkspaceIdentityRows(sourceDbPath, targetDbPath);
  checks.push({
    name: 'workspace_identity',
    ok: identityCheck.ok,
    detail: identityCheck.detail,
  });
  if (!identityCheck.ok) failures.push(identityCheck.detail);

  const currentTargetCounts = readTableCounts(targetDbPath);
  const countMismatches: string[] = [];
  for (const table of PARITY_TABLES) {
    const expected = manifest.sourceCounts[table] ?? 0;
    const actual = currentTargetCounts[table] ?? 0;
    if (actual !== expected) countMismatches.push(`${table}: expected ${expected}, got ${actual}`);
  }
  const countsOk = countMismatches.length === 0;
  checks.push({
    name: 'row_count_parity',
    ok: countsOk,
    detail: countsOk
      ? PARITY_TABLES.map(t => `${t}=${currentTargetCounts[t] ?? 0}`).join(', ')
      : countMismatches.join('; '),
  });
  if (!countsOk) failures.push(`Row count mismatch: ${countMismatches.join('; ')}`);

  // 3. Transform completeness (no failed file copies + transform.verify)
  const failedCopies = manifest.transformSummary.failedCopies;
  const copyFailuresOk = failedCopies.length === 0;
  checks.push({
    name: 'transform_file_copies',
    ok: copyFailuresOk,
    detail: copyFailuresOk
      ? `0 failed copies (${manifest.transformSummary.missingSourceFiles.length} already-missing source link(s), ${manifest.transformSummary.unconvertedRows.length} unconverted row(s))`
      : `${failedCopies.length} file(s) failed to copy`,
  });
  if (!copyFailuresOk) {
    for (const item of failedCopies) failures.push(`Failed copy for ${item.taskId} (${item.path}): ${item.error}`);
  }

  if (transform.verify) {
    const hookResult = await transform.verify({
      sourceDbPath,
      targetDbPath,
      sourceWorkspace: workspace,
      targetWorkspace: nextWorkspace,
      summary: manifest.transformSummary,
    });
    checks.push({
      name: `transform_verify:${transform.id}`,
      ok: hookResult.ok,
      detail: hookResult.ok ? 'ok' : hookResult.failures.join('; '),
    });
    if (!hookResult.ok) failures.push(...hookResult.failures);
  }

  // 4. Staged prior-value files & single-pass streaming blob hashes
  const stagingDir = priorValuesStagingDir(nextWorkspace);
  const stagedFailures: string[] = [];
  for (const taskId of manifest.transformSummary.priorValueFiles) {
    const file = join(stagingDir, `${taskId}.md`);
    if (!existsSync(file) || statSync(file).size === 0) {
      stagedFailures.push(`Missing or empty staged prior-value doc for ${taskId}: ${file}`);
    }
  }
  const blobResult = verifyBlobs(nextWorkspace, targetDbPath);
  const filesOk = stagedFailures.length === 0 && blobResult.failures.length === 0;
  checks.push({
    name: 'blobs_and_staged_files',
    ok: filesOk,
    detail: filesOk
      ? `${blobResult.checked} blob(s) hashed, ${manifest.transformSummary.priorValueFiles.length} staged prior-value doc(s) verified`
      : [...stagedFailures, ...blobResult.failures].join('; '),
  });
  failures.push(...stagedFailures, ...blobResult.failures);

  // 5. Sample up to 50 tasks (and their migrated deliverables) through the real v0.2.0 ControlStore
  const sample = readSampleTasksThroughStore(nextWorkspace, 50);
  const sampleOk = sample.failures.length === 0;
  checks.push({
    name: 'control_store_sample_read',
    ok: sampleOk,
    detail: sampleOk ? `Read ${sample.sampled} task(s) via ControlStore` : sample.failures.join('; '),
  });
  failures.push(...sample.failures);

  // 6. Write migration-report.md
  const legacyFieldUsage = options.legacyFieldUsage ?? [];
  const ok = failures.length === 0;
  const reportFile = migrationReportPath(nextWorkspace);
  const reportLines: string[] = [
    '# Migration Verification Report (0.1.15 -> 0.2.0)',
    '',
    `- Verified at: ${new Date().toISOString()}`,
    `- Result: **${ok ? 'PASS' : 'FAIL'}**`,
    `- Source workspace: \`${workspace}\``,
    `- Staged workspace: \`${nextWorkspace}\``,
    `- Transform: \`${manifest.transformId}\``,
    `- Source DB SHA-256 (backup snapshot): \`${manifest.sourceDbSha256}\``,
    `- Target DB SHA-256: \`${manifest.targetDbSha256}\``,
    '',
    '## Checks',
    '',
    '| Check | Result | Detail |',
    '|---|---|---|',
    ...checks.map(c => `| ${c.name} | ${c.ok ? 'PASS' : 'FAIL'} | ${c.detail.replace(/\|/g, '\\|')} |`),
    '',
    '## Table Counts',
    '',
    '| Table | Source (backup snapshot) | Target |',
    '|---|---|---|',
    ...PARITY_TABLES.map(t => `| ${t} | ${manifest.sourceCounts[t] ?? 0} | ${currentTargetCounts[t] ?? 0} |`),
    '',
    '## Legacy Field Usage (`artifact` / `pr`)',
    '',
    ...(legacyFieldUsage.length
      ? legacyFieldUsage.map(f => `- **${f.location}**: ${f.detail} — ${f.impact}`)
      : ['- None found.']),
    '',
    '## Transform Summary',
    '',
    `- Deliverables created: ${manifest.transformSummary.deliverablesCreated}`,
    `- Versions created: ${manifest.transformSummary.versionsCreated}`,
    `- Parts created: ${manifest.transformSummary.partsCreated}`,
    `- Prior-value documents staged: ${manifest.transformSummary.priorValueFiles.length}`,
    `- Checklist events updated: ${manifest.transformSummary.checklistEventsUpdated}`,
    `- Run ID integer columns converted: ${RUN_ID_INTEGER_COLUMNS.map(col => `${col}=${manifest.transformSummary.runIdColumnsConverted?.[col] ?? 0}`).join(', ')}`,
    `- Intentionally dropped columns: ${(manifest.transformSummary.droppedColumns ?? []).length}`,
    `- Unconverted rows: ${manifest.transformSummary.unconvertedRows.length}`,
    `- Already-missing source links: ${manifest.transformSummary.missingSourceFiles.length}`,
    `- Failed copies: ${manifest.transformSummary.failedCopies.length}`,
  ];

  const escCell = (text: string) => text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const droppedColumns = manifest.transformSummary.droppedColumns ?? [];
  if (droppedColumns.length) {
    reportLines.push(
      '',
      '### Intentionally Dropped Columns',
      '',
      '| Table | Column | Reason |',
      '|---|---|---|',
      ...droppedColumns.map(c => `| ${escCell(c.table)} | ${escCell(c.column)} | ${escCell(c.reason)} |`),
    );
  }
  const mappings = manifest.transformSummary.deliverableMappings ?? [];
  if (mappings.length) {
    reportLines.push(
      '',
      '### Deliverable Mappings (Traceability)',
      '',
      '| Task | Field | Outcome | Deliverable | Parts | Source Line | Note |',
      '|---|---|---|---|---|---|---|',
      ...mappings.map(m =>
        `| ${escCell(m.taskId)} | ${m.field} | ${m.outcome} | ${m.deliverableId ?? '—'} | ${escCell(m.parts.join(', ') || '—')} | \`${escCell(m.raw)}\` | ${escCell(m.note)} |`,
      ),
    );
  }
  if (manifest.transformSummary.priorValueFiles.length) {
    reportLines.push(
      '',
      '### Staged Prior-Value Documents',
      '',
      '| Task | Staged File | Placed on Open |',
      '|---|---|---|',
      ...manifest.transformSummary.priorValueFiles.map(taskId =>
        `| ${taskId} | \`.alpacawork/migration/0.1-deliverables/${taskId}.md\` | \`tasks/${taskId}/migration/0.1-deliverables.md\` |`,
      ),
    );
  }
  if (manifest.transformSummary.schemaChanges.length) {
    reportLines.push('', '### Schema Field Changes', '');
    for (const change of manifest.transformSummary.schemaChanges) {
      reportLines.push(`- **${change.scope}** (removed: ${change.removedFields.join(', ')}): ${change.note}`);
    }
  }
  if (manifest.transformSummary.unconvertedRows.length) {
    reportLines.push('', '### Unconverted Rows', '');
    for (const row of manifest.transformSummary.unconvertedRows) {
      reportLines.push(`- ${row.taskId} (${row.field}): \`${row.raw}\` — ${row.reason}`);
    }
  }
  if (manifest.transformSummary.missingSourceFiles.length) {
    reportLines.push('', '### Already-Missing Source Files', '');
    for (const item of manifest.transformSummary.missingSourceFiles) {
      reportLines.push(`- ${item.taskId}: \`${item.path}\` (from \`${item.raw}\`)`);
    }
  }
  if (manifest.transformSummary.failedCopies.length) {
    reportLines.push('', '### Failed File Copies', '');
    for (const item of manifest.transformSummary.failedCopies) {
      reportLines.push(`- ${item.taskId}: \`${item.path}\` — ${item.error}`);
    }
  }
  if (failures.length) {
    reportLines.push('', '## Failures', '');
    for (const failure of failures) reportLines.push(`- ${failure}`);
  }

  platform.files.writePrivate(reportFile, reportLines.join('\n') + '\n');

  return {
    ok,
    workspace,
    nextWorkspace,
    reportPath: reportFile,
    checks,
    failures,
    tasksSampled: sample.sampled,
    manifest,
  };
}

export async function runMigrateVerify(options: {
  workspace?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  transform?: MigrateDataTransform;
} = {}): Promise<MigrateVerifyResult> {
  const transform = options.transform ?? v020DataTransform;
  const resolved = resolveMigrationTarget(options);
  const workspace = resolve(resolved.workspace);
  const nextWorkspace = nextWorkspacePath(workspace);
  const manifestFile = copyManifestPath(nextWorkspace);

  if (!existsSync(nextWorkspace) || !existsSync(manifestFile)) {
    throw new Problem(
      PROBLEM_CODE.notFound,
      `No staged migration copy found at ${nextWorkspace}. Run \`alpacawork migrate copy\` first.`,
    );
  }

  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as CopyManifest;
  const plan = runMigratePlan({ workspace, cwd: options.cwd, env: options.env, includeWorkspaceSize: false });
  return verifyStagedCopyAndWriteReport({
    workspace,
    nextWorkspace,
    manifest,
    transform,
    legacyFieldUsage: plan.legacyFieldUsage,
  });
}
