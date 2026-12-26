import { TASK_ID_PATTERN, parseTaskId } from "@alpacawork/contract";
import { deliverableReference, type DeliverableReference } from "@alpacawork/contract/report-media";

type DeliverableEntity = { kind: "deliverable"; text: string } & DeliverableReference;
export type EntityReference = DeliverableEntity | { kind: "task" | "check" | "automation"; id: string };

const NUMBER = "[1-9][0-9]{0,8}";
const CHECK = 'K' + NUMBER;
const AUTOMATION = 'A' + NUMBER;
const DELIVERABLE = 'D' + NUMBER + '(?:@' + NUMBER + '(?:\\.\\.' + NUMBER + ')?)?';
const ENTITY = '(?:' + [TASK_ID_PATTERN, DELIVERABLE, CHECK, AUTOMATION].join('|') + ')';
const checkId = new RegExp('^' + CHECK + '$');
const automationId = new RegExp('^' + AUTOMATION + '$');
const deliverableId = new RegExp('^' + DELIVERABLE + '$');

export const isDeliverableReferenceText = (text: string) => deliverableId.test(text);

/** An explicit destination may also name a deliverable part or display mode. */
export function parseEntityReference(written: string): EntityReference | null {
  if (parseTaskId(written)) return { kind: "task", id: written };
  if (checkId.test(written)) return { kind: "check", id: written };
  if (automationId.test(written)) return { kind: "automation", id: written };
  const scheme = "deliverable:";
  const href = isDeliverableReferenceText(written) ? scheme + written : written;
  const ref = deliverableReference(href);
  return ref ? { kind: "deliverable", text: href.slice(scheme.length).split(/[?#]/, 1)[0]!, ...ref } : null;
}

// A slash can join two complete references. The outer boundaries keep paths, filenames and invalid version suffixes intact.
const word = "\\w\\p{Script=Latin}\\p{Nd}\\p{Mark}";
const references = new RegExp(
  '(?<![' + word + '/\\\\.@-])(' + ENTITY + ')(?:/(' + ENTITY + '))?(?![' + word + '/\\\\@-]|\\.[.\\w\\p{L}/\\\\@])', 'gu',
);

/** References in prose after URLs, paths and code have been accounted for by the caller. */
export function entityReferences(text: string) {
  const found: { index: number; length: number; captured: string }[] = [];
  for (const match of text.matchAll(references)) {
    const first = match[1]!, second = match[2];
    found.push({ index: match.index, length: first.length, captured: first });
    if (second) found.push({ index: match.index + first.length + 1, length: second.length, captured: second });
  }
  return found;
}
