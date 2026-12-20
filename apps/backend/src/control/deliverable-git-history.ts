import { closeSync, constants, fstatSync, readSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { HistoryGit } from '@alpacawork/contract';
import { DIFF_LIMITS, parseReportDiff, reportDiffHead } from '@alpacawork/contract/report-diff';
import { digestBytes, hasCode, platform } from '@alpacawork/core';
import {
  commitTitle, commitUrl, githubPullRequestReference, pullRequestReference,
} from '../git-references.js';
import type { Caller } from './authorize.js';
import { recordGitHistory } from './change-history.js';
import { blobDirectory } from './deliverable-blobs.js';

export type DeliverableGitPart = {
  kind: string;
  label: string;
  role?: string;
  ref?: string | null;
  repo?: string | null;
  blob?: { digest: string; bytes: number };
};

const REPORT_DIFF_MAGIC = Buffer.from('# alpacawork-diff 1\n');
const REPORT_DIFF_HEAD_BYTES = 64 * 1024;
const blobDigest = /^[a-f0-9]{64}$/;

function readPreparedReportDiff(root: string, blob: { digest: string; bytes: number },
  read: (fd: number, size: number) => string | null): string | null {
  if (!blobDigest.test(blob.digest) || !Number.isSafeInteger(blob.bytes) || blob.bytes < REPORT_DIFF_MAGIC.length || blob.bytes > DIFF_LIMITS.inputBytes)
    return null;
  const path = join(blobDirectory(root), blob.digest.slice(0, 2), blob.digest);
  let fd: number;
  try { fd = platform.files.openNoFollow(path, constants.O_RDONLY); }
  catch (error) {
    if (hasCode(error, 'ENOENT') || hasCode(error, 'ELOOP') || hasCode(error, 'ENOTDIR')) return null;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== blob.bytes) return null;
    const prefix = Buffer.alloc(REPORT_DIFF_MAGIC.length);
    if (readSync(fd, prefix, 0, prefix.length, 0) !== prefix.length || !prefix.equals(REPORT_DIFF_MAGIC)) return null;
    return read(fd, blob.bytes);
  } finally { closeSync(fd); }
}

function readPrefix(fd: number, length: number): Buffer | null {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < bytes.length) {
    const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
    if (!count) return null;
    offset += count;
  }
  return bytes;
}

function decodeReportDiff(bytes: Buffer): string | null {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return null; }
}

function preparedReportDiffText(root: string, blob: { digest: string; bytes: number }): string | null {
  return readPreparedReportDiff(root, blob, (fd, size) => {
    const bytes = readPrefix(fd, size);
    return bytes && digestBytes(bytes) === blob.digest ? decodeReportDiff(bytes) : null;
  });
}

/** The source is the first record of a prepared diff, before file names and patch text. */
function preparedReportDiffSource(root: string, blob: { digest: string; bytes: number }): string | null {
  return readPreparedReportDiff(root, blob, (fd, size) => {
    const bytes = readPrefix(fd, Math.min(size, REPORT_DIFF_HEAD_BYTES));
    if (!bytes) return null;
    const end = bytes.indexOf(0x0a, REPORT_DIFF_MAGIC.length);
    if (end < 0 && bytes.length !== size) return null;
    return decodeReportDiff(bytes.subarray(0, end < 0 ? bytes.length : end));
  });
}

export type FilePartReportDiff = {
  reference: NonNullable<ReturnType<typeof githubPullRequestReference>>;
  text: string;
};
export type FilePartReportDiffCache = Map<string, FilePartReportDiff | null>;
export type FilePartPullRequestCache = Map<string, FilePartReportDiff['reference'] | null>;

/** A report diff attached as a whole file part, read and verified in full only when its text is needed. */
export function filePartReportDiff(root: string, part: DeliverableGitPart, cache: FilePartReportDiffCache): FilePartReportDiff | null {
  if (part.role !== 'whole' || !part.blob) return null;
  const digest = part.blob.digest;
  let found = cache.get(digest);
  if (found === undefined) {
    const text = preparedReportDiffText(root, part.blob);
    const url = text === null ? null : parseReportDiff(reportDiffHead(text))?.source.url ?? null;
    const reference = url === null ? null : githubPullRequestReference(url);
    found = text === null || reference === null ? null : { reference, text };
    cache.set(digest, found);
  }
  return found;
}

/** A report diff attached as a whole file part names its pull request from its header alone. */
export function filePartPullRequest(root: string, part: DeliverableGitPart,
  cache: FilePartPullRequestCache): FilePartReportDiff['reference'] | null {
  if (part.role !== 'whole' || !part.blob) return null;
  const digest = part.blob.digest;
  let reference = cache.get(digest);
  if (reference === undefined) {
    const header = preparedReportDiffSource(root, part.blob);
    const url = header === null ? null : parseReportDiff(header)?.source.url ?? null;
    reference = url === null ? null : githubPullRequestReference(url);
    cache.set(digest, reference);
  }
  return reference;
}

/** The file-part fields a database row carries, shaped for the prepared report-diff reader. */
export function filePartFromRow(row: Record<string, unknown>): DeliverableGitPart {
  const bytes = row.bytes === null || row.bytes === undefined ? Number.NaN : Number(row.bytes);
  const blob = typeof row.blob === 'string' && Number.isSafeInteger(bytes) && bytes >= 0
    ? { digest: row.blob, bytes } : undefined;
  return {
    kind: String(row.kind ?? ''), label: String(row.label ?? ''),
    ...(typeof row.role === 'string' ? { role: row.role } : {}),
    ...(typeof row.ref === 'string' ? { ref: row.ref } : {}),
    ...(typeof row.repo === 'string' ? { repo: row.repo } : {}),
    ...(blob ? { blob } : {}),
  };
}

/** The stable actor text shared by change-history writers. */
export function historyActor(caller: Caller): string {
  if (caller.kind === 'human') return 'human';
  if (caller.kind === 'coordinator') return 'coordinator';
  if (caller.kind === 'run') return 'run';
  return 'automation';
}

function deliverableScope(db: DatabaseSync, id: number): { task: string; project: string } {
  const row = db.prepare(`SELECT t.external_id AS task, p.external_id AS project
    FROM deliverables d JOIN tasks t ON t.id=d.task_id
    JOIN tasks p ON p.id=coalesce(t.project_task_id,t.id) WHERE d.id=?`).get(id);
  if (!row) throw new Error(`Deliverable disappeared: D${id}`);
  return { task: String(row.task), project: String(row.project) };
}

export type DeliverableGitHistoryInput = {
  root: string;
  deliverableId: number;
  version: number;
  /** Parts this save added or replaced; inherited parts are not in this list. */
  changed: readonly string[];
  parts: readonly DeliverableGitPart[];
  at: string;
  caller: Caller;
};

/**
 * Record only the commit and pull-request references added by this deliverable version, at the version's save time.
 * A PR saved as a report-diff file keeps its existing diff part and is recognized from that prepared blob's header.
 * The save transaction owns both the version and these references; an inherited part keeps its earlier reference.
 */
export function recordDeliverableGitHistory(db: DatabaseSync, input: DeliverableGitHistoryInput): void {
  if (!db.isTransaction) throw new Error('Recording deliverable Git references requires a write transaction');
  const changed = new Set(input.changed);
  const selected = input.parts.filter(part => changed.has(part.label) && (
    part.kind === 'commit' || part.kind === 'pr' || (part.kind === 'file' && part.role === 'whole' && part.blob)));
  if (!selected.length) return;
  const scope = deliverableScope(db, input.deliverableId);
  const actor = historyActor(input.caller);
  const deliverable = `D${input.deliverableId}`;
  const at = Date.parse(input.at);
  if (!Number.isFinite(at)) throw new Error(`Invalid deliverable save time: ${input.at}`);
  const files: FilePartPullRequestCache = new Map();
  for (const part of selected) {
    let git: HistoryGit, title: string;
    if (part.kind === 'commit') {
      const ref = String(part.ref ?? '').toLowerCase();
      git = { type: 'commit', ref, url: commitUrl(part.repo, ref), status: 'unknown',
        deliverable, version: input.version, part: part.label };
      title = commitTitle(ref);
    } else if (part.kind === 'pr') {
      const reference = pullRequestReference(String(part.ref ?? ''));
      git = { type: 'pr', ref: reference.ref, url: reference.url, status: 'unknown',
        deliverable, version: input.version, part: part.label };
      title = reference.title;
    } else {
      const reference = filePartPullRequest(input.root, part, files);
      if (!reference) continue;
      git = { type: 'pr', ref: reference.ref, url: reference.url, status: 'unknown',
        deliverable, version: input.version, part: part.label };
      title = reference.title;
    }
    recordGitHistory(db, { at, project: scope.project, actor, task: scope.task, title, git });
  }
}
