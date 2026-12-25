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
type JudgedVerdict = { event: Verdict; counted: boolean };
type SeenVerdict = JudgedVerdict & { links: VerdictRefs };
type FoldedCheck = { item: ChecklistItem; key: string; verdicts: JudgedVerdict[] };
type VerdictScope = { kind: 'owners' } | { kind: 'visible'; allows: (project: string) => boolean; refs: boolean };
export type AcceptedCheck = Omit<FoldedCheck, 'verdicts'> & { unit: Unit; task: string; verdicts: SeenVerdict[] };
type Checks = AnalysisTasksProcessView['checks'];
export type CheckMetric = 'firstNg' | 'regressed' | 'repeated';

const isVerdict = (event: ChecklistEvent): event is Verdict => event.kind === 'ng' || event.kind === 'ok';
const noRefs = { hasSubject: false, subjects: [], evidence: [] };

function keyOf(task: string, item: ChecklistItem) {
  return item.source.kind === 'catalog' ? item.source.check : `${task}:${item.id}`;
}

function checksAtAcceptance(events: readonly ChecklistEvent[], task: string): FoldedCheck[] {
  const folded = foldChecklist(events);
  const verdicts = new Map<string, JudgedVerdict[]>();
  for (const event of events) if (isVerdict(event)) {
    accumulatorAt(verdicts, checklistId(event.item), () => []).push({
      event, counted: folded.counted.has(event.seq),
    });
  }
  return folded.items.map(item => ({ item, key: keyOf(task, item), verdicts: verdicts.get(item.id) ?? [] }));
}

function verdictLinkQuery(db: DatabaseSync, scope: VerdictScope) {
  const owners = `FROM json_each(?) selected JOIN verdict_versions vv ON vv.event_seq=selected.value
    JOIN deliverable_versions dv ON dv.id=vv.version_id JOIN deliverables d ON d.id=dv.deliverable_id
    JOIN tasks t ON t.id=d.task_id`;
  // Cached owners are resolved against the current analysis scope when the facts are read.
  if (scope.kind === 'owners') return db.prepare(`SELECT DISTINCT vv.event_seq,t.external_id AS owner
    ${owners} WHERE vv.role='subject'`);

  const project = 'coalesce(p.external_id,t.external_id)';
  const columns = scope.refs
    ? `vv.event_seq, vv.role, dv.deliverable_id, dv.number, ${project} AS project`
    : `DISTINCT vv.event_seq, vv.role, ${project} AS project`;
  return db.prepare(`SELECT ${columns} ${owners} LEFT JOIN tasks p ON p.id=t.project_task_id
    WHERE t.lifecycle <> 'deleted' AND (p.id IS NULL OR p.lifecycle <> 'deleted')
      ${scope.refs ? '' : "AND vv.role='subject'"}
    ${scope.refs ? 'ORDER BY vv.event_seq,dv.deliverable_id,dv.number' : ''}`);
}

async function verdictLinks(query: StatementSync, seqs: readonly number[], scope: VerdictScope, slices: Slices) {
  const links = new Map<number, VerdictRefs>();
  if (!seqs.length) return links;
  for (const row of query.iterate(JSON.stringify(seqs))) {
    if (slices.due) await slices.pause();
    if (scope.kind === 'visible' && !scope.allows(String(row.project))) continue;
    const found = accumulatorAt(links, Number(row.event_seq), (): VerdictRefs => ({ hasSubject: false, subjects: [], evidence: [] }));
    if (scope.kind === 'owners') {
      (found.subjectOwners ??= []).push(String(row.owner));
      continue;
    }
    if (row.role === 'subject') found.hasSubject = true;
    if (!scope.refs) continue;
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
  scope: VerdictScope, slices: Slices, { check, task }: { check?: string; task?: string } = {}) {
  const items: AcceptedCheck[] = [];
  const eventsQuery = checkEventsQuery(db, check, scope.kind === 'owners'), linkQuery = verdictLinkQuery(db, scope);
  const laterByTask = new Map<string, { added: number; verdicts: number }>();
  for (const { members, parameters } of acceptedTaskBatches(tasks, task)) {
    const byTask = new Map<string, ChecklistEvent[]>();
    for (const row of eventsQuery.iterate(parameters, ...check === undefined ? [] : [check])) {
      if (slices.due) await slices.pause();
      if (row.detail === null) {
        const later = accumulatorAt(laterByTask, String(row.task_id), () => ({ added: 0, verdicts: 0 }));
        if (row.kind === 'added') later.added++;
        else later.verdicts++;
        continue;
      }
      const event = { seq: Number(row.seq), item: Number(row.item), kind: String(row.kind), at: String(row.at),
        run: runIdOf(row.run_id), because: row.because, detail: JSON.parse(String(row.detail)) } as ChecklistEvent;
      accumulatorAt(byTask, String(row.task_id), () => []).push(event);
    }
    const selected: (FoldedCheck & Pick<AcceptedCheck, 'task' | 'unit'>)[] = [];
    const seqs: number[] = [];
    for (const { node, accepted } of members) {
      const events = byTask.get(node.internal);
      if (events) for (const item of checksAtAcceptance(events, node.id)) {
        selected.push({ ...item, task: node.id, unit: accepted.unit });
        for (const { event, counted } of item.verdicts) {
          if (scope.kind === 'visible' || (item.item.status !== 'excluded' && counted && event.kind === 'ng'))
            seqs.push(event.seq);
        }
        if (slices.due) await slices.pause();
      }
      if (slices.due) await slices.pause();
    }
    const links = await verdictLinks(linkQuery, seqs, scope, slices);
    for (const item of selected) {
      const verdicts = item.verdicts.map(verdict => ({ ...verdict, links: links.get(verdict.event.seq) ?? noRefs }));
      items.push({ ...item, verdicts });
      if (slices.due) await slices.pause();
    }
  }
  return { items, laterByTask };
}

export const countedVerdicts = ({ verdicts }: AcceptedCheck) => verdicts.filter(verdict => verdict.counted);
export const activeCheck = ({ item }: AcceptedCheck) => item.status !== 'excluded';

/** One counted verdict on a check: when it was sent, the Run that sent it, and whether it was OK. */
export type Judgment = { at: number; run: string | null; ok: boolean };

/** What a check's counted verdicts, in order, say of it. */
export function judgmentPattern(judged: readonly Pick<Judgment, 'ok'>[]) {
  let ng = 0, sawOk = false, regressed = false;
  for (const { ok } of judged) {
    if (ok) { sawOk = true; continue; }
    ng++;
    regressed ||= sawOk;
  }
  return { verdicts: judged.length, ng, firstNg: Number(judged[0]?.ok === false), regressed: Number(regressed), repeated: Number(ng >= 2) };
}

export function checkPattern(verdicts: readonly SeenVerdict[]) {
  let withSubject = 0, withNote = 0;
  for (const { event, links } of verdicts) if (event.kind === 'ng') {
    withSubject += Number(links.hasSubject);
    withNote += Number(Boolean(event.detail.note?.trim()));
  }
  return { ...judgmentPattern(verdicts.map(({ event }) => ({ ok: event.kind === 'ok' }))), withSubject, withNote };
}

/** A check at acceptance with its verdicts one by one: what is stored, and what every count of it derives from. */
export function acceptedCheckRecord(check: AcceptedCheck, verdicts = countedVerdicts(check)) {
  return { key: check.key, label: check.item.text, category: check.item.path, how: check.item.how, excluded: !activeCheck(check),
    judged: verdicts.map(({ event }): Judgment => ({ at: Date.parse(event.at), run: event.run ?? null, ok: event.kind === 'ok' })),
    withNote: checkPattern(verdicts).withNote };
}
export type CheckRecord = ReturnType<typeof acceptedCheckRecord>;

export function summarizeCheckRecord({ judged, how: _, ...check }: CheckRecord, withSubject: number) {
  return { ...check, ...judgmentPattern(judged), withSubject };
}

export function summarizeAcceptedCheck(check: AcceptedCheck, verdicts = countedVerdicts(check)) {
  return summarizeCheckRecord(acceptedCheckRecord(check, verdicts), checkPattern(verdicts).withSubject);
}

export type CheckSummary = ReturnType<typeof summarizeAcceptedCheck> & { task: string; at: number };

class CheckCounts {
  private readonly regressedTasks = new Set<string>();
  private readonly values = { active: 0, judged: 0, unreached: 0, firstNg: 0, regressed: 0, repeated: 0, ngItems: 0,
    verdicts: 0, ng: 0, excluded: 0, excludedWithNg: 0, withSubject: 0, withoutSubject: 0, withNote: 0 };

  add(check: CheckSummary) {
    const counts = this.values;
    if (check.excluded) {
      counts.excluded++;
      counts.excludedWithNg += Number(check.ng > 0);
      return;
    }
    counts.active++;
    counts.judged += Number(check.verdicts > 0);
    counts.unreached += Number(check.verdicts === 0);
    counts.firstNg += check.firstNg;
    counts.regressed += check.regressed;
    if (check.regressed) this.regressedTasks.add(check.task);
    counts.repeated += Number(check.ng >= 2);
    counts.ngItems += Number(check.ng > 0);
    counts.verdicts += check.verdicts;
    counts.ng += check.ng;
    counts.withSubject += check.withSubject;
    counts.withoutSubject += check.ng - check.withSubject;
    counts.withNote += check.withNote;
  }

  totals(): Checks['counts'] {
    const c = this.values;
    return { ...c, regressedTasks: this.regressedTasks.size, firstNgRate: perAcceptedTask(c.firstNg, c.judged),
      regressedRate: perAcceptedTask(c.regressed, c.judged), repeatedRate: perAcceptedTask(c.repeated, c.ngItems), ngRate: perAcceptedTask(c.ng, c.verdicts) };
  }
}

export async function summarizeChecks(items: Iterable<CheckSummary>, order: CheckMetric, slices: Slices) {
  const total = new CheckCounts();
  const byKey = new Map<string, { latest: CheckSummary; counts: CheckCounts }>();
  for (const check of items) {
    total.add(check);
    const group = accumulatorAt(byKey, check.key, () => ({ latest: check, counts: new CheckCounts() }));
    group.counts.add(check);
    if (check.at > group.latest.at) group.latest = check;
    if (slices.due) await slices.pause();
  }
  const rows = [...byKey].map(([key, { latest, counts }]) => ({
    key, label: latest.label, category: latest.category, ...counts.totals(),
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
