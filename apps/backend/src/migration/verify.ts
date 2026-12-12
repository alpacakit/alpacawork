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
import { readTableCounts, sha256File } from './copy.js';
import { runMigratePlan } from './plan.js';
import { readWorkspaceIdentityRows, resolveMigrationTarget } from './resolve.js';
import { copyManifestPath, migrationReportPath, nextWorkspacePath, priorValuesStagingDir } from './state.js';
import { passthroughDataTransform, RUN_ID_INTEGER_COLUMNS, type CopyManifest, type MigrateDataTransform } from './types.js';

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

const PARITY_TABLES = ['tasks', 'task_log', 'requests', 'runs', 'placements', 'checklist_events', 'automations'] as const;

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

export function verifyBlobs(nextWorkspace: string): { checked: number; failures: string[] } {
  const blobsDir = join(nextWorkspace, '.alpacawork', 'blobs');
  if (!existsSync(blobsDir)) return { checked: 0, failures: [] };
  let checked = 0;
  const failures: string[] = [];
  const stack = [blobsDir];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { stack.push(full); continue; }
      if (!entry.isFile()) continue;
      checked++;
      if (/^[a-f0-9]{64}$/.test(entry.name)) {
        const digest = sha256File(full);
        if (digest !== entry.name) failures.push(`Blob hash mismatch: ${full} (actual ${digest})`);
      }
    }
  }
  return { checked, failures };
}

function readSampleTasksThroughStore(nextWorkspace: string, limit = 50): { sampled: number; failures: string[] } {
  const failures: string[] = [];
  let sampled = 0;
  const store = new ControlStore(nextWorkspace, { busyTimeoutMs: 1_000 }, true);
  try {
    store.read(db => {
      const rows = db.prepare('SELECT id, external_id, title, kind, state FROM tasks ORDER BY number LIMIT ?').all(limit);
      for (const row of rows) {
        const id = String(row.id);
        db.prepare('SELECT field_id, value FROM task_values WHERE task_id = ?').all(id);
        db.prepare('SELECT id, kind, at FROM task_log WHERE task_id = ? ORDER BY ordinal DESC LIMIT 10').all(id);
        db.prepare('SELECT seq, item, kind FROM checklist_events WHERE task_id = ? ORDER BY seq LIMIT 20').all(id);
        sampled++;
      }
    });
  } catch (error) {
    failures.push(`ControlStore read path failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    store.close();
  }
  return { sampled, failures };
}

export async function runMigrateVerify(options: {
  workspace?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  transform?: MigrateDataTransform;
} = {}): Promise<MigrateVerifyResult> {
  const transform = options.transform ?? passthroughDataTransform;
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

  // 2. workspace_identity row preservation & row counts parity against copy-time source counts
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

  // 3. Transform completeness (no failed file copies + pluggable transform.verify)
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

  // 4. Staged prior-value files & blob hashes
  const stagingDir = priorValuesStagingDir(nextWorkspace);
  const stagedFailures: string[] = [];
  for (const taskId of manifest.transformSummary.priorValueFiles) {
    const file = join(stagingDir, `${taskId}.md`);
    if (!existsSync(file) || statSync(file).size === 0) {
      stagedFailures.push(`Missing or empty staged prior-value doc for ${taskId}: ${file}`);
    }
  }
  const blobResult = verifyBlobs(nextWorkspace);
  const filesOk = stagedFailures.length === 0 && blobResult.failures.length === 0;
  checks.push({
    name: 'blobs_and_staged_files',
    ok: filesOk,
    detail: filesOk
      ? `${blobResult.checked} blob(s) hashed, ${manifest.transformSummary.priorValueFiles.length} staged prior-value doc(s) verified`
      : [...stagedFailures, ...blobResult.failures].join('; '),
  });
  failures.push(...stagedFailures, ...blobResult.failures);

  // 5. Sample up to 50 tasks via real ControlStore read path
  const sample = readSampleTasksThroughStore(nextWorkspace, 50);
  const sampleOk = sample.failures.length === 0;
  checks.push({
    name: 'control_store_sample_read',
    ok: sampleOk,
    detail: sampleOk ? `Read ${sample.sampled} task(s) via ControlStore` : sample.failures.join('; '),
  });
  failures.push(...sample.failures);

  // 6. Write migration-report.md
  const plan = runMigratePlan({ workspace, cwd: options.cwd, env: options.env });
  const ok = failures.length === 0;
  const reportFile = migrationReportPath(nextWorkspace);
  const reportLines: string[] = [
    '# Migration Verification Report (0.1.15 -> 0.2.0)',
    '',
    `- Verified at: ${new Date().toISOString()}`,
    `- Result: **${ok ? 'PASS' : 'FAIL'}**`,
    `- Source workspace: \`${workspace}\``,
    `- Staged workspace: \`${nextWorkspace}\``,
    `- Transform hook: \`${manifest.transformId}\` (implemented: ${manifest.transformImplemented})`,
    `- Source DB SHA-256 (at copy): \`${manifest.sourceDbSha256}\``,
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
    '| Table | Source (at copy) | Target |',
    '|---|---|---|',
    ...PARITY_TABLES.map(t => `| ${t} | ${manifest.sourceCounts[t] ?? 0} | ${currentTargetCounts[t] ?? 0} |`),
    '',
    '## Legacy Field Usage (`artifact` / `pr`)',
    '',
    ...(plan.legacyFieldUsage.length
      ? plan.legacyFieldUsage.map(f => `- **${f.location}**: ${f.detail} — ${f.impact}`)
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
    `- Unconverted rows: ${manifest.transformSummary.unconvertedRows.length}`,
    `- Already-missing source links: ${manifest.transformSummary.missingSourceFiles.length}`,
    `- Failed copies: ${manifest.transformSummary.failedCopies.length}`,
  ];

  if (manifest.transformSummary.unconvertedRows.length) {
    reportLines.push('', '### Unconverted Rows', '');
    for (const row of manifest.transformSummary.unconvertedRows) {
      reportLines.push(`- ${row.taskId} (${row.field}): \`${row.raw}\` — ${row.reason}`);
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
