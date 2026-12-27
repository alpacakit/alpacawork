import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { z } from 'zod';
import type { AutomationRecent, AutomationRunOutcome, AutomationResultRow, automationRunResultsViewSchema } from '@alpacawork/contract/automation-program';
import { automationRunsWithTasks, taskOriginForRun } from './automation-task-records.js';
import { bundleRunScope, sqlOperationList, type RunScope } from './bundle-run-scope.js';
import { RUN_SUMMARY_COLUMNS, runFilters, runSummaries, type DbRow, type RunsOf } from './bundle-runs.js';

/**
 * What the runs came to. Every list of runs, the calendar and the marks beside an automation's name read it from here,
 * so that an automation that runs every minute and one that runs once a month are read the same way: a row is a result,
 * not a run, and the runs of a day that came to the same thing share one.
 */

/** More live runs than this in a day, and a list or a calendar speaks of the day rather than of each run. */
const MANY_A_DAY = 7;
const MARKS = 7;
/** A page ends with the day in which it reached this many rows. */
const PAGE_ROWS = 200;
const DAY_MS = 86_400_000;
/** Runs whose work the usual time is taken from. */
const USUAL_OF = 9;

/** What a run did that a person can go and look at, besides the tasks it made or asked and the result it handed over. */
const SHOWN_OPERATIONS_SQL = sqlOperationList(['destinations.send', 'tasks.comment', 'tasks.stop']);

/** The local day of a time, by one formatter. */
export function dayIn(timezone: string): (at: string) => string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return at => day.format(new Date(at));
}

/** The runs of an automation that something came of; those that made a task or asked one for work are also in `tasks`. */
function gains(db: DatabaseSync) {
  const known = new Map<SQLOutputValue, { tasks: Set<number>; any: Set<number> }>();
  return (uuid: SQLOutputValue, id: string) => {
    let found = known.get(uuid);
    if (!found) {
      const tasks = automationRunsWithTasks(db, id);
      const others = db.prepare(`SELECT number FROM automation_runs WHERE automation_id=? AND delivery IS NOT NULL
        UNION SELECT run_number FROM automation_operations WHERE automation_id=? AND run_number IS NOT NULL
          AND outcome='done' AND name IN (${SHOWN_OPERATIONS_SQL})`).all(uuid, uuid);
      found = { tasks, any: new Set([...tasks, ...others.map(row => Number(row.number))]) };
      known.set(uuid, found);
    }
    return found;
  };
}

/** Counts and times differ between runs that came to the same thing. */
const withoutNumbers = (value: SQLOutputValue | undefined) => typeof value === 'string' ? value.replace(/\d+(?:[.,:]\d+)*/g, '#') : null;

/** Runs of a day that came to the same result, newest first. */
export type RunGroup = { uuid: SQLOutputValue; automationId: string; day: string; outcome: AutomationRunOutcome; rows: [DbRow, ...DbRow[]] };

/**
 * The runs, given newest first, as the results of each day. A run at work and one with a task of its own always stand
 * alone; what a run handed over is told apart by its words, and everything else by its words without their numbers.
 */
export function* resultDays(db: DatabaseSync, runs: Iterable<DbRow>, timezone: string, wanted: 'all' | 'result' | 'failed' = 'all'): Generator<{ day: string; groups: RunGroup[] }> {
  const gained = gains(db), dayOf = dayIn(timezone);
  let day: string | null = null, groups = new Map<string, RunGroup>();
  for (const row of runs) {
    const uuid = row.automation_id!, automationId = String(row.automation_external_id), number = Number(row.number);
    const { tasks, any } = gained(uuid, automationId);
    const outcome: AutomationRunOutcome = row.state === 'waiting' || row.state === 'running' ? 'active'
      : row.state === 'done' ? any.has(number) ? 'result' : 'quiet' : row.state as 'skipped' | 'failed' | 'stopped';
    if (wanted !== 'all' && outcome !== wanted) continue;
    const at = dayOf(String(row.at));
    if (day !== null && at !== day) {
      yield { day, groups: [...groups.values()] };
      groups = new Map();
    }
    day = at;
    const alone = outcome === 'active' || outcome !== 'skipped' && tasks.has(number);
    const key = JSON.stringify([uuid, outcome, row.mode, ...alone ? [number] : [row.reason_kind, row.resolved_at !== null,
      outcome === 'result' ? row.summary : withoutNumbers(row.summary ?? row.error ?? row.condition_result ?? row.reason)]]);
    const group = groups.get(key);
    if (group) group.rows.push(row);
    else groups.set(key, { uuid, automationId, day: at, outcome, rows: [row] });
  }
  if (day !== null) yield { day, groups: [...groups.values()] };
}

/** The runs a list is of, newest first, read as they are asked for. */
export function runRows(db: DatabaseSync, of: RunsOf, also: [string, ...(string | number)[]][] = []): Iterable<DbRow> {
  const found = runFilters(db, of);
  if (!found) return [];
  const filters = [...found.owners, ...found.runs, ...also], read = bundleRunScope(of.scope);
  return db.prepare(`SELECT ${RUN_SUMMARY_COLUMNS},r.resolved_at FROM automation_runs r JOIN automations a ON a.id=r.automation_id
    WHERE ${[read.owned('r'), ...filters.map(([sql]) => sql)].join(' AND ')}
    ORDER BY r.at DESC,${of.automation ? '' : 'a.number DESC,'}r.number DESC`).iterate(read.params, ...filters.flatMap(([, ...values]) => values));
}

/** What the tasks last asked or, once their work ended, reported, and what they handed over. */
function taskWords(db: DatabaseSync, ids: ReadonlySet<string>) {
  const rows = db.prepare(`SELECT t.external_id AS id,
      CASE WHEN t.base_state IN ('waiting','done','error','stopped') THEN (SELECT json_extract(l.entry,'$.title') FROM task_log l
        WHERE l.task_id=t.id AND l.kind IN ('reported','asked') AND json_extract(l.entry,'$.title') IS NOT NULL
        ORDER BY l.ordinal DESC LIMIT 1) END AS reported,
      (SELECT json_group_array(name) FROM (SELECT d.name FROM deliverables d WHERE d.task_id=t.id AND d.dropped_at IS NULL
        ORDER BY d.id DESC LIMIT 2)) AS deliverables
    FROM json_each(?) i JOIN tasks t ON t.external_id=i.value WHERE t.lifecycle<>'deleted'`).all(JSON.stringify([...ids]));
  return new Map(rows.map(row => [String(row.id), {
    reported: row.reported === null ? null : String(row.reported), deliverables: JSON.parse(String(row.deliverables)) as string[],
  }]));
}

/** How long the automation's latest finished work took, up to its task's hand-off when it made one: the middle one. */
function usualTime(db: DatabaseSync, uuid: SQLOutputValue, automationId: string): number | null {
  const times = db.prepare(`SELECT r.at,coalesce((SELECT max((SELECT min(d.at) FROM task_log d WHERE d.task_id=l.task_id
        AND json_extract(d.entry,'$.toState') IN ('done','waiting'))) FROM task_log l WHERE ${taskOriginForRun('?', '+r.number')}),r.finished_at) AS ended
    FROM automation_runs r WHERE r.automation_id=? AND r.mode='live' AND r.state='done' ORDER BY r.at DESC,r.number DESC LIMIT ?`)
    .all(automationId, uuid, USUAL_OF).map(row => Date.parse(String(row.ended)) - Date.parse(String(row.at))).sort((a, b) => a - b);
  return times.length < 3 ? null : times[times.length >> 1]!;
}

/** The groups as rows, each with what its newest run and that run's tasks say. */
export function describeResults(db: DatabaseSync, groups: readonly RunGroup[], read: RunScope): AutomationResultRow[] {
  const runs = runSummaries(db, groups.map(group => group.rows[0]), read);
  const words = taskWords(db, new Set(runs.flatMap(run => run.tasks.map(task => task.id))));
  const usual = new Map<string, number | null>();
  return groups.map(({ uuid, automationId, outcome, rows }, index) => {
    const { automationId: _, ...run } = runs[index]!;
    const atWork = outcome === 'active' || run.tasks.some(task => task.state === 'doing');
    if (atWork && !usual.has(automationId)) usual.set(automationId, usualTime(db, uuid, automationId));
    const times = rows.reduce((sum, row) => sum + Number(row.count), 0);
    return {
      automationId, outcome, run, runs: rows.map(row => [Number(row.number), String(row.at)] as [number, string]),
      count: outcome === 'skipped' ? times : rows.length,
      received: run.event.kind === 'signal' && !run.event.manual ? times : null,
      recoveredAt: outcome === 'failed' && rows[0].resolved_at !== null ? String(rows[0].resolved_at) : null,
      reported: run.tasks.length === 1 ? words.get(run.tasks[0]!.id)?.reported ?? null : null,
      deliverables: run.tasks.flatMap(task => words.get(task.id)?.deliverables ?? []).slice(0, 2),
      usualMs: atWork ? usual.get(automationId) ?? null : null,
    };
  });
}

type Results = z.infer<typeof automationRunResultsViewSchema>;
type ResultsPage = RunsOf & { timezone: string; show: 'all' | 'result' | 'failed'; days: number; until?: string };

/** The latest days with runs, each as its results. */
export function bundleRunResults(db: DatabaseSync, { timezone, show, days: limit, until, ...of }: ResultsPage): Results {
  const read = bundleRunScope(of.scope);
  const groups: RunGroup[] = [], days: { day: string; size: number }[] = [];
  let next: string | null = null;
  for (const day of resultDays(db, runRows(db, of, until === undefined ? [] : [['r.at<=?', new Date(until).toISOString()]]), timezone, show)) {
    if (days.length === limit || groups.length >= PAGE_ROWS) { next = String(day.groups[0]!.rows[0].at); break; }
    days.push({ day: day.day, size: day.groups.length });
    groups.push(...day.groups);
  }
  const rows = describeResults(db, groups, read);
  let from = 0;
  return { days: days.map(({ day, size }) => ({ day, results: rows.slice(from, from += size) })), next,
    counts: of.automation ? countRuns(db, of.automation, read) : null };
}

function countRuns(db: DatabaseSync, automation: NonNullable<RunsOf['automation']>, read: RunScope): NonNullable<Results['counts']> {
  const row = db.prepare(`SELECT coalesce(sum(CASE WHEN r.state='skipped' THEN r.count ELSE 1 END),0) AS total,count(*) FILTER (WHERE r.state='failed') AS failed,
    count(*) FILTER (WHERE r.state='done' AND r.number IN (SELECT value FROM json_each(?))) AS result
    FROM automation_runs r WHERE r.automation_id=? AND ${read.owned('r')}`)
    .get(read.params, JSON.stringify([...gains(db)(automation.uuid, automation.id).any]), automation.uuid)!;
  return { all: Number(row.total), result: Number(row.result), failed: Number(row.failed) };
}

/** Whether the times, newest first, are more than a list or a calendar shows one by one. */
export const runsOften = (times: readonly string[]) =>
  times.length > MANY_A_DAY && Date.parse(times[0]!) - Date.parse(times[MANY_A_DAY]!) < DAY_MS;
export { MANY_A_DAY };

type Mark = AutomationRecent['marks'][number];
const markOf = (row: DbRow): Mark => row.state === 'running' ? 'active'
  : row.state === 'failed' ? row.resolved_at === null ? 'failed' : 'recovered' : row.state as 'done' | 'stopped';
/** The mark a day takes from its runs: the first of these that any of them has. */
const DAY_MARKS = ['failed', 'recovered', 'done', 'stopped', 'active'] as const;

/** How an automation's latest live runs went: run by run, or day by day once it runs many times a day. */
export function recentMarks(db: DatabaseSync, uuid: string, timezone: string, now: Date, read: RunScope): AutomationRecent {
  const runs = (also: string) => `SELECT r.at,r.state,r.resolved_at FROM automation_runs r
    WHERE r.automation_id=$uuid AND r.mode='live' AND r.state NOT IN ('skipped','waiting') AND ${read.owned('r')} ${also}`;
  const latest = db.prepare(runs(`ORDER BY r.at DESC,r.number DESC LIMIT ${MANY_A_DAY + 1}`)).all({ ...read.params, uuid });
  if (!runsOften(latest.map(row => String(row.at)))) return { by: 'run', marks: latest.slice(0, MARKS).reverse().map(markOf) };
  const dayOf = dayIn(timezone), seen = new Map<string, Set<Mark>>();
  for (const row of db.prepare(runs('AND r.at>=$since')).iterate({ ...read.params, uuid, since: new Date(now.getTime() - MARKS * DAY_MS).toISOString() })) {
    const day = dayOf(String(row.at));
    seen.set(day, (seen.get(day) ?? new Set()).add(markOf(row)));
  }
  const today = Date.parse(dayOf(now.toISOString()));
  return { by: 'day', marks: Array.from({ length: MARKS }, (_, index) => {
    const marks = seen.get(new Date(today - (MARKS - 1 - index) * DAY_MS).toISOString().slice(0, 10));
    return DAY_MARKS.find(mark => marks?.has(mark)) ?? 'none';
  }) };
}
