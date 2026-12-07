import type { DatabaseSync } from 'node:sqlite';
import { isReviewMark } from '@alpacawork/contract';
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { RULE_HISTORY_PERIOD, RULE_HISTORY_THRESHOLD, type AnalysisRulesInput, type AnalysisRulesView } from '@alpacawork/contract/analysis';
import { compareRunIds, type RunRecord } from '@alpacawork/contract/run';
import { settlesResult, type TaskBaseState, type TaskLog } from '@alpacawork/raw';
import { decisionEntries } from '../control/recorded-verdicts.js';
import { taskLogsOf } from '../control/task-history.js';
import { calendar, inDays, makeHead, serverZone } from './calendar.js';
import { isUserAcceptance, taskOutcome, userQuestions } from './rules.js';
import { analysisProject, matchingProject } from './scope.js';

type RuleRun = Pick<RunRecord, 'id' | 'requestId' | 'placementId' | 'role' | 'agent' | 'resumes'> & { revision: number; explicit: boolean; launch: Pick<RunRecord['launch'], 'adapter' | 'values'> };
type ResultRow = AnalysisRulesView['results'][number];
type OwnerRow = AnalysisRulesView['ownerRework'][number];
type Group = Pick<ResultRow, 'rule' | 'agent' | 'model' | 'effort'>;
type Verdict = { group: Group; at: number; run: string; result: 'ok' | 'ng' | 'other' };
type TaskRow = { internal: string; id: string; parent: string; requested: number; state: TaskBaseState; created: string };
export type RuleLaunch = { rule: string | null; agent: string; modelId: string | null; effort: string | null };

const groupOf = (launch: RuleLaunch): Group => ({ rule: launch.rule, agent: launch.modelId === null ? launch.agent : null,
  model: launch.modelId, effort: launch.effort });
const groupKey = ({ rule, model, effort, agent }: Group) => JSON.stringify([rule, model, effort, agent]);
const seatKey = ({ placementId, role }: RuleRun) => JSON.stringify([placementId, role]);
const counts = () => ({ ok: 0, ng: 0 });
const byTime = (a: { at: number; run: string }, b: { at: number; run: string }) =>
  a.at - b.at || compareRunIds({ id: a.run }, { id: b.run });

/** An explicit request takes precedence, including an explicit choice without a policy name. */
function ruleLookup(log: readonly TaskLog[], runs: ReadonlyMap<string, RuleRun>) {
  const requests = new Map(log.filter(entry => entry.reason?.placed && !entry.placementEffect)
    .map(entry => [entry.id, entry.reason!.placed!]));
  const placements = new Map<string, TaskLog[]>();
  for (const entry of log) {
    if (!entry.placementId || entry.placementEffect === 'released') continue;
    const entries = placements.get(entry.placementId) ?? [];
    entries.push(entry);
    placements.set(entry.placementId, entries);
  }
  return (run: RuleRun) => {
    let step: RuleRun | undefined = run;
    while (step?.revision === run.revision && step.placementId === run.placementId) {
      const placed = requests.get(step.requestId);
      if (placed || step.explicit) return placed?.rule ?? null;
      step = step.resumes && compareRunIds({ id: step.resumes }, step) < 0 ? runs.get(step.resumes) : undefined;
    }
    const placement = [...(placements.get(run.placementId) ?? [])].reverse().find(entry =>
      entry.placementEffect === (run.role === 'owner' ? 'responsible' : 'member') && entry.placementRevision! <= run.revision);
    return placement?.reason?.placed?.rule ?? null;
  };
}

/** The result that reached the requester first, before selecting which verdicts and dates to count. */
function firstVerdicts(log: readonly TaskLog[], runs: ReadonlyMap<string, RuleRun>,
  returned: readonly { run: string; at: number }[], direct: boolean, ruleOf: ReturnType<typeof ruleLookup>): Verdict[] {
  const decisions = decisionEntries(log).filter(({ fact, taken }) => fact.subjectRun && settlesResult(taken.code));
  const first = new Map<string, { run: string; at: number; report?: string }>();
  const see = (id: string, at: number, report?: string) => {
    const run = runs.get(id);
    if (!run) return;
    const key = seatKey(run), before = first.get(key), next = { run: id, at, report };
    if (!before || byTime(next, before) < 0) first.set(key, next);
  };
  for (const result of returned) if (runs.get(result.run)?.role === 'worker') see(result.run, result.at);
  for (const entry of log)
    if (entry.runId && (isReviewMark(entry) ||
      entry.kind === 'reported' && entry.toState === 'done' && (entry.stage === undefined || entry.stage.action === 'report_done')))
      see(entry.runId, Date.parse(entry.at), entry.id);
  for (const { fact } of decisions) see(fact.subjectRun!, Date.parse(fact.at), fact.subjectLog ?? undefined);

  const settled = new Set<string>(), grouped = new Map<string, Verdict>();
  decisions.sort((a, b) => Date.parse(a.fact.at) - Date.parse(b.fact.at));
  for (const { fact, taken } of decisions) {
    const run = runs.get(fact.subjectRun!);
    if (!run || run.role === 'owner' && (direct || fact.actor !== 'agent' || !fact.actorTask || fact.actorTask === fact.task)) continue;
    const seat = seatKey(run);
    const original = first.get(seat);
    if (original?.run !== run.id || original.report && fact.subjectLog !== original.report || settled.has(seat)) continue;
    settled.add(seat);
    const result = taken.code === 'adopted' ? 'ok' : taken.cause === 'shortfall' || taken.cause === 'misread' ? 'ng'
      : taken.cause === 'other' ? 'other' : null;
    if (!result) continue;
    const group = groupOf({ rule: ruleOf(run), agent: run.agent, ...launchModelAndEffort(run.launch) });
    const key = groupKey(group);
    if (!grouped.has(key)) grouped.set(key, { group, result, at: Date.parse(fact.at), run: run.id });
  }
  return [...grouped.values()];
}

function readRuns(db: DatabaseSync, ids: string[]) {
  const tasks = new Map<string, Map<string, RuleRun>>();
  const returned = new Map<string, { run: string; at: number }[]>();
  for (const row of db.prepare(`SELECT r.task_id AS task, q.placement_revision AS revision, q.ai_explicit AS explicit, r.placement_id AS placementId, r.request_id AS requestId,
      json_extract(r.record, '$.id') AS id, json_extract(r.record, '$.role') AS role,
      json_extract(r.record, '$.agent') AS agent, json_extract(r.record, '$.resumes') AS resumes,
      json_extract(r.record, '$.launch.adapter') AS adapter, json_extract(r.record, '$.launch.values') AS launchValues
    FROM runs r JOIN requests q ON q.id=r.request_id
    WHERE r.task_id IN (SELECT value FROM json_each(?))`).iterate(JSON.stringify(ids))) {
    const { task, id, requestId, placementId, role, agent, resumes, revision, explicit, adapter, launchValues } =
      row as Omit<RuleRun, 'explicit' | 'launch'> & { task: string; explicit: number; adapter: string; launchValues: string };
    const runs = tasks.get(task) ?? new Map<string, RuleRun>();
    runs.set(id, { id, requestId, placementId, role, agent, resumes, revision, explicit: explicit === 1,
      launch: { adapter, values: JSON.parse(launchValues) } });
    tasks.set(task, runs);
  }
  for (const row of db.prepare(`SELECT q.task_id AS task, t.boundary_run_id AS run, t.created_at AS at
    FROM requests q JOIN returns t ON t.request_id=q.id
    WHERE q.task_id IN (SELECT value FROM json_each(?)) AND t.outcome IN ('succeeded','needs_review')
      AND t.boundary_run_id IS NOT NULL`).iterate(JSON.stringify(ids))) {
    const task = String(row.task), results = returned.get(task) ?? [];
    results.push({ run: String(row.run), at: Date.parse(String(row.at)) });
    returned.set(task, results);
  }
  return { tasks, returned };
}

function projectTasks(db: DatabaseSync, project: string | null, ownProject: string | null): TaskRow[] {
  const projects = db.prepare(`SELECT t.external_id AS id, t.kind, t.lifecycle, p.external_id AS parent
    FROM tasks t LEFT JOIN tasks p ON p.id=t.parent_id WHERE t.kind='project'`).all();
  type Project = { id: string; kind: string; lifecycle: string; parent: string | null };
  const byId = new Map((projects as Project[]).map(node => [node.id, node]));
  const allows = matchingProject(id => byId.get(id), project, ownProject);
  const selected = [...byId.keys()].filter(allows);
  return db.prepare(`WITH RECURSIVE branch(id) AS (
      SELECT id FROM tasks WHERE external_id IN (SELECT value FROM json_each(?))
      UNION ALL SELECT t.id FROM tasks t JOIN branch p ON t.parent_id=p.id
        WHERE t.kind='task' AND t.lifecycle<>'deleted'
    )
    SELECT t.id AS internal, t.external_id AS id, t.parent_id AS parent,
      t.user_requested AS requested, t.base_state AS state, t.created_at AS created
    FROM branch b JOIN tasks t ON t.id=b.id WHERE t.kind='task'`).all(JSON.stringify(selected)) as TaskRow[];
}

function directResult(task: TaskRow, log: readonly TaskLog[], runs: ReadonlyMap<string, RuleRun>,
  childQuestions: ReturnType<typeof userQuestions>, ruleOf: ReturnType<typeof ruleLookup>) {
  const outcome = taskOutcome(log, task.state, task.created, [...userQuestions(log), ...childQuestions]);
  if (!outcome.acceptedAt) return undefined;
  const at = Date.parse(outcome.acceptedAt);
  const accepted = log.findIndex(isUserAcceptance);
  const decision = log[accepted]?.decisions?.find(fact => fact.origin === 'review' && fact.source === log[accepted]!.id);
  const report = log.slice(0, accepted).reverse().find(isReviewMark);
  const runId = decision?.subjectRun ?? report?.runId;
  const run = runId && runs.get(runId);
  if (!run || run.role !== 'owner') return undefined;
  return { at, reworked: !outcome.passed,
    group: groupOf({ rule: ruleOf(run), agent: run.agent, ...launchModelAndEffort(run.launch) }) };
}

/** Rebuild from one control read point. A write can read the same facts in its receipt transaction. */
export function readRuleHistory(db: DatabaseSync, input: AnalysisRulesInput, ownProject: string | null, now = Date.now(),
  only?: { group: Group; direct: boolean }): AnalysisRulesView {
  const project = analysisProject(input.project, ownProject), timeZone = input.timeZone ?? serverZone();
  const date = calendar(timeZone), today = date(now), window = RULE_HISTORY_THRESHOLD.window, threshold = RULE_HISTORY_THRESHOLD.ng;
  const rows = projectTasks(db, project, ownProject);
  const firstDay = rows.reduce((first, task) => Math.min(first, Date.parse(task.created)), now);
  const { period } = makeHead(project, timeZone, today, date(firstDay), { period: input.period ?? RULE_HISTORY_PERIOD });
  const answer: AnalysisRulesView = { project, timeZone, period, window, threshold, results: [], ownerRework: [] };
  const matches = (group: Group) => only ? groupKey(group) === groupKey(only.group) : input.rule === undefined || group.rule === input.rule;
  const name = only?.group.rule ?? input.rule;
  // A matching named group must have that name in either of its two source records.
  const named = name === undefined ? null : new Set(db.prepare(`SELECT q.task_id AS id FROM requests q
    WHERE q.task_id IN (SELECT value FROM json_each(?)) AND json_extract(q.reason,'$.placed.rule') = ?
    UNION SELECT t.external_id FROM task_log l JOIN tasks t ON t.id=l.task_id
    WHERE l.task_id IN (SELECT value FROM json_each(?)) AND l.kind IN ('placement_changed','responsible_changed')
      AND json_extract(l.entry,'$.reason.placed.rule') = ?`)
    .all(JSON.stringify(rows.map(row => row.id)), name, JSON.stringify(rows.map(row => row.internal)), name).map(row => String(row.id)));
  const candidates = rows.filter(row => !named || named.has(row.id));
  const decided = new Set(only?.direct ? [] : db.prepare(`SELECT DISTINCT task_id FROM result_decisions
    WHERE task_id IN (SELECT value FROM json_each(?)) AND subject_run_id IS NOT NULL`)
    .all(JSON.stringify(candidates.map(row => row.id))).map(row => String(row.task_id)));
  const direct = new Set(only && !only.direct ? [] : db.prepare(`SELECT DISTINCT task_id FROM task_log
    WHERE task_id IN (SELECT value FROM json_each(?)) AND kind IN ('review_approved','reported')
      AND json_extract(entry,'$.toState')='done'`).all(JSON.stringify(candidates.filter(row => row.requested).map(row => row.internal)))
    .map(row => String(row.task_id)));
  const children = new Map<string, TaskRow[]>();
  for (const row of rows) {
    const siblings = children.get(row.parent) ?? [];
    siblings.push(row);
    children.set(row.parent, siblings);
  }
  const needed = new Set(rows.filter(row => decided.has(row.id)).map(row => row.internal));
  for (const id of direct) needed.add(id);
  const includeQuestions = (id: string) => {
    for (const row of children.get(id) ?? []) {
      needed.add(row.internal);
      includeQuestions(row.internal);
    }
  };
  for (const id of direct) includeQuestions(id);
  const logs = taskLogsOf(db, [...needed]);
  const { tasks, returned } = readRuns(db, rows.filter(row => decided.has(row.id) || direct.has(row.internal)).map(row => row.id));
  const verdicts: Verdict[] = [], owners = new Map<string, OwnerRow>();
  const childQuestions = (id: string): ReturnType<typeof userQuestions> => (children.get(id) ?? [])
    .flatMap(child => [...userQuestions(logs.get(child.internal) ?? []), ...childQuestions(child.internal)]);
  for (const row of rows) {
    const log = logs.get(row.internal), runs = tasks.get(row.id);
    if (!log || !runs) continue;
    const ruleOf = ruleLookup(log, runs);
    if (decided.has(row.id))
      verdicts.push(...firstVerdicts(log, runs, returned.get(row.id) ?? [], !!row.requested, ruleOf).filter(({ group }) => matches(group)));
    if (direct.has(row.internal)) {
      const value = directResult(row, log, runs, childQuestions(row.internal), ruleOf);
      if (!value || value.at > now || !inDays(date(value.at), period) || !matches(value.group)) continue;
      const key = groupKey(value.group);
      const group = owners.get(key) ?? { ...value.group, accepted: 0, reworked: 0, share: 0 };
      group.accepted++;
      if (value.reworked) group.reworked++;
      group.share = group.reworked / group.accepted;
      owners.set(key, group);
    }
  }
  const groups = new Map<string, ResultRow>();
  for (const { group, result, at } of verdicts.sort(byTime).reverse()) {
    if (at > now) continue;
    const key = groupKey(group);
    const summary = groups.get(key) ?? { ...group, period: { ...counts(), other: 0 }, recent: counts(), thresholdReached: false };
    if (inDays(date(at), period)) summary.period[result]++;
    if (result !== 'other' && summary.recent.ok + summary.recent.ng < window) summary.recent[result]++;
    summary.thresholdReached = summary.recent.ng >= threshold;
    groups.set(key, summary);
  }
  const byGroup = (a: Group, b: Group) => groupKey(a).localeCompare(groupKey(b), 'en');
  answer.results = [...groups.values()].sort(byGroup);
  answer.ownerRework = [...owners.values()].sort(byGroup);
  return answer;
}

export function ruleHistoryLine(db: DatabaseSync, task: string, launch: RuleLaunch, responsible: boolean) {
  const current = db.prepare(`SELECT p.external_id AS project, t.user_requested AS requested
    FROM tasks t JOIN tasks p ON p.id=t.project_task_id WHERE t.external_id=?`).get(task);
  if (!current) throw new Error(`Rule history has no project for ${task}`);
  const group = groupOf(launch), direct = responsible && current.requested === 1;
  const history = readRuleHistory(db, {}, String(current.project), Date.now(), { group, direct });
  const choices = [launch.agent, launch.modelId, launch.effort].filter(Boolean).join(' ');
  const label = `${launch.rule ?? 'No rule name'} / ${choices}`;
  if (direct) {
    const row = history.ownerRework[0];
    return row ? `${label}: owner rework ${row.reworked}/${row.accepted} accepted (${Math.round(row.share * 100)}%, ${RULE_HISTORY_PERIOD})`
      : `${label}: no accepted tasks with recorded owner values (${RULE_HISTORY_PERIOD})`;
  }
  const result = history.results[0];
  const { ok, ng } = result?.recent ?? counts();
  const status = result?.thresholdReached
    ? launch.rule && launch.modelId
      ? 'threshold reached. Restore the marked previous value (was:/from: or 前:/元:) or ask if there is no previous value'
      : 'threshold reached. Identify the policy value before acting'
    : `${history.threshold - ng} more NG to reach the threshold`;
  return `${label}: recent OK ${ok}, NG ${ng} (${status})`;
}
