import type { DatabaseSync } from 'node:sqlite';
import { partColumns, type Part } from './deliverable-versions.js';

export type PairStatus = 'changed' | 'unchanged' | 'added' | 'removed';
export type EarlierPart = { version: number; same: boolean; part: Part };

/**
 * The comparison status a part has when an earlier version is taken into account: a part absent from the comparison
 * base counts as changed when its earlier version differs, and unchanged when it holds the same content.
 */
export function effectiveStatus(status: PairStatus, earlier?: Pick<EarlierPart, 'same'> | null): PairStatus {
  if (status === 'added' && earlier) return earlier.same ? 'unchanged' : 'changed';
  return status;
}

/** Whether the two parts with the same label hold the same content. Different kinds always differ. */
export function classifyPair(from: Part | null, to: Part | null): PairStatus {
  if (!from) return 'added';
  if (!to) return 'removed';
  if (from.kind !== to.kind) return 'changed';
  switch (from.kind) {
    case 'file':
      return from.blob === to.blob ? 'unchanged' : 'changed';
    case 'commit':
      return from.ref === to.ref && from.repo === to.repo ? 'unchanged' : 'changed';
    case 'url':
    case 'pr':
      return from.ref === to.ref ? 'unchanged' : 'changed';
    default:
      return 'changed';
  }
}

/** Compare whole parts when either version has one; otherwise compare the version's own change parts. */
export function comparedRole(left: readonly Part[], right: readonly Part[]): 'whole' | 'change' {
  return left.some(part => part.role === 'whole') || right.some(part => part.role === 'whole') ? 'whole' : 'change';
}

/**
 * For added labels, the newest earlier version (by version number, not by base line) with the same label in the
 * compared role. One query covers every label; the first row per label is its latest version.
 */
export function earlierOf(db: DatabaseSync, deliverableId: number, from: number, to: number,
  role: 'whole' | 'change', labels: readonly string[], toParts: ReadonlyMap<string, Part>): Map<string, EarlierPart> {
  if (!labels.length) return new Map();
  const rows = db.prepare(`SELECT ${partColumns},dv.number AS earlier_number
    FROM version_parts v
    JOIN deliverable_versions dv ON dv.id = v.version_id
    JOIN deliverable_parts p ON p.id = v.part_id
    LEFT JOIN blobs b ON b.digest = p.blob
    LEFT JOIN deliverable_versions s ON s.id = p.source_version_id
    WHERE dv.deliverable_id = ? AND dv.number < ? AND dv.number <> ?
      AND v.role = ? AND v.label IN (SELECT value FROM json_each(?))
    ORDER BY v.label, dv.number DESC`).all(deliverableId, to, from, role, JSON.stringify(labels));
  const found = new Map<string, EarlierPart>();
  for (const row of rows) {
    const label = String(row.label);
    if (found.has(label)) continue;
    const target = toParts.get(label);
    if (!target) continue;
    const { earlier_number: earlierNumber, ...part } = row;
    const candidate = part as Part;
    found.set(label, { version: Number(earlierNumber), same: classifyPair(candidate, target) === 'unchanged', part: candidate });
  }
  return found;
}
