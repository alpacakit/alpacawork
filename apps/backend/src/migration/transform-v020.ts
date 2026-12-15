/**
 * Single authoritative Owner for transforming a backed-up v0.1.15 control database into the
 * v0.2.0 schema (deliverable entities, content-addressed blobs, integer Run IDs, `excluded`
 * checklist events, removed `artifact`/`pr` fields, and staged prior-value documents).
 *
 * Operates strictly inside the migration tool: never used by the v0.2.0 runtime server.
 */
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, join, posix, relative, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrateDatabase, packagedMigrationFiles } from '@alpacawork/db';
import { fieldCatalog, fieldDefSchema, type FieldDef } from '@alpacawork/contract';
import { inlineLinks } from '@alpacawork/contract/report-media';
import { platform, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { copyFileStreamingWithSha256, hasTable, sha256FileStream } from './state.js';
import {
  emptyTransformSummary,
  RUN_ID_INTEGER_COLUMNS,
  type DanglingRunReference,
  type DeliverableMapping,
  type MigrateDataTransform,
  type RunIdIntegerColumn,
  type TransformContext,
  type TransformSummary,
  type TransformVerifyContext,
} from './types.js';
import { loadV020BaselineSchema, recordV020MigrationHistory } from './v020-schema.js';

const REMOVED_LEGACY_FIELDS = new Set(['artifact', 'pr']);
const SKIPPED_DERIVED_TABLES = new Set(['__drizzle_migrations', 'analysis_run_skills']);
/** Legacy 0.1.x-only migration evidence tables retired in v0.2.0 (progress lives in the tool's own journal). */
const SKIPPED_RETIRED_TABLES = new Set(['control_migration_sources', 'control_migration_evidence']);

const DELIVERABLE_TABLES = [
  'deliverables',
  'deliverable_versions',
  'blobs',
  'deliverable_parts',
  'version_parts',
  'verdict_versions',
  'version_addresses',
  'deliverable_checks',
] as const;

const FORBIDDEN_LABEL_CHARS = /[\s()<>[\]#@=:,]+/g;

const GITHUB_PR_RE = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?:\/.*|\?.*|#.*)?$/i;
const GITLAB_MR_RE = /^(https?:\/\/[^/\s]+\/.+?)\/-\/merge_requests\/([1-9]\d*)(?:\/.*|\?.*|#.*)?$/i;
const GITHUB_COMMIT_RE = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/commit\/([0-9a-f]{40})(?:\/.*|\?.*|#.*)?$/i;
const GITLAB_COMMIT_RE = /^(https?:\/\/[^/\s]+\/.+?)\/-\/commit\/([0-9a-f]{40})(?:\/.*|\?.*|#.*)?$/i;
const HTTP_URL_RE = /^https?:\/\/\S+$/i;
const BARE_URL_SCAN_RE = /https?:\/\/[^\s<>)\]]+/gi;

type RawRef = {
  target: string;
  label: string | null;
};

type ParsedPrRef = {
  kind: 'pr';
  url: string;
  number: string;
};

type ParsedCommitRef = {
  kind: 'commit';
  sha: string;
  repo: string;
};

type ParsedUrlRef = {
  kind: 'url';
  url: string;
};

type ParsedFileRef = {
  kind: 'file';
  rawTarget: string;
  label: string | null;
};

type ClassifiedRef = (ParsedPrRef | ParsedCommitRef | ParsedUrlRef | ParsedFileRef) & {
  labelHint: string | null;
};

type StoredPartSpec =
  | { kind: 'file'; blob: string; path: string; label: string }
  | { kind: 'pr'; ref: string; label: string }
  | { kind: 'commit'; ref: string; repo: string; label: string }
  | { kind: 'url'; ref: string; label: string };

function tableColumns(db: DatabaseSync, table: string): string[] {
  // PRAGMA table_xinfo reports `hidden = 0` for ordinary writable columns (excludes generated virtual/stored columns).
  return db
    .prepare(`PRAGMA table_xinfo("${table}")`)
    .all()
    .filter(col => Number(col.hidden) === 0)
    .map(col => String(col.name));
}

function listUserTables(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map(row => String(row.name));
}

function tryParseRunIdNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return raw;
  if (typeof raw === 'string') {
    const match = /^R([1-9]\d*)$/.exec(raw.trim());
    if (match) return Number(match[1]);
  }
  return null;
}

const RUN_REF_ROW_ID_EXPR: Record<string, string> = {
  requests: 'id',
  returns: 'id',
  result_decisions: 'id',
  check_catalog_events: 'seq',
  checklist_events: 'seq',
};

/**
 * Single Owner for detecting Run ID references in 0.1.15 that do not exist in `runs(id)` (or are malformed).
 * Used by both `migrate plan` (to report blockers) and `migrate copy` (to refuse before writing).
 */
export function scanDanglingRunReferences(db: DatabaseSync): DanglingRunReference[] {
  if (!hasTable(db, 'runs')) return [];
  const validRunIds = new Set<number>(
    db.prepare('SELECT id FROM runs').all().map(r => Number(r.id)),
  );
  const findings: DanglingRunReference[] = [];
  for (const columnSpec of RUN_ID_INTEGER_COLUMNS) {
    const [table, column] = columnSpec.split('.') as [string, string];
    if (!hasTable(db, table)) continue;
    const cols = tableColumns(db, table);
    if (!cols.includes(column)) continue;
    const rowIdExpr = RUN_REF_ROW_ID_EXPR[table] ?? 'CAST(rowid AS TEXT)';
    const rows = db.prepare(`SELECT ${rowIdExpr} AS row_id, "${column}" AS val FROM "${table}" WHERE "${column}" IS NOT NULL`).all();
    let count = 0;
    const samples: Array<{ rowId: string; rawValue: string }> = [];
    for (const row of rows) {
      const parsed = tryParseRunIdNumber(row.val);
      if (parsed === null || !validRunIds.has(parsed)) {
        count++;
        if (samples.length < 20) {
          samples.push({ rowId: String(row.row_id), rawValue: String(row.val) });
        }
      }
    }
    if (count > 0) {
      findings.push({ table, column, columnSpec, count, samples });
    }
  }
  return findings;
}

/**
 * Estimate total bytes of task-folder files referenced by 0.1.15 `artifact` rows that will be
 * copied into `.alpacawork/blobs/`. Reuses the exact same ref extraction and path resolution rules.
 */
export function estimateMigratedBlobBytes(db: DatabaseSync, sourceWorkspace: string): number {
  if (!hasTable(db, 'task_values') || !hasTable(db, 'tasks')) return 0;
  const rows = db.prepare(`
    SELECT t.external_id, v.field_id, v.value
    FROM task_values v
    JOIN tasks t ON t.id = v.task_id
    WHERE t.kind = 'task'
  `).all();
  const seenFiles = new Set<string>();
  let totalBytes = 0;
  const scanLines = (externalId: string, lines: readonly string[]) => {
    for (const rawLine of lines) {
      for (const rawRef of extractLineRefs(rawLine)) {
        const classified = classifyRef(rawRef);
        if (classified.kind !== 'file') continue;
        const resolvedFile = resolveTaskFolderFile(sourceWorkspace, externalId, classified.rawTarget);
        if (!resolvedFile.ok) continue;
        try {
          const realTaskDir = realpathSync(resolve(sourceWorkspace, 'tasks', externalId));
          const realTarget = realpathSync(resolvedFile.absPath);
          if (!platform.paths.contains(realTaskDir, realTarget) || platform.paths.same(realTaskDir, realTarget)) continue;
          if (seenFiles.has(realTarget)) continue;
          const st = statSync(realTarget);
          if (!st.isFile()) continue;
          seenFiles.add(realTarget);
          totalBytes += st.size;
        } catch { /* missing or unreadable source files are handled during transform */ }
      }
    }
  };
  const schemaFields = schemaFieldIds(db);
  for (const row of rows) {
    const externalId = String(row.external_id);
    const fieldId = String(row.field_id);
    const rawValue = String(row.value);
    if (fieldId === 'artifact') {
      scanLines(externalId, parseFieldLines(rawValue));
      continue;
    }
    if (fieldId === 'pr' || !schemaFields.has(fieldId)) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(rawValue); } catch { continue; }
    const { extracted } = walkNestedLegacyKeys(parsed, fieldId);
    for (const item of extracted) {
      if (item.field !== 'artifact') continue;
      const linesRes = extractLinesFromLegacyValue(item.value);
      if (linesRes.ok) scanLines(externalId, linesRes.lines);
    }
  }
  return totalBytes;
}

function parseRunIdValue(
  raw: unknown,
  column: RunIdIntegerColumn,
  validRunIds: ReadonlySet<number>,
): number | null {
  if (raw === null || raw === undefined) return null;
  let parsed: number;
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
    parsed = raw;
  } else if (typeof raw === 'string') {
    const match = /^R([1-9]\d*)$/.exec(raw.trim());
    if (!match) {
      throw new Problem(
        PROBLEM_CODE.conflict,
        `Cannot convert ${column} value ${JSON.stringify(raw)} to an integer Run ID`,
      );
    }
    parsed = Number(match[1]);
  } else {
    throw new Problem(
      PROBLEM_CODE.conflict,
      `Unexpected type for ${column}: ${typeof raw}`,
    );
  }
  if (!validRunIds.has(parsed)) {
    throw new Problem(
      PROBLEM_CODE.conflict,
      `${column} references R${parsed}, which does not exist in runs(id)`,
    );
  }
  return parsed;
}

function normalizePrUrl(target: string): ParsedPrRef | null {
  const gh = GITHUB_PR_RE.exec(target);
  if (gh) {
    return {
      kind: 'pr',
      url: `https://github.com/${gh[1]!.toLowerCase()}/${gh[2]!.toLowerCase()}/pull/${gh[3]}`,
      number: gh[3]!,
    };
  }
  const gl = GITLAB_MR_RE.exec(target);
  if (gl) {
    return {
      kind: 'pr',
      url: `${gl[1]}/-/merge_requests/${gl[2]}`,
      number: gl[2]!,
    };
  }
  return null;
}

function normalizeCommitUrl(target: string): ParsedCommitRef | null {
  const gh = GITHUB_COMMIT_RE.exec(target);
  if (gh) {
    return {
      kind: 'commit',
      sha: gh[3]!.toLowerCase(),
      repo: `https://github.com/${gh[1]!.toLowerCase()}/${gh[2]!.toLowerCase()}`,
    };
  }
  const gl = GITLAB_COMMIT_RE.exec(target);
  if (gl) {
    return {
      kind: 'commit',
      sha: gl[2]!.toLowerCase(),
      repo: gl[1]!,
    };
  }
  return null;
}

function stripTrailingPunctuation(url: string): string {
  return url.replace(/[.,;:!?]+$/, '');
}

function extractLineRefs(line: string): RawRef[] {
  const refs: RawRef[] = [];
  const seenTargets = new Set<string>();

  for (const link of inlineLinks(line)) {
    const href = link.href.trim();
    if (!href || seenTargets.has(href)) continue;
    seenTargets.add(href);
    const label = link.label.trim() || null;
    refs.push({ target: href, label });
  }

  // Also capture any bare http(s) URLs not already inside Markdown links.
  for (const match of line.matchAll(BARE_URL_SCAN_RE)) {
    const url = stripTrailingPunctuation(match[0]!);
    if (!url || seenTargets.has(url)) continue;
    seenTargets.add(url);
    refs.push({ target: url, label: null });
  }

  if (refs.length > 0) return refs;

  // No Markdown link or bare URL: inspect leading token before ` — ` if it looks like a file path.
  const head = line.trim().split(/\s+—\s+/, 1)[0]?.trim() ?? '';
  if (!head) return [];
  const looksLikePath = !/\s/.test(head) && (
    head.includes('/') || head.includes('\\') || /\.[a-z0-9]{1,8}$/i.test(head)
  );
  if (looksLikePath) {
    return [{ target: head, label: null }];
  }
  return [];
}

function classifyRef(ref: RawRef): ClassifiedRef {
  const trimmed = ref.target.trim();
  const pr = normalizePrUrl(trimmed);
  if (pr) return { ...pr, labelHint: ref.label };
  const commit = normalizeCommitUrl(trimmed);
  if (commit) return { ...commit, labelHint: ref.label };
  if (HTTP_URL_RE.test(trimmed)) return { kind: 'url', url: trimmed, labelHint: ref.label };
  return { kind: 'file', rawTarget: trimmed, label: ref.label, labelHint: ref.label };
}

function sanitizeDeliverableName(raw: string, usedNames: Set<string>): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  const base = (collapsed || 'Deliverable').slice(0, 120);
  if (!usedNames.has(base)) {
    usedNames.add(base);
    return base;
  }
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = `${base.slice(0, 120 - suffix.length).trimEnd()}${suffix}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }
}

function sanitizePartLabel(raw: string | null, fallback: string, usedLabels: Set<string>): string {
  const clean = (raw ?? '')
    .replace(FORBIDDEN_LABEL_CHARS, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  const base = clean || fallback;
  if (!usedLabels.has(base)) {
    usedLabels.add(base);
    return base;
  }
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, 80 - suffix.length)}${suffix}`;
    if (!usedLabels.has(candidate)) {
      usedLabels.add(candidate);
      return candidate;
    }
  }
}

function deriveDeliverableNameFromArtifactLine(line: string, refs: readonly RawRef[]): string {
  for (const ref of refs) {
    if (ref.label) return ref.label;
  }
  const beforeDash = line.trim().split(/\s+—\s+/, 1)[0]?.trim() ?? '';
  if (beforeDash && !HTTP_URL_RE.test(beforeDash)) {
    return beforeDash;
  }
  const first = refs[0];
  if (first) {
    const pr = normalizePrUrl(first.target);
    if (pr) return `PR #${pr.number}`;
    const commit = normalizeCommitUrl(first.target);
    if (commit) return `Commit ${commit.sha.slice(0, 7)}`;
    if (HTTP_URL_RE.test(first.target)) {
      try {
        const parsed = new URL(first.target);
        const tail = parsed.pathname.split('/').filter(Boolean).at(-1);
        return tail ? `${parsed.hostname}/${tail}` : parsed.hostname;
      } catch {
        return first.target;
      }
    }
    return basename(first.target) || first.target;
  }
  return line.trim();
}

function resolveTaskFolderFile(
  sourceWorkspace: string,
  externalId: string,
  rawTarget: string,
): { ok: true; absPath: string; relPosixPath: string } | { ok: false; reason: string } {
  // Reject non-file URI schemes such as mailto:, data:, file://.
  if (!platform.paths.isAbsolute(rawTarget) && /^[a-z][a-z\d+.-]*:/i.test(rawTarget)) {
    return { ok: false, reason: `Unsupported URI scheme in link: ${rawTarget}` };
  }

  let decoded = rawTarget;
  try {
    decoded = decodeURIComponent(rawTarget);
  } catch {
    decoded = rawTarget;
  }
  const withoutHashOrQuery = decoded.split(/[?#]/, 1)[0]!.trim();
  if (!withoutHashOrQuery) {
    return { ok: false, reason: 'Empty file reference' };
  }
  if (platform.paths.isAbsolute(withoutHashOrQuery) || /^[a-z]:[\\/]/i.test(withoutHashOrQuery)) {
    return { ok: false, reason: 'Absolute path outside task folder is not converted to a deliverable part' };
  }

  const normalizedSlashes = withoutHashOrQuery.replace(/\\/g, '/').replace(/^\.\//, '');
  const taskPrefix = `tasks/${externalId}/`;
  const relativeInsideTask = normalizedSlashes.startsWith(taskPrefix)
    ? normalizedSlashes.slice(taskPrefix.length)
    : normalizedSlashes;

  const taskDir = resolve(sourceWorkspace, 'tasks', externalId);
  const absPath = resolve(taskDir, relativeInsideTask);
  if (platform.paths.same(taskDir, absPath) || !platform.paths.contains(taskDir, absPath)) {
    return { ok: false, reason: 'Path escapes the task folder and is not converted to a deliverable part' };
  }

  const relPosixPath = relative(taskDir, absPath).split('\\').join('/');
  if (!relPosixPath || relPosixPath === '.' || relPosixPath.startsWith('..')) {
    return { ok: false, reason: 'Path escapes the task folder and is not converted to a deliverable part' };
  }
  return { ok: true, absPath, relPosixPath: posix.normalize(relPosixPath) };
}

function storeBlobFromFile(targetWorkspace: string, sourceFilePath: string): { digest: string; bytes: number } {
  const { digest, bytes } = sha256FileStream(sourceFilePath);
  const prefix = digest.slice(0, 2);
  const dir = join(targetWorkspace, '.alpacawork', 'blobs', prefix);
  const dest = join(dir, digest);

  // Reuse existing content-addressed blob by digest without rewriting (fast rebuild on `migrate switch`).
  if (existsSync(dest)) {
    try {
      const existingStat = statSync(dest);
      if (existingStat.isFile() && existingStat.size === bytes) {
        return { digest, bytes };
      }
    } catch { /* fall through and rewrite */ }
  }

  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.tmp-${digest}-${randomUUID()}`);
  try {
    const copied = copyFileStreamingWithSha256(sourceFilePath, temp);
    if (copied.digest !== digest || copied.bytes !== bytes) {
      throw new Problem(PROBLEM_CODE.conflict, `Source file changed while copying blob: ${sourceFilePath}`);
    }
    renameSync(temp, dest);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return { digest, bytes };
}

/** Single authoritative Owner for identifying composite (`type: 'schema'`) field IDs. */
export function schemaFieldIds(db: DatabaseSync): Set<string> {
  const storedDefs: FieldDef[] = [];
  const ids = new Set<string>();
  if (hasTable(db, 'field_defs')) {
    for (const row of db.prepare('SELECT id, definition FROM field_defs').all()) {
      try {
        const parsed = JSON.parse(String(row.definition)) as { type?: unknown };
        if (parsed?.type === 'schema') ids.add(String(row.id));
        const validated = fieldDefSchema.safeParse(parsed);
        if (validated.success) storedDefs.push(validated.data);
      } catch { /* ignore malformed definitions */ }
    }
  }
  for (const def of fieldCatalog(storedDefs).values()) {
    if (def.type === 'schema') ids.add(def.id);
  }
  return ids;
}

export type ExtractedLegacyValue = {
  field: 'artifact' | 'pr';
  path: string;
  value: unknown;
};

/** Single recursive walker for finding, extracting, and stripping nested `artifact`/`pr` keys in composite values. */
export function walkNestedLegacyKeys(
  value: unknown,
  pathPrefix: string,
): { sanitized: unknown; extracted: ExtractedLegacyValue[] } {
  const extracted: ExtractedLegacyValue[] = [];
  const walk = (node: unknown, prefix: string): { value: unknown; changed: boolean } => {
    if (!node || typeof node !== 'object') return { value: node, changed: false };
    if (Array.isArray(node)) {
      let changed = false;
      const next = node.map((item, idx) => {
        const res = walk(item, `${prefix}[${idx}]`);
        if (res.changed) changed = true;
        return res.value;
      });
      return { value: changed ? next : node, changed };
    }
    let changed = false;
    const result: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(node as Record<string, unknown>)) {
      const childPath = prefix ? `${prefix}.${key}` : key;
      if (REMOVED_LEGACY_FIELDS.has(key)) {
        extracted.push({ field: key as 'artifact' | 'pr', path: childPath, value: nested });
        changed = true;
        continue;
      }
      const res = walk(nested, childPath);
      if (res.changed) changed = true;
      result[key] = res.value;
    }
    return { value: changed ? result : node, changed };
  };
  const res = walk(value, pathPrefix);
  return { sanitized: res.value, extracted };
}

function extractLinesFromLegacyValue(
  parsed: unknown,
): { ok: true; lines: string[] } | { ok: false; raw: string; reason: string } {
  if (parsed === null || parsed === undefined) return { ok: true, lines: [] };
  if (typeof parsed === 'string') {
    return {
      ok: true,
      lines: parsed.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
    };
  }
  if (Array.isArray(parsed)) {
    const lines: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') {
        return {
          ok: false,
          raw: JSON.stringify(parsed),
          reason: 'Legacy value contains non-string array element(s); preserved in migration/0.1-deliverables.md (placed on open)',
        };
      }
      for (const line of item.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) lines.push(trimmed);
      }
    }
    return { ok: true, lines };
  }
  return {
    ok: false,
    raw: JSON.stringify(parsed),
    reason: `Legacy value has non-text JSON type (${typeof parsed}); preserved in migration/0.1-deliverables.md (placed on open)`,
  };
}

function parseFieldLines(rawJson: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  const result = extractLinesFromLegacyValue(parsed);
  return result.ok ? result.lines : [];
}

function formatDateOnly(iso: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso.trim());
  return match ? match[1]! : iso.trim();
}

function buildPriorValueMarkdown(
  externalId: string,
  currentRows: ReadonlyArray<{
    fieldId: string;
    updatedAt: string;
    value: string;
  }>,
  priorRows: ReadonlyArray<{
    id: number;
    fieldId: string;
    replacedAt: string;
    value: string | null;
    changeLogId: string | null;
  }>,
): string {
  const lines: string[] = [
    `# Prior 0.1 deliverable field values for ${externalId}`,
    '',
    'Exported during the v0.1.15 -> v0.2.0 migration from legacy `artifact` and `pr` fields.',
    'These values are preserved as reference notes rather than fabricated deliverable versions.',
    '',
  ];
  if (currentRows.length > 0) {
    lines.push('## Current values preserved at migration', '');
    for (const row of currentRows) {
      lines.push(
        `### \`${row.fieldId}\``,
        '',
        `- Field: \`${row.fieldId}\``,
        `- Updated at: ${row.updatedAt}`,
        '',
        '```json',
        row.value,
        '```',
        '',
      );
    }
  }
  priorRows.forEach((row, index) => {
    lines.push(
      `## ${index + 1}. \`${row.fieldId}\` (version #${row.id})`,
      '',
      `- Field: \`${row.fieldId}\``,
      `- Order: ${index + 1} (source row id: ${row.id})`,
      `- Replaced at: ${row.replacedAt}`,
      `- Change log ID: ${row.changeLogId ?? '(none)'}`,
      '',
      '```json',
      row.value ?? 'null',
      '```',
      '',
    );
  });
  return lines.join('\n');
}

function resolveCopyColumns(
  source: DatabaseSync,
  target: DatabaseSync,
  table: string,
): string[] {
  const srcCols = tableColumns(source, table);
  const dstCols = new Set(tableColumns(target, table));
  const copied: string[] = [];
  const missingCols: string[] = [];
  for (const col of srcCols) {
    if (dstCols.has(col)) copied.push(col);
    else missingCols.push(col);
  }
  if (missingCols.length > 0) {
    throw new Problem(
      PROBLEM_CODE.conflict,
      `Source table "${table}" has column(s) missing from v0.2.0 schema: ${missingCols.join(', ')}`,
      { table, columns: missingCols },
    );
  }
  return copied;
}

function copyTableRowsVerbatim(
  source: DatabaseSync,
  target: DatabaseSync,
  table: string,
): number {
  const common = resolveCopyColumns(source, target, table);
  if (common.length === 0) return 0;

  const colSql = common.map(c => `"${c}"`).join(', ');
  const placeholders = common.map(() => '?').join(', ');
  const insert = target.prepare(`INSERT INTO "${table}" (${colSql}) VALUES (${placeholders})`);
  let count = 0;
  for (const row of source.prepare(`SELECT ${colSql} FROM "${table}"`).iterate()) {
    const record = row as Record<string, SQLInputValue>;
    insert.run(...common.map(col => record[col] ?? null));
    count++;
  }
  return count;
}

function copyTableWithTransform(
  source: DatabaseSync,
  target: DatabaseSync,
  table: string,
  transformRow: (row: Record<string, SQLInputValue>) => Record<string, SQLInputValue> | null,
): number {
  const common = resolveCopyColumns(source, target, table);
  if (common.length === 0) return 0;

  const colSql = common.map(c => `"${c}"`).join(', ');
  const placeholders = common.map(() => '?').join(', ');
  const insert = target.prepare(`INSERT INTO "${table}" (${colSql}) VALUES (${placeholders})`);
  let count = 0;
  for (const row of source.prepare(`SELECT ${colSql} FROM "${table}"`).iterate()) {
    const transformed = transformRow({ ...(row as Record<string, SQLInputValue>) });
    if (!transformed) continue;
    insert.run(...common.map(col => transformed[col] ?? null));
    count++;
  }
  return count;
}

function incrementRunIdCount(summary: TransformSummary, col: RunIdIntegerColumn): void {
  summary.runIdColumnsConverted[col] = (summary.runIdColumnsConverted[col] ?? 0) + 1;
}

function transformDatabaseV015ToV020(context: TransformContext): TransformSummary {
  const summary = emptyTransformSummary();
  for (const col of RUN_ID_INTEGER_COLUMNS) {
    summary.runIdColumnsConverted[col] = 0;
  }

  const schema = loadV020BaselineSchema();
  const migratedAt = new Date().toISOString();
  const stagedBackupDbPath = context.targetDbPath;
  const tempTargetDbPath = `${context.targetDbPath}.v020.tmp`;

  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    rmSync(`${tempTargetDbPath}${suffix}`, { force: true });
  }

  const source = new DatabaseSync(stagedBackupDbPath, { readOnly: true, timeout: 5_000 });
  const target = new DatabaseSync(tempTargetDbPath, { timeout: 5_000 });
  let succeeded = false;

  try {
    target.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = OFF;');

    // Phase A: create all v0.2.0 tables without triggers or indexes yet.
    for (const stmt of schema.tableStatements) {
      target.exec(stmt);
    }

    const sourceTables = listUserTables(source);
    const targetTables = new Set(listUserTables(target));
    const validRunIds = new Set<number>(
      source.prepare('SELECT id FROM runs').all().map(r => Number(r.id)),
    );

    const specialTables = new Set([
      'requests',
      'returns',
      'result_decisions',
      'check_catalog_events',
      'checklist_events',
      'field_defs',
      'project_fields',
      'task_values',
      'task_value_versions',
    ]);

    target.exec('BEGIN');
    try {
      // Phase B1: copy all unchanged canonical tables verbatim (including workspace_identity).
      for (const table of sourceTables) {
        if (SKIPPED_DERIVED_TABLES.has(table) || SKIPPED_RETIRED_TABLES.has(table) || specialTables.has(table)) continue;
        if (!targetTables.has(table)) {
          throw new Problem(
            PROBLEM_CODE.conflict,
            `Source 0.1.15 database contains table "${table}" which has no target in v0.2.0`,
          );
        }
        copyTableRowsVerbatim(source, target, table);
      }

      // Ensure singleton seed tables are populated if somehow empty in source (preserving source rows when present).
      for (const seedStmt of schema.seedStatements) {
        const match = /^INSERT\s+INTO\s+"?([a-zA-Z0-9_]+)"?\b/i.exec(seedStmt);
        const table = match?.[1];
        if (!table) continue;
        const count = Number(target.prepare(`SELECT count(*) AS n FROM "${table}"`).get()!.n);
        if (count === 0) target.exec(seedStmt);
      }

      // Phase B2: copy tables requiring Run ID integer conversion and/or enum updates.
      copyTableWithTransform(source, target, 'requests', row => {
        if (row.head_run_id !== null && row.head_run_id !== undefined) {
          row.head_run_id = parseRunIdValue(row.head_run_id, 'requests.head_run_id', validRunIds);
          incrementRunIdCount(summary, 'requests.head_run_id');
        }
        if (row.about_run_id !== null && row.about_run_id !== undefined) {
          row.about_run_id = parseRunIdValue(row.about_run_id, 'requests.about_run_id', validRunIds);
          incrementRunIdCount(summary, 'requests.about_run_id');
        }
        return row;
      });

      copyTableWithTransform(source, target, 'returns', row => {
        if (row.boundary_run_id !== null && row.boundary_run_id !== undefined) {
          row.boundary_run_id = parseRunIdValue(row.boundary_run_id, 'returns.boundary_run_id', validRunIds);
          incrementRunIdCount(summary, 'returns.boundary_run_id');
        }
        return row;
      });

      copyTableWithTransform(source, target, 'result_decisions', row => {
        if (row.actor_run_id !== null && row.actor_run_id !== undefined) {
          row.actor_run_id = parseRunIdValue(row.actor_run_id, 'result_decisions.actor_run_id', validRunIds);
          incrementRunIdCount(summary, 'result_decisions.actor_run_id');
        }
        if (row.subject_run_id !== null && row.subject_run_id !== undefined) {
          row.subject_run_id = parseRunIdValue(row.subject_run_id, 'result_decisions.subject_run_id', validRunIds);
          incrementRunIdCount(summary, 'result_decisions.subject_run_id');
        }
        return row;
      });

      copyTableWithTransform(source, target, 'check_catalog_events', row => {
        if (row.run_id !== null && row.run_id !== undefined) {
          row.run_id = parseRunIdValue(row.run_id, 'check_catalog_events.run_id', validRunIds);
          incrementRunIdCount(summary, 'check_catalog_events.run_id');
        }
        return row;
      });

      copyTableWithTransform(source, target, 'checklist_events', row => {
        if (row.run_id !== null && row.run_id !== undefined) {
          row.run_id = parseRunIdValue(row.run_id, 'checklist_events.run_id', validRunIds);
          incrementRunIdCount(summary, 'checklist_events.run_id');
        }
        if (row.kind === 'dropped') {
          row.kind = 'excluded';
          summary.checklistEventsUpdated++;
        }
        return row;
      });

      // Phase B3: remove `artifact` and `pr` from field_defs, project_fields, task_values, task_value_versions.
      const sourceSchemaFields = schemaFieldIds(source);
      const droppedCompositeFields = new Set<string>();
      copyTableWithTransform(source, target, 'field_defs', row => {
        const id = String(row.id);
        if (REMOVED_LEGACY_FIELDS.has(id)) {
          summary.schemaChanges.push({
            scope: `field_defs.${id}`,
            removedFields: [id],
            note: `Removed legacy field override "${id}"`,
          });
          return null;
        }
        try {
          const def = JSON.parse(String(row.definition)) as {
            type?: unknown;
            members?: unknown;
          };
          if (def.type === 'schema' && Array.isArray(def.members)) {
            const removed = def.members.filter((m): m is string => typeof m === 'string' && REMOVED_LEGACY_FIELDS.has(m));
            if (removed.length > 0) {
              const remaining = def.members.filter((m): m is string => typeof m === 'string' && !REMOVED_LEGACY_FIELDS.has(m));
              if (remaining.length === 0) {
                droppedCompositeFields.add(id);
                summary.schemaChanges.push({
                  scope: `field_defs.${id}`,
                  removedFields: removed,
                  note: `Removed composite schema field "${id}" because all of its members were legacy artifact/pr fields`,
                });
                return null;
              }
              def.members = remaining;
              row.definition = JSON.stringify(def);
              summary.schemaChanges.push({
                scope: `field_defs.${id}.members`,
                removedFields: removed,
                note: `Stripped [${removed.join(', ')}] from composite field "${id}" members`,
              });
            }
          }
        } catch {
          // Leave non-JSON or unexpected definitions intact if not artifact/pr.
        }
        return row;
      });

      // Compact project_fields positions per project after removing artifact/pr and dropped composite fields.
      const projectFieldRows = source
        .prepare('SELECT project_task_id, position, field_id FROM project_fields ORDER BY project_task_id, position')
        .all();
      const insertProjectField = target.prepare(
        'INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)',
      );
      const nextPositionByProject = new Map<string, number>();
      const removedByProject = new Map<string, string[]>();
      for (const row of projectFieldRows) {
        const projectId = String(row.project_task_id);
        const fieldId = String(row.field_id);
        if (REMOVED_LEGACY_FIELDS.has(fieldId) || droppedCompositeFields.has(fieldId)) {
          const list = removedByProject.get(projectId) ?? [];
          list.push(fieldId);
          removedByProject.set(projectId, list);
          continue;
        }
        const pos = nextPositionByProject.get(projectId) ?? 0;
        insertProjectField.run(projectId, pos, fieldId);
        nextPositionByProject.set(projectId, pos + 1);
      }
      for (const [projectId, removed] of removedByProject) {
        const ext = source.prepare('SELECT external_id FROM tasks WHERE id = ?').get(projectId);
        summary.schemaChanges.push({
          scope: `project_fields.${ext ? String(ext.external_id) : projectId}`,
          removedFields: removed,
          note: `Removed [${removed.join(', ')}] from project schema and compacted field positions`,
        });
      }

      const taskMetaById = new Map<string, { id: string; externalId: string; kind: string; number: number; updatedAt: string }>();
      for (const row of source.prepare('SELECT id, external_id, kind, number, updated_at FROM tasks ORDER BY number').all()) {
        taskMetaById.set(String(row.id), {
          id: String(row.id),
          externalId: String(row.external_id),
          kind: String(row.kind),
          number: Number(row.number),
          updatedAt: String(row.updated_at),
        });
      }

      const docsByExternalId = new Map<string, {
        current: Array<{ fieldId: string; updatedAt: string; value: string }>;
        prior: Array<{
          id: number;
          fieldId: string;
          replacedAt: string;
          value: string | null;
          changeLogId: string | null;
        }>;
      }>();
      const ensureDocBucket = (externalId: string) => {
        let bucket = docsByExternalId.get(externalId);
        if (!bucket) {
          bucket = { current: [], prior: [] };
          docsByExternalId.set(externalId, bucket);
        }
        return bucket;
      };

      type LegacyFieldEntry = {
        field: 'artifact' | 'pr';
        sourceLabel: string;
        rawJson: string;
        parsed: unknown;
        parseError: boolean;
        lastUpdatedFieldId: string;
      };
      const legacyEntriesByTask = new Map<string, LegacyFieldEntry[]>();
      const pushLegacyEntry = (taskId: string, entry: LegacyFieldEntry) => {
        const list = legacyEntriesByTask.get(taskId) ?? [];
        list.push(entry);
        legacyEntriesByTask.set(taskId, list);
      };

      // Copy non-legacy task_values while routing ALL top-level and composite/nested `artifact`/`pr`
      // values into the single deliverable conversion Owner (never silently discarding composite values).
      copyTableWithTransform(source, target, 'task_values', row => {
        const taskId = String(row.task_id);
        const fieldId = String(row.field_id);
        const rawStr = typeof row.value === 'string' ? row.value : JSON.stringify(row.value ?? null);

        if (REMOVED_LEGACY_FIELDS.has(fieldId)) {
          let parsed: unknown = null;
          let parseError = false;
          try { parsed = JSON.parse(rawStr); } catch { parseError = true; }
          pushLegacyEntry(taskId, {
            field: fieldId as 'artifact' | 'pr',
            sourceLabel: fieldId,
            rawJson: rawStr,
            parsed,
            parseError,
            lastUpdatedFieldId: fieldId,
          });
          return null;
        }

        if (droppedCompositeFields.has(fieldId)) {
          let parsed: unknown = null;
          let parseError = false;
          try { parsed = JSON.parse(rawStr); } catch { parseError = true; }
          const extracted = parseError ? [] : walkNestedLegacyKeys(parsed, fieldId).extracted;
          if (extracted.length > 0) {
            for (const item of extracted) {
              pushLegacyEntry(taskId, {
                field: item.field,
                sourceLabel: item.path,
                rawJson: JSON.stringify(item.value),
                parsed: item.value,
                parseError: false,
                lastUpdatedFieldId: fieldId,
              });
            }
          } else if (rawStr !== 'null' && rawStr !== '{}' && rawStr !== '""') {
            const meta = taskMetaById.get(taskId);
            const externalId = meta?.externalId ?? taskId;
            const reason = `Removed legacy-only composite field "${fieldId}" had no nested artifact/pr key to convert; preserved in tasks/${externalId}/migration/0.1-deliverables.md (placed on open)`;
            ensureDocBucket(externalId).current.push({
              fieldId,
              updatedAt: meta?.updatedAt ?? migratedAt,
              value: rawStr,
            });
            summary.unconvertedRows.push({ taskId: externalId, field: 'artifact', raw: rawStr, reason });
            summary.deliverableMappings.push({
              taskId: externalId,
              field: 'artifact',
              raw: rawStr,
              outcome: 'unconverted',
              deliverableId: null,
              parts: [],
              note: reason,
            });
          }
          return null;
        }

        if (sourceSchemaFields.has(fieldId) && typeof row.value === 'string') {
          try {
            const parsed = JSON.parse(row.value);
            const walked = walkNestedLegacyKeys(parsed, fieldId);
            if (walked.extracted.length > 0) {
              for (const item of walked.extracted) {
                pushLegacyEntry(taskId, {
                  field: item.field,
                  sourceLabel: item.path,
                  rawJson: JSON.stringify(item.value),
                  parsed: item.value,
                  parseError: false,
                  lastUpdatedFieldId: fieldId,
                });
              }
              row.value = JSON.stringify(walked.sanitized);
            }
          } catch { /* non-JSON value */ }
        }
        return row;
      });

      // Copy non-legacy task_value_versions; export ALL removed top-level, dropped-composite,
      // and nested `artifact`/`pr` historical values to staged 0.1-deliverables.md documents.
      copyTableWithTransform(source, target, 'task_value_versions', row => {
        const taskId = String(row.task_id);
        const fieldId = String(row.field_id);
        const meta = taskMetaById.get(taskId);
        const externalId = meta?.externalId ?? taskId;
        const versionId = Number(row.id);
        const replacedAt = String(row.replaced_at);
        const changeLogId = row.change_log_id === null || row.change_log_id === undefined ? null : String(row.change_log_id);
        const rawVal = row.value === null || row.value === undefined ? null : String(row.value);

        if (REMOVED_LEGACY_FIELDS.has(fieldId) || droppedCompositeFields.has(fieldId)) {
          ensureDocBucket(externalId).prior.push({
            id: versionId,
            fieldId,
            replacedAt,
            value: rawVal,
            changeLogId,
          });
          return null;
        }

        if (sourceSchemaFields.has(fieldId) && rawVal !== null) {
          try {
            const parsed = JSON.parse(rawVal);
            const walked = walkNestedLegacyKeys(parsed, fieldId);
            if (walked.extracted.length > 0) {
              for (const item of walked.extracted) {
                ensureDocBucket(externalId).prior.push({
                  id: versionId,
                  fieldId: item.path,
                  replacedAt,
                  value: JSON.stringify(item.value),
                  changeLogId,
                });
              }
              row.value = JSON.stringify(walked.sanitized);
            }
          } catch { /* non-JSON value */ }
        }
        return row;
      });

      // Phase B4: convert ALL collected `artifact` and `pr` values (top-level and composite/nested)
      // through the single conversion Owner into Deliverable entities or documented unconverted notes.
      const lastUpdatedByTaskField = new Map<string, string>();
      for (const row of source.prepare(`
        SELECT task_id, field_id, max(replaced_at) AS last_at
        FROM task_value_versions
        GROUP BY task_id, field_id
      `).all()) {
        if (row.last_at !== null) {
          lastUpdatedByTaskField.set(`${row.task_id}:${row.field_id}`, String(row.last_at));
        }
      }

      const insertDeliverable = target.prepare(`
        INSERT INTO deliverables (task_id, name, note, for_item, created_at, created_run, dropped_at, drop_reason)
        VALUES (?, ?, ?, NULL, ?, NULL, NULL, NULL)
      `);
      const insertVersion = target.prepare(`
        INSERT INTO deliverable_versions (deliverable_id, number, based_on, created_at, source, run_id, change)
        VALUES (?, 1, NULL, ?, 'import', NULL, NULL)
      `);
      const insertBlob = target.prepare(`
        INSERT OR IGNORE INTO blobs (digest, bytes, stored_at)
        VALUES (?, ?, ?)
      `);
      const insertPart = target.prepare(`
        INSERT INTO deliverable_parts (kind, blob, path, ref, repo, source_version_id, source_label, area_x, area_y, area_w, area_h)
        VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL)
      `);
      const insertVersionPart = target.prepare(`
        INSERT INTO version_parts (version_id, role, label, ordinal, part_id)
        VALUES (?, 'whole', ?, ?, ?)
      `);

      const tasksWithLegacy = [...legacyEntriesByTask.keys()]
        .map(id => taskMetaById.get(id))
        .filter((meta): meta is NonNullable<typeof meta> => meta !== undefined)
        .sort((a, b) => a.number - b.number);

      for (const taskMeta of tasksWithLegacy) {
        const taskId = taskMeta.id;
        const externalId = taskMeta.externalId;
        const taskKind = taskMeta.kind;
        const taskUpdatedAt = taskMeta.updatedAt;
        const entries = legacyEntriesByTask.get(taskId) ?? [];

        if (taskKind !== 'task') {
          for (const entry of entries) {
            ensureDocBucket(externalId).current.push({
              fieldId: entry.sourceLabel,
              updatedAt: taskUpdatedAt,
              value: entry.rawJson,
            });
            const linesRes = entry.parseError
              ? { ok: false as const, raw: entry.rawJson, reason: '' }
              : extractLinesFromLegacyValue(entry.parsed);
            const rawLines = linesRes.ok && linesRes.lines.length > 0 ? linesRes.lines : [entry.rawJson];
            for (const rawLine of rawLines) {
              const reason = `Deliverables belong only to tasks, not projects; current value from "${entry.sourceLabel}" preserved in tasks/${externalId}/migration/0.1-deliverables.md (placed on open)`;
              summary.unconvertedRows.push({ taskId: externalId, field: entry.field, raw: rawLine, reason });
              summary.deliverableMappings.push({
                taskId: externalId,
                field: entry.field,
                raw: rawLine,
                outcome: 'unconverted',
                deliverableId: null,
                parts: [],
                note: reason,
              });
            }
          }
          continue;
        }

        const usedNames = new Set<string>();
        const importedPrUrls = new Set<string>();

        // 1. Convert all `artifact` entries first (top-level and nested) so `pr` deduplication sees PRs already linked.
        for (const entry of entries.filter(e => e.field === 'artifact')) {
          const lastAt = formatDateOnly(lastUpdatedByTaskField.get(`${taskId}:${entry.lastUpdatedFieldId}`) ?? taskUpdatedAt);
          const provenance = `Imported from 0.1 ${entry.sourceLabel} field (last updated ${lastAt})`;
          const linesRes = entry.parseError
            ? { ok: false as const, raw: entry.rawJson, reason: `Invalid JSON in "${entry.sourceLabel}"; preserved in tasks/${externalId}/migration/0.1-deliverables.md (placed on open)` }
            : extractLinesFromLegacyValue(entry.parsed);

          if (!linesRes.ok) {
            ensureDocBucket(externalId).current.push({
              fieldId: entry.sourceLabel,
              updatedAt: taskUpdatedAt,
              value: entry.rawJson,
            });
            summary.unconvertedRows.push({ taskId: externalId, field: 'artifact', raw: linesRes.raw, reason: linesRes.reason });
            summary.deliverableMappings.push({
              taskId: externalId,
              field: 'artifact',
              raw: linesRes.raw,
              outcome: 'unconverted',
              deliverableId: null,
              parts: [],
              note: linesRes.reason,
            });
            continue;
          }

          for (const rawLine of linesRes.lines) {
            const rawRefs = extractLineRefs(rawLine);
            const name = sanitizeDeliverableName(deriveDeliverableNameFromArtifactLine(rawLine, rawRefs), usedNames);
            const usedLabels = new Set<string>();
            const usedFilePaths = new Set<string>();
            const parts: StoredPartSpec[] = [];
            let keepRawInNote = false;
            let rowOutcome: DeliverableMapping['outcome'] = 'deliverable';
            const notesForMapping: string[] = [];

            if (rawRefs.length === 0) {
              keepRawInNote = true;
              rowOutcome = 'unconverted';
              const reason = 'Line has no convertible file or URL link';
              summary.unconvertedRows.push({ taskId: externalId, field: 'artifact', raw: rawLine, reason });
              notesForMapping.push(reason);
            } else {
              for (const rawRef of rawRefs) {
                const classified = classifyRef(rawRef);
                if (classified.kind === 'pr') {
                  importedPrUrls.add(classified.url);
                  const label = sanitizePartLabel(classified.labelHint, `pr-${classified.number}`, usedLabels);
                  parts.push({ kind: 'pr', ref: classified.url, label });
                } else if (classified.kind === 'commit') {
                  const label = sanitizePartLabel(classified.labelHint, `commit-${classified.sha.slice(0, 7)}`, usedLabels);
                  parts.push({ kind: 'commit', ref: classified.sha, repo: classified.repo, label });
                } else if (classified.kind === 'url') {
                  let hostFallback = 'url';
                  try { hostFallback = new URL(classified.url).hostname; } catch { /* keep fallback */ }
                  const label = sanitizePartLabel(classified.labelHint, hostFallback, usedLabels);
                  parts.push({ kind: 'url', ref: classified.url, label });
                } else {
                  const resolvedFile = resolveTaskFolderFile(context.sourceWorkspace, externalId, classified.rawTarget);
                  if (!resolvedFile.ok) {
                    keepRawInNote = true;
                    if (rowOutcome === 'deliverable') rowOutcome = 'unconverted';
                    summary.unconvertedRows.push({
                      taskId: externalId,
                      field: 'artifact',
                      raw: rawLine,
                      reason: resolvedFile.reason,
                    });
                    notesForMapping.push(resolvedFile.reason);
                    continue;
                  }

                  let lstat;
                  try {
                    lstat = lstatSync(resolvedFile.absPath);
                  } catch (error) {
                    const code = (error as NodeJS.ErrnoException).code;
                    if (code === 'ENOENT') {
                      keepRawInNote = true;
                      if (rowOutcome === 'deliverable') rowOutcome = 'missing_file';
                      summary.missingSourceFiles.push({
                        taskId: externalId,
                        path: resolvedFile.relPosixPath,
                        raw: rawLine,
                      });
                      notesForMapping.push(`Missing source file: ${resolvedFile.relPosixPath}`);
                      continue;
                    }
                    keepRawInNote = true;
                    rowOutcome = 'failed_copy';
                    const message = error instanceof Error ? error.message : String(error);
                    summary.failedCopies.push({
                      taskId: externalId,
                      path: resolvedFile.relPosixPath,
                      raw: rawLine,
                      error: message,
                    });
                    notesForMapping.push(`Failed stat: ${message}`);
                    continue;
                  }

                  // Resolve symlinks and verify target stays inside the task folder.
                  let effectivePath = resolvedFile.absPath;
                  let isDir = lstat.isDirectory();
                  let isRegularFile = lstat.isFile();
                  if (lstat.isSymbolicLink()) {
                    try {
                      const realTaskDir = realpathSync(resolve(context.sourceWorkspace, 'tasks', externalId));
                      const realTarget = realpathSync(resolvedFile.absPath);
                      if (!platform.paths.contains(realTaskDir, realTarget) || platform.paths.same(realTaskDir, realTarget)) {
                        keepRawInNote = true;
                        if (rowOutcome === 'deliverable') rowOutcome = 'unconverted';
                        const reason = 'Symlink escapes the task folder and is not converted to a deliverable part';
                        summary.unconvertedRows.push({ taskId: externalId, field: 'artifact', raw: rawLine, reason });
                        notesForMapping.push(reason);
                        continue;
                      }
                      effectivePath = realTarget;
                      const realStat = statSync(realTarget);
                      isDir = realStat.isDirectory();
                      isRegularFile = realStat.isFile();
                    } catch (error) {
                      const code = (error as NodeJS.ErrnoException).code;
                      if (code === 'ENOENT') {
                        keepRawInNote = true;
                        if (rowOutcome === 'deliverable') rowOutcome = 'missing_file';
                        summary.missingSourceFiles.push({
                          taskId: externalId,
                          path: resolvedFile.relPosixPath,
                          raw: rawLine,
                        });
                        notesForMapping.push(`Broken symlink: ${resolvedFile.relPosixPath}`);
                        continue;
                      }
                      keepRawInNote = true;
                      rowOutcome = 'failed_copy';
                      const message = error instanceof Error ? error.message : String(error);
                      summary.failedCopies.push({
                        taskId: externalId,
                        path: resolvedFile.relPosixPath,
                        raw: rawLine,
                        error: message,
                      });
                      notesForMapping.push(`Failed symlink resolution: ${message}`);
                      continue;
                    }
                  }

                  if (isDir) {
                    keepRawInNote = true;
                    if (rowOutcome === 'deliverable') rowOutcome = 'unconverted';
                    const reason = 'Directory link is not converted to a deliverable part';
                    summary.unconvertedRows.push({ taskId: externalId, field: 'artifact', raw: rawLine, reason });
                    notesForMapping.push(reason);
                    continue;
                  }
                  if (!isRegularFile) {
                    keepRawInNote = true;
                    if (rowOutcome === 'deliverable') rowOutcome = 'unconverted';
                    const reason = 'Non-regular file is not converted to a deliverable part';
                    summary.unconvertedRows.push({ taskId: externalId, field: 'artifact', raw: rawLine, reason });
                    notesForMapping.push(reason);
                    continue;
                  }

                  if (usedFilePaths.has(resolvedFile.relPosixPath)) {
                    continue;
                  }

                  try {
                    const stored = storeBlobFromFile(context.targetWorkspace, effectivePath);
                    insertBlob.run(stored.digest, stored.bytes, migratedAt);
                    usedFilePaths.add(resolvedFile.relPosixPath);
                    const fileFallback = basename(resolvedFile.relPosixPath) || 'file';
                    const label = sanitizePartLabel(classified.labelHint, fileFallback, usedLabels);
                    parts.push({ kind: 'file', blob: stored.digest, path: resolvedFile.relPosixPath, label });
                  } catch (error) {
                    keepRawInNote = true;
                    rowOutcome = 'failed_copy';
                    const message = error instanceof Error ? error.message : String(error);
                    summary.failedCopies.push({
                      taskId: externalId,
                      path: resolvedFile.relPosixPath,
                      raw: rawLine,
                      error: message,
                    });
                    notesForMapping.push(`Failed file copy: ${message}`);
                  }
                }
              }
            }

            const note = keepRawInNote ? `${provenance}\nOriginal: ${rawLine}` : provenance;
            const deliverableId = Number(insertDeliverable.run(taskId, name, note, migratedAt).lastInsertRowid);
            const versionId = Number(insertVersion.run(deliverableId, migratedAt).lastInsertRowid);
            summary.deliverablesCreated++;
            summary.versionsCreated++;

            const partDescriptions: string[] = [];
            parts.forEach((part, ordinal) => {
              let partId: number;
              if (part.kind === 'file') {
                partId = Number(insertPart.run('file', part.blob, part.path, null, null).lastInsertRowid);
                partDescriptions.push(`file:${part.label}=${part.path} (${part.blob.slice(0, 12)})`);
              } else if (part.kind === 'commit') {
                partId = Number(insertPart.run('commit', null, null, part.ref, part.repo).lastInsertRowid);
                partDescriptions.push(`commit:${part.label}=${part.repo}@${part.ref.slice(0, 12)}`);
              } else {
                partId = Number(insertPart.run(part.kind, null, null, part.ref, null).lastInsertRowid);
                partDescriptions.push(`${part.kind}:${part.label}=${part.ref}`);
              }
              insertVersionPart.run(versionId, part.label, ordinal, partId);
              summary.partsCreated++;
            });

            summary.deliverableMappings.push({
              taskId: externalId,
              field: 'artifact',
              raw: rawLine,
              outcome: parts.length > 0 && rowOutcome !== 'failed_copy' ? 'deliverable' : rowOutcome,
              deliverableId: `D${deliverableId}`,
              parts: partDescriptions,
              note: notesForMapping.join('; ') || provenance,
            });
          }
        }

        // 2. Convert all `pr` entries (top-level and nested), skipping PR URLs already attached to a deliverable on the same task.
        for (const entry of entries.filter(e => e.field === 'pr')) {
          const lastAt = formatDateOnly(lastUpdatedByTaskField.get(`${taskId}:${entry.lastUpdatedFieldId}`) ?? taskUpdatedAt);
          const provenance = `Imported from 0.1 ${entry.sourceLabel} field (last updated ${lastAt})`;
          const linesRes = entry.parseError
            ? { ok: false as const, raw: entry.rawJson, reason: `Invalid JSON in "${entry.sourceLabel}"; preserved in tasks/${externalId}/migration/0.1-deliverables.md (placed on open)` }
            : extractLinesFromLegacyValue(entry.parsed);

          if (!linesRes.ok) {
            ensureDocBucket(externalId).current.push({
              fieldId: entry.sourceLabel,
              updatedAt: taskUpdatedAt,
              value: entry.rawJson,
            });
            summary.unconvertedRows.push({ taskId: externalId, field: 'pr', raw: linesRes.raw, reason: linesRes.reason });
            summary.deliverableMappings.push({
              taskId: externalId,
              field: 'pr',
              raw: linesRes.raw,
              outcome: 'unconverted',
              deliverableId: null,
              parts: [],
              note: linesRes.reason,
            });
            continue;
          }

          for (const rawLine of linesRes.lines) {
            const rawRefs = extractLineRefs(rawLine);
            const prRef = rawRefs.map(r => normalizePrUrl(r.target)).find((p): p is ParsedPrRef => p !== null);

            if (!prRef) {
              const name = sanitizeDeliverableName(rawLine, usedNames);
              const reason = 'PR line does not contain a recognized GitHub/GitLab pull request URL';
              const note = `${provenance}\nOriginal: ${rawLine}`;
              const deliverableId = Number(insertDeliverable.run(taskId, name, note, migratedAt).lastInsertRowid);
              insertVersion.run(deliverableId, migratedAt);
              summary.deliverablesCreated++;
              summary.versionsCreated++;
              summary.unconvertedRows.push({ taskId: externalId, field: 'pr', raw: rawLine, reason });
              summary.deliverableMappings.push({
                taskId: externalId,
                field: 'pr',
                raw: rawLine,
                outcome: 'unconverted',
                deliverableId: `D${deliverableId}`,
                parts: [],
                note: reason,
              });
              continue;
            }

            if (importedPrUrls.has(prRef.url)) {
              summary.deliverableMappings.push({
                taskId: externalId,
                field: 'pr',
                raw: rawLine,
                outcome: 'deduplicated_pr',
                deliverableId: null,
                parts: [`pr:${prRef.url}`],
                note: 'Already present as a PR part on an imported deliverable for this task',
              });
              continue;
            }

            importedPrUrls.add(prRef.url);
            const name = sanitizeDeliverableName(`PR #${prRef.number}`, usedNames);
            const deliverableId = Number(insertDeliverable.run(taskId, name, provenance, migratedAt).lastInsertRowid);
            const versionId = Number(insertVersion.run(deliverableId, migratedAt).lastInsertRowid);
            const partId = Number(insertPart.run('pr', null, null, prRef.url, null).lastInsertRowid);
            insertVersionPart.run(versionId, 'pr', 0, partId);
            summary.deliverablesCreated++;
            summary.versionsCreated++;
            summary.partsCreated++;
            summary.deliverableMappings.push({
              taskId: externalId,
              field: 'pr',
              raw: rawLine,
              outcome: 'deliverable',
              deliverableId: `D${deliverableId}`,
              parts: [`pr:pr=${prRef.url}`],
              note: provenance,
            });
          }
        }
      }

      // Stage all collected prior-value and non-convertible current-value documents for placement on `migrate open`.
      mkdirSync(context.stagingPriorValuesDir, { recursive: true });
      for (const [externalId, bucket] of [...docsByExternalId.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        bucket.prior.sort((a, b) => a.fieldId.localeCompare(b.fieldId) || a.id - b.id);
        const md = buildPriorValueMarkdown(externalId, bucket.current, bucket.prior);
        platform.files.writePrivate(join(context.stagingPriorValuesDir, `${externalId}.md`), md);
        summary.priorValueFiles.push(externalId);
      }

      target.exec('COMMIT');
    } catch (error) {
      target.exec('ROLLBACK');
      throw error;
    }

    // Phase C: apply views, indexes, triggers, and PRAGMA user_version.
    for (const stmt of schema.postDataStatements) {
      target.exec(stmt);
    }

    // Phase D: write standard Drizzle migration history for the v0.2.0 baseline, then apply any subsequent control migrations.
    recordV020MigrationHistory(target, schema, migratedAt);
    target.exec('PRAGMA foreign_keys = ON;');
    migrateDatabase(drizzle({ client: target }), 'control');

    // Phase E: enforce foreign keys, verify integrity, and flush WAL cleanly before atomic swap.
    const fkViolations = target.prepare('PRAGMA foreign_key_check').all();
    if (fkViolations.length > 0) {
      throw new Problem(
        PROBLEM_CODE.conflict,
        `Transformed v0.2.0 database failed PRAGMA foreign_key_check (${fkViolations.length} violation(s)): ${JSON.stringify(fkViolations.slice(0, 5))}`,
      );
    }
    const integrity = target.prepare('PRAGMA integrity_check').all().map(r => String(r.integrity_check));
    if (integrity.length !== 1 || integrity[0] !== 'ok') {
      throw new Problem(
        PROBLEM_CODE.conflict,
        `Transformed v0.2.0 database failed PRAGMA integrity_check: ${integrity.join('; ')}`,
      );
    }
    target.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    succeeded = true;
  } finally {
    source.close();
    target.close();
    if (!succeeded) {
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        rmSync(`${tempTargetDbPath}${suffix}`, { force: true });
      }
    }
  }

  // Atomically replace targetDbPath with the freshly built v0.2.0 SQLite database.
  for (const suffix of ['-wal', '-shm', '-journal']) {
    rmSync(`${stagedBackupDbPath}${suffix}`, { force: true });
    rmSync(`${tempTargetDbPath}${suffix}`, { force: true });
  }
  renameSync(tempTargetDbPath, stagedBackupDbPath);

  return summary;
}

function verifyTransformedV020Database(context: TransformVerifyContext): { ok: boolean; failures: string[] } {
  const failures: string[] = [];
  const db = new DatabaseSync(context.targetDbPath, { readOnly: true, timeout: 2_000 });
  try {
    // 1. All 8 deliverable tables exist.
    const existingTables = new Set(listUserTables(db));
    for (const table of DELIVERABLE_TABLES) {
      if (!existingTables.has(table)) {
        failures.push(`Missing v0.2.0 table: ${table}`);
      }
    }

    // 2. Baseline history, user_version, and absence of retired 0.1.x migration evidence tables.
    const schema = loadV020BaselineSchema();
    for (const retired of SKIPPED_RETIRED_TABLES) {
      if (existingTables.has(retired)) {
        failures.push(`Retired 0.1.x table must not exist in v0.2.0 database: ${retired}`);
      }
    }
    const userVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (userVersion !== schema.expectedUserVersion) {
      failures.push(`Expected PRAGMA user_version=${schema.expectedUserVersion}, got ${userVersion}`);
    }
    const expectedMigrations = packagedMigrationFiles('control').map(file => file.name);
    const migrations = db.prepare('SELECT name FROM "__drizzle_migrations" ORDER BY id').all().map(r => String(r.name));
    if (migrations.length !== expectedMigrations.length || migrations.some((name, i) => name !== expectedMigrations[i])) {
      failures.push(`Unexpected __drizzle_migrations history: ${JSON.stringify(migrations)}`);
    }

    // 3. Zero 'dropped' rows remain in checklist_events.
    const droppedCount = Number(db.prepare("SELECT count(*) AS n FROM checklist_events WHERE kind = 'dropped'").get()!.n);
    if (droppedCount > 0) {
      failures.push(`checklist_events still contains ${droppedCount} legacy 'dropped' row(s)`);
    }

    // 4. Zero legacy artifact/pr entries remain (top-level or nested JSON inside composite fields).
    for (const [table, col] of [
      ['field_defs', 'id'],
      ['project_fields', 'field_id'],
      ['task_values', 'field_id'],
      ['task_value_versions', 'field_id'],
    ] as const) {
      const n = Number(db.prepare(`SELECT count(*) AS n FROM "${table}" WHERE "${col}" IN ('artifact', 'pr')`).get()!.n);
      if (n > 0) {
        failures.push(`${table} still contains ${n} legacy artifact/pr row(s)`);
      }
    }
    const targetSchemaFields = schemaFieldIds(db);
    for (const table of ['task_values', 'task_value_versions'] as const) {
      let nestedCount = 0;
      for (const row of db.prepare(`SELECT field_id, value FROM "${table}" WHERE value IS NOT NULL`).iterate()) {
        if (!targetSchemaFields.has(String(row.field_id))) continue;
        try {
          if (walkNestedLegacyKeys(JSON.parse(String(row.value)), '').extracted.length > 0) nestedCount++;
        } catch { /* non-JSON value */ }
      }
      if (nestedCount > 0) {
        failures.push(`${table} still contains ${nestedCount} row(s) with nested legacy artifact/pr keys`);
      }
    }

    // 5. All 7 Run ID columns contain only NULL or integer values (no lingering 'R...' strings).
    for (const spec of RUN_ID_INTEGER_COLUMNS) {
      const [table, col] = spec.split('.') as [string, string];
      const bad = Number(
        db.prepare(`SELECT count(*) AS n FROM "${table}" WHERE "${col}" IS NOT NULL AND typeof("${col}") <> 'integer'`).get()!.n,
      );
      if (bad > 0) {
        failures.push(`${spec} contains ${bad} non-integer Run ID value(s)`);
      }
    }

    // 6. Imported deliverable_versions invariant: source='import', run_id IS NULL, change IS NULL.
    if (existingTables.has('deliverable_versions')) {
      const invalidVersions = Number(
        db.prepare("SELECT count(*) AS n FROM deliverable_versions WHERE source <> 'import' OR run_id IS NOT NULL OR change IS NOT NULL").get()!.n,
      );
      if (invalidVersions > 0) {
        failures.push(`deliverable_versions has ${invalidVersions} imported row(s) violating source='import', run_id IS NULL, change IS NULL`);
      }
    }

    // 7. Count consistency with TransformSummary.
    if (existingTables.has('deliverables')) {
      const deliverablesCount = Number(db.prepare('SELECT count(*) AS n FROM deliverables').get()!.n);
      if (deliverablesCount !== context.summary.deliverablesCreated) {
        failures.push(`deliverables count mismatch: DB=${deliverablesCount}, summary=${context.summary.deliverablesCreated}`);
      }
    }
    if (existingTables.has('deliverable_versions')) {
      const versionsCount = Number(db.prepare('SELECT count(*) AS n FROM deliverable_versions').get()!.n);
      if (versionsCount !== context.summary.versionsCreated) {
        failures.push(`deliverable_versions count mismatch: DB=${versionsCount}, summary=${context.summary.versionsCreated}`);
      }
    }
    if (existingTables.has('version_parts')) {
      const partsCount = Number(db.prepare('SELECT count(*) AS n FROM version_parts').get()!.n);
      if (partsCount !== context.summary.partsCreated) {
        failures.push(`version_parts count mismatch: DB=${partsCount}, summary=${context.summary.partsCreated}`);
      }
    }

    // 8. Rebuildable derived tables are not migrated.
    // (Blob file digest and size parity against the `blobs` table is verified once in verify.ts.)
    if (existingTables.has('analysis_run_skills')) {
      const derivedRows = Number(db.prepare('SELECT count(*) AS n FROM analysis_run_skills').get()!.n);
      if (derivedRows > 0) {
        failures.push(`analysis_run_skills should be omitted on migration, found ${derivedRows} row(s)`);
      }
    }
  } finally {
    db.close();
  }

  return { ok: failures.length === 0, failures };
}

export const v020DataTransform: MigrateDataTransform = {
  id: 'v0.1.15-to-v0.2.0',
  transform: transformDatabaseV015ToV020,
  verify: verifyTransformedV020Database,
};
