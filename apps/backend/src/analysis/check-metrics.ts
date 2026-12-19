import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { checklistId, type ChecklistItem } from '@alpacawork/contract';
import type { AnalysisCheckSubject, AnalysisCheckVerdict, AnalysisTasksProcessView } from '@alpacawork/contract/analysis';
import { foldChecklist, type ChecklistEvent } from '../control/checklist-events.js';
import type { Unit } from './facts.js';
import { runIdOf } from '@alpacawork/contract/run';
import { acceptedTaskBatches, acceptedTaskRows, type AcceptedTask } from './accepted-selection.js';
import { perAcceptedTask } from '@alpacawork/contract/analysis';
import { accumulatorAt } from './daily-metrics.js';
import type { Slices } from './slices.js';

type Verdict = Extract<ChecklistEvent, { kind: 'ok' | 'ng' }>;
type Ref = { id: string; version: number; ref: string };
type VerdictRefs = { hasSubject: boolean; subjects: Ref[]; evidence: string[]; subjectOwners?: string[] };
type SeenVerdict = { event: Verdict; counted: boolean; links: VerdictRefs };
export type AcceptedCheck = {
  unit: Unit; task: string; item: ChecklistItem; key: string; verdicts: SeenVerdict[];
};
type Checks = AnalysisTasksProcessView['checks'];
export type CheckMetric = 'firstNg' | 'regressed' | 'repeated';

const isVerdict = (event: ChecklistEvent): event is Verdict => event.kind === 'ng' || event.kind === 'ok';
const noRefs = { hasSubject: false, subjects: [], evidence: [] };
const linkLookup = (event: Verdict, links: ReadonlyMap<number, VerdictRefs>) => links.get(event.seq) ?? noRefs;

function keyOf(task: string, item: ChecklistItem) {
  return item.source.kind === 'catalog' ? item.source.check : `${task}:${item.id}`;
}

function checksAtAcceptance(events: readonly ChecklistEvent[], task: string, links: ReadonlyMap<number, VerdictRefs>) {
  const folded = foldChecklist(events);
  const verdicts = new Map<string, SeenVerdict[]>();
  for (const event of events) if (isVerdict(event)) {
    accumulatorAt(verdicts, checklistId(event.item), () => []).push({
      event, counted: folded.counted.has(event.seq), links: linkLookup(event, links),
    });
  }
  return folded.items.map(item => ({ item, key: keyOf(task, item), verdicts: verdicts.get(item.id) ?? [] }));
}

function verdictLinkQuery(db: DatabaseSync, includeRefs: boolean, subjectOwners: boolean) {
  const project = 'coalesce(p.external_id,t.external_id)';
  const columns = includeRefs
    ? `vv.event_seq, vv.role, dv.deliverable_id, dv.number, ${project} AS project`
    : `DISTINCT vv.event_seq, vv.role, ${project} AS project${subjectOwners ? ', t.external_id AS owner' : ''}`;
  return db.prepare(`SELECT ${columns}
    FROM json_each(?) selected JOIN verdict_versions vv ON vv.event_seq=selected.value
    JOIN deliverable_versions dv ON dv.id=vv.version_id JOIN deliverables d ON d.id=dv.deliverable_id
    JOIN tasks t ON t.id=d.task_id LEFT JOIN tasks p ON p.id=t.project_task_id
    WHERE ${subjectOwners ? '1' : "t.lifecycle <> 'deleted' AND (p.id IS NULL OR p.lifecycle <> 'deleted')"}
      ${includeRefs ? '' : "AND vv.role='subject'"}
    ${includeRefs ? 'ORDER BY vv.event_seq,dv.deliverable_id,dv.number' : ''}`);
}

async function verdictLinks(query: StatementSync, seqs: readonly number[], includeRefs: boolean,
  allows: (project: string) => boolean, slices: Slices, subjectOwners: boolean) {
  const links = new Map<number, VerdictRefs>();
  if (!seqs.length) return links;
  for (const row of query.iterate(JSON.stringify(seqs))) {
    if (slices.due) await slices.pause();
    if (!allows(String(row.project))) continue;
    const found = accumulatorAt(links, Number(row.event_seq), (): VerdictRefs => ({ hasSubject: false, subjects: [], evidence: [] }));
    if (row.role === 'subject') found.hasSubject = true;
    if (subjectOwners) (found.subjectOwners ??= []).push(String(row.owner));
    if (!includeRefs) continue;
    const id = 'D' + row.deliverable_id, version = Number(row.number), ref = `${id}@${version}`;
    if (row.role === 'subject') found.subjects.push({ id, version, ref });
    else found.evidence.push(ref);
  }
  return links;
}

function checkEventsQuery(db: DatabaseSync, check: string | undefined, countLater: boolean) {
  const occurredByAcceptance = "round(unixepoch(e.at, 'subsec') * 1000) <= s.accepted_ms";
  // Keep the selected task and check item outside the event scan so SQLite can use the item index.
  return db.prepare(`WITH selected AS (${acceptedTaskRows})
    SELECT e.task_id, e.seq, e.item, e.kind, e.at, e.run_id, e.because,
      CASE WHEN ${occurredByAcceptance} THEN json_remove(e.detail, '$.trial') END AS detail
    FROM selected s ${check === undefined ? '' : `CROSS JOIN checklist_events a ON a.task_id=s.uuid AND a.kind='added' AND (
      CASE WHEN json_extract(a.detail,'$.source.kind')='catalog' THEN json_extract(a.detail,'$.source.check')
        ELSE s.task || ':C' || a.item END) = ?`}
    CROSS JOIN checklist_events e ON e.task_id=s.uuid ${check === undefined ? '' : 'AND e.item=a.item'}
    WHERE ${occurredByAcceptance} ${countLater ? "OR e.kind IN ('added','ng','ok')" : ''}
    ORDER BY e.task_id,e.seq`);
}

export async function readAcceptedChecks(db: DatabaseSync, tasks: readonly AcceptedTask[],
  allows: (project: string) => boolean, slices: Slices, { check, refs = false, task, countLater = false, subjectOwners = false }: {
    check?: string; refs?: boolean; task?: string; countLater?: boolean; subjectOwners?: boolean;
  } = {}) {
  const items: AcceptedCheck[] = [];
  const eventsQuery = checkEventsQuery(db, check, countLater), linkQuery = verdictLinkQuery(db, refs, subjectOwners);
  const laterByTask = new Map<string, { added: number; verdicts: number }>();
  let addedAfterAcceptance = 0, verdictsAfterAcceptance = 0;
  for (const { members, parameters } of acceptedTaskBatches(tasks, task)) {
    const byTask = new Map<string, ChecklistEvent[]>(), seqs: number[] = [];
    for (const row of eventsQuery.iterate(parameters, ...check === undefined ? [] : [check])) {
      if (slices.due) await slices.pause();
      if (row.detail === null) {
        const later = accumulatorAt(laterByTask, String(row.task_id), () => ({ added: 0, verdicts: 0 }));
        if (row.kind === 'added') { addedAfterAcceptance++; later.added++; }
        else { verdictsAfterAcceptance++; later.verdicts++; }
        continue;
      }
      const event = { seq: Number(row.seq), item: Number(row.item), kind: String(row.kind), at: String(row.at),
        run: runIdOf(row.run_id), because: row.because, detail: JSON.parse(String(row.detail)) } as ChecklistEvent;
      accumulatorAt(byTask, String(row.task_id), () => []).push(event);
      if (isVerdict(event)) seqs.push(event.seq);
    }
    const links = await verdictLinks(linkQuery, seqs, refs, allows, slices, subjectOwners);
    for (const { node, accepted } of members) {
      const events = byTask.get(node.internal);
      if (events) for (const item of checksAtAcceptance(events, node.id, links))
        items.push({ ...item, task: node.id, unit: accepted.unit });
      if (slices.due) await slices.pause();
    }
  }
  return { items, addedAfterAcceptance, verdictsAfterAcceptance, laterByTask };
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
