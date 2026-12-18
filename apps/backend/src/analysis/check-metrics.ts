import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { checklistId, type ChecklistItem } from '@alpacawork/contract';
import type { AnalysisCheckSubject, AnalysisCheckVerdict, AnalysisTasksProcessView } from '@alpacawork/contract/analysis';
import { eventsOf, foldChecklist, type ChecklistEvent } from '../control/checklist-events.js';
import type { TaskNode, Unit } from './facts.js';
import { perAcceptedTask } from '@alpacawork/contract/analysis';
import { accumulatorAt } from './daily-metrics.js';
import type { Slices } from './slices.js';

export type AcceptedUnit = { unit: Unit; at: number };
type Verdict = Extract<ChecklistEvent, { kind: 'ok' | 'ng' }>;
type Ref = { id: string; version: number; ref: string };
type VerdictRefs = { hasSubject: boolean; subjects: Ref[]; evidence: string[] };
type SeenVerdict = { event: Verdict; counted: boolean; links: VerdictRefs };
export type AcceptedCheck = {
  unit: Unit; task: string; item: ChecklistItem; key: string; verdicts: SeenVerdict[];
};
type Checks = AnalysisTasksProcessView['checks'];
export type CheckMetric = 'firstNg' | 'regressed' | 'repeated';
type AcceptedTask = { node: TaskNode; accepted: AcceptedUnit };

const isVerdict = (event: ChecklistEvent): event is Verdict => event.kind === 'ng' || event.kind === 'ok';
const noRefs = { hasSubject: false, subjects: [], evidence: [] };
const linkLookup = (event: Verdict, links: ReadonlyMap<number, VerdictRefs>) => links.get(event.seq) ?? noRefs;

function keyOf(task: string, item: ChecklistItem) {
  return item.source.kind === 'catalog' ? item.source.check : `${task}:${item.id}`;
}

export function checksAtAcceptance(events: readonly ChecklistEvent[], at: number, task: string,
  links: ReadonlyMap<number, VerdictRefs> = new Map(), check?: string) {
  const before: ChecklistEvent[] = [], after: ChecklistEvent[] = [];
  for (const event of events) (Date.parse(event.at) <= at ? before : after).push(event);
  const folded = foldChecklist(before);
  const verdicts = new Map<string, SeenVerdict[]>();
  for (const event of before) if (isVerdict(event)) {
    accumulatorAt(verdicts, checklistId(event.item), () => []).push({
      event, counted: folded.counted.has(event.seq), links: linkLookup(event, links),
    });
  }
  const items = folded.items.flatMap(item => {
    const key = keyOf(task, item);
    return check && key !== check ? [] : [{ item, key, verdicts: verdicts.get(item.id) ?? [] }];
  });
  return { items,
    addedAfterAcceptance: after.filter(event => event.kind === 'added').length,
    verdictsAfterAcceptance: after.filter(isVerdict).length };
}

function verdictLinkQuery(db: DatabaseSync, includeRefs: boolean) {
  return db.prepare(includeRefs ? `SELECT vv.event_seq, vv.role, dv.deliverable_id, dv.number, p.external_id AS project, t.lifecycle, p.lifecycle AS project_lifecycle
    FROM json_each(?) selected JOIN verdict_versions vv ON vv.event_seq=selected.value
    JOIN deliverable_versions dv ON dv.id=vv.version_id JOIN deliverables d ON d.id=dv.deliverable_id
    JOIN tasks t ON t.id=d.task_id LEFT JOIN tasks p ON p.id=t.project_task_id
    ORDER BY vv.event_seq,dv.deliverable_id,dv.number`
    : `SELECT DISTINCT vv.event_seq, vv.role FROM json_each(?) selected
      JOIN verdict_versions vv ON vv.event_seq=selected.value WHERE vv.role='subject'`);
}

function verdictLinks(query: StatementSync, seqs: readonly number[], includeRefs: boolean, allows: (project: string) => boolean) {
  const links = new Map<number, VerdictRefs>();
  if (!seqs.length) return links;
  for (const row of query.iterate(JSON.stringify(seqs))) {
    const found = accumulatorAt(links, Number(row.event_seq), (): VerdictRefs => ({ hasSubject: false, subjects: [], evidence: [] }));
    if (row.role === 'subject') found.hasSubject = true;
    if (!includeRefs || row.lifecycle === 'deleted' || row.project_lifecycle === 'deleted' || !allows(String(row.project))) continue;
    const id = 'D' + row.deliverable_id, version = Number(row.number), ref = `${id}@${version}`;
    if (row.role === 'subject') found.subjects.push({ id, version, ref });
    else found.evidence.push(ref);
  }
  return links;
}

export async function readAcceptedChecks(db: DatabaseSync, tasks: readonly AcceptedTask[],
  allows: (project: string) => boolean, slices: Slices, { check, refs = false, task }: {
    check?: string; refs?: boolean; task?: string;
  } = {}) {
  const items: AcceptedCheck[] = [];
  const linkQuery = verdictLinkQuery(db, refs);
  let addedAfterAcceptance = 0, verdictsAfterAcceptance = 0;
  for (const { node, accepted } of tasks) {
    if (task && task !== node.id && task !== accepted.unit.node.id) continue;
    const events = eventsOf(db, node.internal);
    const checkItems = check ? new Set(events.flatMap(event => event.kind === 'added' &&
      (event.detail.source.kind === 'catalog' ? event.detail.source.check : `${node.id}:${checklistId(event.item)}`) === check
      ? [event.item] : [])) : null;
    const selected = checkItems ? events.filter(event => checkItems.has(event.item)) : events;
    const seqs = selected.flatMap(event => isVerdict(event) && Date.parse(event.at) <= accepted.at ? [event.seq] : []);
    const links = verdictLinks(linkQuery, seqs, refs, allows);
    const snapshot = checksAtAcceptance(selected, accepted.at, node.id, links, check);
    for (const item of snapshot.items) items.push({ ...item, task: node.id, unit: accepted.unit });
    addedAfterAcceptance += snapshot.addedAfterAcceptance;
    verdictsAfterAcceptance += snapshot.verdictsAfterAcceptance;
    if (slices.due) await slices.pause();
  }
  return { items, addedAfterAcceptance, verdictsAfterAcceptance };
}

export const countedVerdicts = ({ verdicts }: AcceptedCheck) => verdicts.filter(verdict => verdict.counted);
export const activeCheck = ({ item }: AcceptedCheck) => item.status !== 'excluded';

export function checkPattern(verdicts: readonly SeenVerdict[]) {
  let ng = 0, sawOk = false, regressed = false, withSubject = 0, withNote = 0;
  for (const { event, links } of verdicts) {
    if (event.kind === 'ok') { sawOk = true; continue; }
    ng++;
    regressed ||= sawOk;
    withSubject += Number(links.hasSubject);
    withNote += Number(Boolean(event.detail.note?.trim()));
  }
  return { ng, firstNg: Number(verdicts[0]?.event.kind === 'ng'), regressed: Number(regressed), repeated: Number(ng >= 2),
    withSubject, withNote };
}

class CheckCounts {
  private readonly regressedTasks = new Set<string>();
  private readonly values = { active: 0, judged: 0, unreached: 0, firstNg: 0, regressed: 0, repeated: 0, ngItems: 0,
    verdicts: 0, ng: 0, excluded: 0, excludedWithNg: 0, withSubject: 0, withoutSubject: 0, withNote: 0 };

  add(check: AcceptedCheck) {
    const verdicts = countedVerdicts(check), pattern = checkPattern(verdicts), counts = this.values;
    if (!activeCheck(check)) {
      counts.excluded++;
      counts.excludedWithNg += Number(pattern.ng > 0);
      return;
    }
    counts.active++;
    counts.judged += Number(verdicts.length > 0);
    counts.unreached += Number(verdicts.length === 0);
    counts.firstNg += pattern.firstNg;
    counts.regressed += pattern.regressed;
    if (pattern.regressed) this.regressedTasks.add(check.task);
    counts.repeated += pattern.repeated;
    counts.ngItems += Number(pattern.ng > 0);
    counts.verdicts += verdicts.length;
    counts.ng += pattern.ng;
    counts.withSubject += pattern.withSubject;
    counts.withoutSubject += pattern.ng - pattern.withSubject;
    counts.withNote += pattern.withNote;
  }

  totals(): Checks['counts'] {
    const c = this.values;
    return { ...c, regressedTasks: this.regressedTasks.size, firstNgRate: perAcceptedTask(c.firstNg, c.judged),
      regressedRate: perAcceptedTask(c.regressed, c.judged), repeatedRate: perAcceptedTask(c.repeated, c.ngItems), ngRate: perAcceptedTask(c.ng, c.verdicts) };
  }
}

export async function summarizeChecks(items: readonly AcceptedCheck[], order: CheckMetric, slices: Slices) {
  const total = new CheckCounts();
  const byKey = new Map<string, { latest: AcceptedCheck; counts: CheckCounts }>();
  for (const check of items) {
    total.add(check);
    const group = accumulatorAt(byKey, check.key, () => ({ latest: check, counts: new CheckCounts() }));
    group.counts.add(check);
    if (Date.parse(check.unit.outcome.acceptedAt!) > Date.parse(group.latest.unit.outcome.acceptedAt!)) group.latest = check;
    if (slices.due) await slices.pause();
  }
  const rows = [...byKey].map(([key, { latest, counts }]) => ({
    key, label: latest.item.text, category: latest.item.path, ...counts.totals(),
  })).sort((a, b) => b[order] - a[order] || a.key.localeCompare(b.key, 'en', { numeric: true }));
  return { counts: total.totals(), rows };
}

type ItemWithVerdicts = Pick<AcceptedCheck, 'task' | 'item' | 'key'>;
export function verdictRow(item: ItemWithVerdicts, { event, links, counted }: SeenVerdict): AnalysisCheckVerdict {
  return { task: item.task, item: item.item.id, check: item.key, text: item.item.text,
    event: event.seq, at: event.at, run: event.run, verdict: event.kind, note: event.detail.note ?? null,
    hasSubject: links.hasSubject, counted };
}

/** One row per recorded NG. For each subject, an earlier same-version OK never masks a later revised OK. */
export function subjectComparisons(item: AcceptedCheck): AnalysisCheckSubject[] {
  const verdicts = countedVerdicts(item);
  const rows: AnalysisCheckSubject[] = [];
  const laterOk = new Map<string, { ref: Ref; event: number }[]>();
  for (const verdict of verdicts.reverse()) {
    const { event, links } = verdict;
    if (event.kind === 'ok') {
      for (const ref of links.subjects)
        accumulatorAt(laterOk, ref.id, () => []).push({ ref, event: event.seq });
    } else if (links.subjects.length) {
      const subject = links.subjects.map(before => {
        const candidates = laterOk.get(before.id) ?? [];
        let same: typeof candidates[number] | undefined;
        for (let i = candidates.length - 1; i >= 0; i--) {
          const ok = candidates[i]!;
          if (ok.ref.version > before.version)
            return { before: before.ref, after: ok.ref.ref, okEvent: ok.event, status: 'revisedOk' as const };
          if (ok.ref.version === before.version) same ??= ok;
        }
        return { before: before.ref, after: same?.ref.ref ?? null, okEvent: same?.event ?? null,
          status: same ? 'sameVersionOk' as const : 'noMatchingOk' as const };
      });
      rows.push({ ...verdictRow(item, verdict), subject, evidence: links.evidence });
    }
  }
  return rows;
}
