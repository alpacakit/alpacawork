import type { DatabaseSync } from 'node:sqlite';
import { deliverableReference, mapDeliverableLinks } from '@alpacawork/contract/report-media';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { projectIdOf } from './authorize.js';

/** Resolve references against the same transaction as the text being saved. */
export function resolveDeliverableText(db: DatabaseSync, task: string, text: string, pin = true): string {
  const invalid = (message: string, reference: string) => new Problem(PROBLEM_CODE.invalidInput, message, undefined,
    { reason: { kind: 'deliverable_reference_invalid', reference } });
  return mapDeliverableLinks(text, (href, image) => {
    const ref = deliverableReference(href);
    if (!ref) throw invalid('Invalid deliverable reference: ' + href, href);
    const id = Number(ref.id.slice(1));
    const visible = db.prepare(`SELECT 1 FROM deliverables d JOIN tasks owner ON owner.id=d.task_id
      JOIN tasks reader ON reader.external_id=?
      WHERE d.id=? AND ${projectIdOf('owner')}=${projectIdOf('reader')}`).get(task, id);
    if (!visible) throw invalid('Deliverable is unavailable: ' + ref.id, href);
    const version = (n?: number) => n ? db.prepare('SELECT id,number FROM deliverable_versions WHERE deliverable_id=? AND number=?').get(id,n)
      : db.prepare('SELECT id,number FROM deliverable_versions WHERE deliverable_id=? ORDER BY number DESC LIMIT 1').get(id);
    const selected = version(ref.version);
    if (!selected) {
      if (image || ref.version || ref.part) throw invalid(ref.id + (ref.version ? ' does not have that version' : ' has no version yet'), href);
      return href;
    }
    if (ref.against && !version(ref.against)) throw invalid('Unknown comparison version: ' + href, href);
    if (ref.part && !db.prepare('SELECT 1 FROM version_parts WHERE version_id=? AND label=?').get(selected.id!,ref.part))
      throw invalid('Unknown deliverable part: ' + href, href);
    return pin && !ref.version ? href.replace(ref.id, ref.id + '@' + selected.number) : href;
  });
}

export function resolveMarkdownFields<T>(value: T, rewrite: (s: string) => string): T {
  if (typeof value === 'string') return rewrite(value) as T;
  if (Array.isArray(value)) return value.map(v => resolveMarkdownFields(v, rewrite)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) =>
    [k, resolveMarkdownFields(v, rewrite)])) as T;
  return value;
}

/** Unchanged fields retain their saved references when another value is edited. */
export function validateChangedTaskValues(db: DatabaseSync, task: string, previous: Record<string, unknown>,
  next: Record<string, unknown>) {
  for (const [field, value] of Object.entries(next)) {
    if (JSON.stringify(previous[field]) !== JSON.stringify(value))
      resolveMarkdownFields(value, text => resolveDeliverableText(db, task, text, false));
  }
}

/** Replay uses the originally accepted versions even if newer versions now exist. */
export function matchesSavedText(saved: string | null, input: string | null): boolean {
  if (saved === input) return true;
  if (!saved || !input) return false;
  const destinations: string[] = [];
  mapDeliverableLinks(saved, href => { destinations.push(href); return href; });
  let index = 0;
  return saved === mapDeliverableLinks(input, href => {
    const expected = destinations[index++];
    const ref = deliverableReference(href);
    const version = expected && deliverableReference(expected)?.version;
    return ref && !ref.version && version ? href.replace(ref.id, ref.id + '@' + version) : href;
  });
}
