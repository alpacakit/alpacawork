import type { DatabaseSync } from 'node:sqlite';
import { validTaskFileName } from '@alpacawork/contract/inputs';
import { DIFF_LIMITS, parseReportDiff, reportDiffHead } from '@alpacawork/contract/report-diff';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { attachmentLimit } from '../agents-settings.js';
import { eventsOf, foldChecklist } from './checklist-events.js';
import { githubPullRequestReference } from '../git-references.js';
import { prepareBlob, registerBlob } from './deliverable-blobs.js';
import { saveGitRef } from './git-refs.js';

type Crop = { label: string; versionId?: number; area?: readonly [number, number, number, number] };
export type VersionPart = { label: string; role: 'whole' | 'change' } & (
  { kind: 'file'; path: string; bytes: Uint8Array; source?: Crop } |
  { kind: 'commit'; ref: string; repo: string } |
  { kind: 'pr' | 'url'; ref: string });
export type VersionInput = { parts?: readonly VersionPart[]; drop?: readonly string[]; basedOn?: number; change?: string; addresses?: readonly string[] };
export type PreparedBlob = ReturnType<typeof prepareBlob>;
type PreparedPart = Exclude<VersionPart, { kind: 'file' }> | (Omit<Extract<VersionPart, { kind: 'file' }>, 'bytes'> & { blob: PreparedBlob; /** The pull request whose diff it holds. */ ref: string | null });
export type PreparedVersion = Omit<VersionInput, 'parts'> & { parts?: readonly PreparedPart[] };

const invalid = (message: string) => new Problem(PROBLEM_CODE.invalidInput, message);
const validLabel = (label: string) => typeof label === 'string' && !!label && !/[\s()<>\[\]#@=:,]/u.test(label);

export function validatePartSelection(parts: readonly (VersionPart | PreparedPart)[], drop: readonly string[] = []) {
  const labels = new Set<string>();
  for (const label of drop) {
    if (!validLabel(label) || labels.has(label)) throw invalid('Invalid or duplicate drop label');
    labels.add(label);
  }
  const wholePaths = new Set<string>();
  for (const part of parts) {
    if (part.role !== 'whole' && part.role !== 'change') throw invalid('Unknown part role');
    if (!validLabel(part.label) || labels.has(part.label)) throw invalid('Invalid or duplicate part label');
    labels.add(part.label);
    if (part.kind === 'file') {
      if (!validTaskFileName(part.path) || (part.role === 'whole' && wholePaths.has(part.path)))
        throw invalid('Invalid or repeated whole file path');
      if (part.role === 'whole') wholePaths.add(part.path);
      if (part.source && part.role !== 'change') throw invalid('A crop must be a change part');
    }
    if (part.kind === 'commit' && (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(part.ref) || !part.repo))
      throw invalid('A commit needs its full hash and repository');
    if ((part.kind === 'pr' || part.kind === 'url') && !/^https?:$/.test(URL.parse(part.ref)?.protocol ?? ''))
      throw invalid('An HTTP or HTTPS URL is required');
  }
}

/** A diff saved for a report says in its head which pull request it is of. */
function diffPullRequest(bytes: Uint8Array): string | null {
  if (bytes.length > DIFF_LIMITS.inputBytes) return null;
  const url = parseReportDiff(reportDiffHead(Buffer.from(bytes).toString('utf8')))?.source.url;
  return url ? githubPullRequestReference(url)?.ref ?? null : null;
}

/** Puts a part's file among the blobs, and reads from it what the part says of it. */
export const prepareFile = (root: string, bytes: Uint8Array, limit: number) => ({ blob: prepareBlob(root, bytes, limit), ref: diffPullRequest(bytes) });

export function prepareVersion(root: string, input: VersionInput): PreparedVersion {
  validatePartSelection(input.parts ?? [], input.drop);
  if (input.addresses?.some(reference => !/^C?[1-9]\d*$/.test(reference))) throw invalid('Invalid NG reference');
  const limit = input.parts?.some(part => part.kind === 'file') ? attachmentLimit(root) : 0;
  return { ...input, parts: input.parts?.map(part => {
    if (part.kind === 'commit') return { ...part, ref: part.ref.toLowerCase() };
    if (part.kind === 'pr') return { ...part, ref: githubPullRequestReference(part.ref)?.ref ?? part.ref };
    if (part.kind !== 'file') return part;
    const { bytes, ...descriptor } = part;
    return { ...descriptor, ...prepareFile(root, bytes, limit) };
  }) };
}
const contentColumns = ['kind','blob','path','ref','source_version_id','source_label','area_x','area_y','area_w','area_h'] as const;

export const partColumns = `v.role,v.label,v.ordinal,v.part_id,p.kind,p.blob,b.bytes,p.path,p.ref,g.remote AS repo,
  p.source_version_id,s.number AS source_number,s.deliverable_id AS source_deliverable,p.source_label,p.area_x,p.area_y,p.area_w,p.area_h`;
/** What `partColumns` reads from, beside the link `v`. */
export const partTables = `JOIN deliverable_parts p ON p.id=v.part_id LEFT JOIN blobs b ON b.digest=p.blob
  LEFT JOIN deliverable_versions s ON s.id=p.source_version_id LEFT JOIN git_refs g ON p.kind='commit' AND g.ref=p.ref`;
export type Part = ReturnType<typeof partsOf>[number];

export function partsOf(db: DatabaseSync, version: number) {
  return db.prepare(`SELECT ${partColumns} FROM version_parts v ${partTables} WHERE v.version_id=? ORDER BY v.ordinal`).all(version);
}

/** An item's last NG that counted, in the task that owns the deliverable: the checklist fold decides which one it is. */
function lastCountedNg(db: DatabaseSync, id: number, item: number) {
  const task = db.prepare('SELECT t.id,t.external_id FROM deliverables d JOIN tasks t ON t.id=d.task_id WHERE d.id=?').get(id);
  const seq = task && foldChecklist(eventsOf(db, String(task.id), item)).lastNgSeq.get(item);
  return seq === undefined || !task ? undefined : { seq, external_id: task.external_id };
}

export function appendVersion(db: DatabaseSync, id: number, input: PreparedVersion, run: number | null, at: string,
  authorizeTask: (task: string) => void) {
  if (!db.isTransaction) throw new Error('Adding a version requires a write transaction');
  const latest = db.prepare('SELECT id,number FROM deliverable_versions WHERE deliverable_id=? ORDER BY number DESC LIMIT 1').get(id);
  const base = input.basedOn === undefined ? latest :
    db.prepare('SELECT id,number FROM deliverable_versions WHERE deliverable_id=? AND number=?').get(id, input.basedOn);
  if (input.basedOn !== undefined && !base) throw invalid('Unknown base version');
  const number = Number(latest?.number ?? 0) + 1;
  const version = Number(db.prepare(`INSERT INTO deliverable_versions(deliverable_id,number,based_on,created_at,source,run_id,change)
    VALUES(?,?,?,?,?,?,?)`).run(id, number, base?.id ?? null, at, run === null ? 'person' : 'run', run, input.change ?? null).lastInsertRowid);
  const previous = new Map((base ? partsOf(db, Number(base.id)) : []).map(p => [String(p.label), p]));
  const incoming = new Map<string, PreparedPart>();
  const dropped = new Set(input.drop ?? []);
  for (const label of dropped) {
    if (previous.get(label)?.role !== 'whole') throw invalid('Unknown whole part to drop');
  }
  for (const part of input.parts ?? []) {
    if (part.role === 'change' && previous.get(part.label)?.role === 'whole')
      throw invalid('A change cannot replace a whole part with the same label');
    incoming.set(part.label, part);
  }
  const labels = new Set([...previous.keys()].filter(label => previous.get(label)!.role === 'whole' && !dropped.has(label)));
  for (const label of incoming.keys()) labels.add(label);
  const entries = [...labels].map((label, ordinal) => ({ label, ordinal, part: incoming.get(label), prior: previous.get(label) }));
  const paths = new Set<string>(), carried: string[] = [], changed: string[] = [];
  // Whole parts must exist before a crop can reference its source in this same version.
  const insertLink = db.prepare('INSERT INTO version_parts(version_id,role,label,ordinal,part_id) VALUES(?,?,?,?,?)');
  for (const role of ['whole', 'change'] as const) {
    for (const { label, ordinal, part, prior } of entries) {
      if ((part?.role ?? prior?.role) !== role) continue;
      const path = part ? (part.kind === 'file' ? part.path : null) : prior?.path;
      if (role === 'whole' && typeof path === 'string') {
        if (paths.has(path)) throw invalid('Invalid or repeated whole file path');
        paths.add(path);
      }
      let partId = prior?.part_id;
      if (part) {
        const source = part.kind === 'file' ? part.source : undefined;
        if (source?.versionId !== undefined && source.versionId !== version) {
          const sourceTask = db.prepare(`SELECT t.external_id FROM deliverable_versions v JOIN deliverables d ON d.id=v.deliverable_id
            JOIN tasks t ON t.id=d.task_id WHERE v.id=?`).get(source.versionId);
          if (!sourceTask) throw invalid('The source version does not exist');
          authorizeTask(String(sourceTask.external_id));
        }
        if (part.kind === 'commit') saveGitRef(db, { ref: part.ref, remote: part.repo });
        const values = [part.kind, part.kind === 'file' ? registerBlob(db, part.blob, at) : null,
          path ?? null, part.ref,
          source ? source.versionId ?? version : null, source?.label ?? null, ...(source?.area ?? [null,null,null,null])];
        if (!prior || contentColumns.some((key, i) => prior[key] !== values[i])) {
          partId = db.prepare(`INSERT INTO deliverable_parts(kind,blob,path,ref,source_version_id,source_label,area_x,area_y,area_w,area_h)
            VALUES(?,?,?,?,?,?,?,?,?,?)`).run(...values).lastInsertRowid;
        }
      }
      insertLink.run(version, role, label, ordinal, partId!);
      (partId === prior?.part_id ? carried : changed).push(label);
    }
  }
  const intervening = run === null ? [] : db.prepare(`SELECT number,run_id FROM deliverable_versions
    WHERE deliverable_id=? AND number > (SELECT max(number) FROM deliverable_versions
      WHERE run_id=? AND deliverable_id=? AND number<?) AND number<? AND run_id IS NOT ? ORDER BY number`)
    .all(id, run, id, number, number, run).map(row => ({ number: Number(row.number), run: row.run_id === null ? null : Number(row.run_id) }));
  const addressed = new Set<number>();
  for (const reference of input.addresses ?? []) {
    const event = /^C[1-9]\d*$/.test(reference) ? lastCountedNg(db, id, Number(reference.slice(1)))
      : db.prepare(`SELECT e.seq,t.external_id FROM checklist_events e JOIN tasks t
      ON t.id=e.task_id WHERE e.seq=? AND e.kind='ng'`).get(Number(reference));
    if (!event) throw invalid('The referenced NG does not exist');
    authorizeTask(String(event.external_id));
    addressed.add(Number(event.seq));
  }
  for (const seq of addressed) db.prepare('INSERT INTO version_addresses(version_id,event_seq) VALUES(?,?)').run(version, seq);
  return { id, number, addresses: [...addressed], intervening, basedOn: base ? Number(base.number) : null, carried, changed };
}
