import type { DatabaseSync } from 'node:sqlite';
import { validTaskFileName } from '@alpacawork/contract/inputs';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { attachmentLimit } from '../agents-settings.js';
import { putBlob } from './deliverable-blobs.js';

type Crop = { label: string; versionId?: number; area?: readonly [number, number, number, number] };
export type VersionPart = { label: string; role: 'whole' | 'change' } & (
  { kind: 'file'; path: string; bytes: Uint8Array; source?: Crop } |
  { kind: 'commit'; ref: string; repo: string } |
  { kind: 'pr' | 'url'; ref: string });
export type VersionInput = { parts?: readonly VersionPart[]; drop?: readonly string[]; basedOn?: number; change?: string };
const invalid = (message: string) => new Problem(PROBLEM_CODE.invalidInput, message);
const validLabel = (label: string) => typeof label === 'string' && !!label && !/[\s()<>\[\]#@=:,]/u.test(label);
const contentColumns = ['kind','blob','path','ref','repo','source_version_id','source_label','area_x','area_y','area_w','area_h'] as const;

export function partsOf(db: DatabaseSync, version: number) {
  return db.prepare(`SELECT v.role,v.label,v.ordinal,v.part_id,p.kind,p.blob,p.path,p.ref,p.repo,
    p.source_version_id,p.source_label,p.area_x,p.area_y,p.area_w,p.area_h FROM version_parts v
    JOIN deliverable_parts p ON p.id=v.part_id WHERE v.version_id=? ORDER BY v.ordinal`).all(version);
}

export function appendVersion(root: string, db: DatabaseSync, id: number, input: VersionInput, run: number | null, at: string,
  authorizeSource: (version: number) => void) {
  if (!db.isTransaction) throw new Error('Adding a version requires a write transaction');
  const latest = db.prepare('SELECT id,number FROM deliverable_versions WHERE deliverable_id=? ORDER BY number DESC LIMIT 1').get(id);
  const base = input.basedOn === undefined ? latest :
    db.prepare('SELECT id,number FROM deliverable_versions WHERE deliverable_id=? AND number=?').get(id, input.basedOn);
  if (input.basedOn !== undefined && !base) throw invalid('Unknown base version');
  const number = Number(latest?.number ?? 0) + 1;
  const version = Number(db.prepare(`INSERT INTO deliverable_versions(deliverable_id,number,based_on,created_at,source,run_id,change)
    VALUES(?,?,?,?,?,?,?)`).run(id, number, base?.id ?? null, at, run === null ? 'person' : 'run', run, input.change ?? null).lastInsertRowid);
  const previous = new Map((base ? partsOf(db, Number(base.id)) : []).map(p => [String(p.label), p]));
  const incoming = new Map<string, VersionPart>();
  const dropped = new Set(input.drop ?? []);
  for (const label of dropped) {
    if (!validLabel(label) || previous.get(label)?.role !== 'whole') throw invalid('Unknown whole part to drop');
  }
  for (const part of input.parts ?? []) {
    if (part.role !== 'whole' && part.role !== 'change') throw invalid('Unknown part role');
    if (!validLabel(part.label) || incoming.has(part.label) || dropped.has(part.label)) throw invalid('Invalid or duplicate part label');
    incoming.set(part.label, part);
  }
  const labels = new Set([...previous.keys()].filter(label => previous.get(label)!.role === 'whole' && !dropped.has(label)));
  for (const label of incoming.keys()) labels.add(label);
  const entries = [...labels].map((label, ordinal) => ({ label, ordinal, part: incoming.get(label), prior: previous.get(label) }));
  const paths = new Set<string>(), carried: string[] = [], changed: string[] = [];
  const limit = attachmentLimit(root);
  // Whole parts must exist before a crop can reference its source in this same version.
  const insertLink = db.prepare('INSERT INTO version_parts(version_id,role,label,ordinal,part_id) VALUES(?,?,?,?,?)');
  for (const role of ['whole', 'change'] as const) {
    for (const { label, ordinal, part, prior } of entries) {
      if ((part?.role ?? prior?.role) !== role) continue;
      const path = part ? (part.kind === 'file' ? part.path : null) : prior?.path;
      if (typeof path === 'string') {
        if (!validTaskFileName(path) || role === 'whole' && paths.has(path)) throw invalid('Invalid or repeated whole file path');
        if (role === 'whole') paths.add(path);
      }
      let partId = prior?.part_id;
      if (part) {
        const source = part.kind === 'file' ? part.source : undefined;
        if (source && role !== 'change') throw invalid('A crop must be a change part');
        if (source?.versionId !== undefined && source.versionId !== version) authorizeSource(source.versionId);
        if (part.kind === 'commit' && (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(part.ref) || !part.repo))
          throw invalid('A commit needs its full hash and repository');
        if ((part.kind === 'pr' || part.kind === 'url') && !/^https?:$/.test(URL.parse(part.ref)?.protocol ?? ''))
          throw invalid('An HTTP or HTTPS URL is required');
        const values = [part.kind, part.kind === 'file' ? putBlob(root, db, part.bytes, limit, at) : null,
          path ?? null, part.kind === 'file' ? null : part.ref, part.kind === 'commit' ? part.repo : null,
          source ? source.versionId ?? version : null, source?.label ?? null, ...(source?.area ?? [null,null,null,null])];
        if (!prior || contentColumns.some((key, i) => prior[key] !== values[i])) {
          partId = db.prepare(`INSERT INTO deliverable_parts(kind,blob,path,ref,repo,source_version_id,source_label,area_x,area_y,area_w,area_h)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(...values).lastInsertRowid;
        }
      }
      insertLink.run(version, role, label, ordinal, partId!);
      (partId === prior?.part_id ? carried : changed).push(label);
    }
  }
  const intervening = run === null ? [] : db.prepare(`SELECT number,run_id FROM deliverable_versions
    WHERE deliverable_id=? AND number > (SELECT max(number) FROM deliverable_versions
      WHERE run_id=? AND deliverable_id=? AND number<?) AND number<? AND run_id<>? ORDER BY number`)
    .all(id, run, id, number, number, run).map(row => ({ number: Number(row.number), run: Number(row.run_id) }));
  return { id, number, intervening, basedOn: base ? Number(base.number) : null, carried, changed };
}
