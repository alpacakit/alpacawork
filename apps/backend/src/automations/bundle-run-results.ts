import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { z } from 'zod';
import type { AutomationRunOutcome, AutomationResultRow, automationLatestResultsViewSchema, automationRunResultsViewSchema, automationRunWorkSchema } from '@alpacawork/contract/automation-program';
import { openQuestions, type TaskLog } from '@alpacawork/raw';
import { TASK_RECORD_COLUMNS, TASK_RECORD_JOINS, taskEvent } from '../control/task-history.js';
import { automationRunsWithTasks, lastRunAsking, taskOriginForRun, taskRequestForRun } from './automation-task-records.js';
import { bundleRunScope, sqlOperationList, type RunScope } from './bundle-run-scope.js';
import { resolveBundleRunNumber, RUN_SUMMARY_COLUMNS, runFilters, runSummaries, type DbRow, type RunsOf } from './bundle-runs.js';
import { QUESTION_RECORD_SQL, recordDescription } from './events.js';
import { dayIn } from './recent-marks.js';

/**
 * What the runs came to. Every list of runs and the calendar read it from here,
 * so that an automation that runs every minute and one that runs once a month are read the same way: a row is a result,
 * not a run, and the runs of a day that came to the same thing share one.
 */

/** A page ends with the day in which it reached this many rows. */
const PAGE_ROWS = 200;
const DAY_MS = 86_400_000;
/** Runs whose work the usual time is taken from. */
const USUAL_OF = 9;

/** What a run did that a person can go and look at, besides the tasks it made or asked and the result it handed over. */
const SHOWN_OPERATIONS_SQL = sqlOperationList(['destinations.send', 'tasks.comment', 'tasks.stop']);

/** The runs of an automation that something came of, a value changed or sent back on its way among them; those that made a task or asked one for work are also in `tasks`. */
function gains(db: DatabaseSync) {
  const known = new Map<SQLOutputValue, { tasks: Set<number>; any: Set<number> }>();
  return (uuid: SQLOutputValue, id: string) => {
    let found = known.get(uuid);
    if (!found) {
      const tasks = automationRunsWithTasks(db, id);
      const others = db.prepare(`SELECT number FROM automation_runs WHERE automation_id=? AND delivery IS NOT NULL
        UNION SELECT run_number FROM automation_operations WHERE automation_id=? AND run_number IS NOT NULL
          AND outcome='done' AND name IN (${SHOWN_OPERATIONS_SQL})
        UNION SELECT run_number FROM automation_pass_steps WHERE automation_id=? AND run_number IS NOT NULL AND outcome IN ('changed','rejected')`).all(uuid, uuid, uuid);
      found = { tasks, any: new Set([...tasks, ...others.map(row => Number(row.number))]) };
      known.set(uuid, found);
    }
    return found;
  };
}

const outcomeOf = (row: DbRow, any: ReadonlySet<number>): AutomationRunOutcome => row.state === 'waiting' || row.state === 'running' ? 'active'
  : row.state === 'done' ? any.has(Number(row.number)) ? 'result' : 'quiet' : row.state as 'skipped' | 'failed' | 'stopped';

/** Counts and times differ between runs that came to the same thing. */
const withoutNumbers = (value: SQLOutputValue | undefined) => typeof value === 'string' ? value.replace(/\d+(?:[.,:]\d+)*/g, '#') : null;

/** Runs that came to the same result, newest first. `alone`: work of its own, or something it left, sets a run's row apart from other days'. */
export type RunGroup = { uuid: SQLOutputValue; automationId: string; key: string; alone: boolean; outcome: AutomationRunOutcome; rows: [DbRow, ...DbRow[]] };

/**
 * The runs, given newest first, as the results of each day. A run at work and one with a task of its own never share a
 * row; what a run handed over is told apart by its words, a value it changed or sent back by the task it belongs to, and everything else by its words without their numbers. What
 * started them is part of the result, so that a run by hand stands beside those that signals started.
 */
export function* resultDays(db: DatabaseSync, runs: Iterable<DbRow>, timezone: string): Generator<{ day: string; groups: RunGroup[] }> {
  const gained = gains(db), dayOf = dayIn(timezone);
  let day: string | null = null, groups = new Map<string, RunGroup>();
  for (const row of runs) {
    const uuid = row.automation_id!, automationId = String(row.automation_external_id), number = Number(row.number);
    const { tasks, any } = gained(uuid, automationId);
    const outcome = outcomeOf(row, any);
    const at = dayOf(String(row.at));
    if (day !== null && at !== day) {
      yield { day, groups: [...groups.values()] };
      groups = new Map();
    }
    day = at;
    const own = outcome === 'active' || outcome !== 'skipped' && tasks.has(number);
    const key = JSON.stringify([uuid, outcome, row.mode, ...own ? [number] : [row.trigger_kind, row.started_by !== null, row.reason_kind, row.resolved_at !== null,
      row.passed, outcome === 'result' ? row.summary ?? row.task_id : withoutNumbers(row.summary ?? row.error ?? row.condition_result ?? row.reason)]]);
    const group = groups.get(key);
    if (group) group.rows.push(row);
    else groups.set(key, { uuid, automationId, key, alone: own || outcome === 'result', outcome, rows: [row] });
  }
  if (day !== null) yield { day, groups: [...groups.values()] };
}

type Section = { day: string; from: string; days: number; groups: RunGroup[] };
const dayNumber = (day: string) => Date.parse(day) / DAY_MS;
/** Counted from a Monday, so that a week is Monday to Sunday. */
const weekOf = (day: string) => Math.floor((dayNumber(day) + 3) / 7);

/**
 * Days in a row, of one week, on which nothing but the same one thing happened read as one; today is always its own.
 * Within the week a section is the same wherever reading starts, so a row is found again by any of its runs.
 */
function* resultSections(days: Iterable<{ day: string; groups: RunGroup[] }>, today: string): Generator<Section> {
  let last = null as Section | null;
  for (const { day, groups } of days) {
    const [newer, other]: RunGroup[] = last?.groups ?? [], [older, more] = groups;
    if (last && newer && older && !other && !more && !newer.alone && newer.key === older.key
      && last.day !== today && dayNumber(last.from) - dayNumber(day) === 1 && weekOf(last.day) === weekOf(day)) {
      last = { ...last, from: day, days: last.days + 1, groups: [{ ...newer, rows: [...newer.rows, ...older.rows] }] };
      continue;
    }
    if (last) yield last;
    last = { day, from: day, days: 1, groups };
  }
  if (last) yield last;
}

/** The runs a list is of, newest first, read as they are asked for. */
export function runRows(db: DatabaseSync, of: RunsOf, also: [string, ...(string | number)[]][] = []): Iterable<DbRow> {
  const found = runFilters(db, of);
  if (!found) return [];
  const filters = [...found.owners, ...found.runs, ...also], read = bundleRunScope(of.scope);
  return db.prepare(`SELECT ${RUN_SUMMARY_COLUMNS} FROM automation_runs r JOIN automations a ON a.id=r.automation_id
    WHERE ${[read.owned('r'), ...filters.map(([sql]) => sql)].join(' AND ')}
    ORDER BY r.at DESC,${of.automation ? '' : 'a.number DESC,'}r.number DESC`).iterate(read.params, ...filters.flatMap(([, ...values]) => values));
}

/** The questions the tasks have open, by the IDs of their records, as JSON. */
function openAsked(db: DatabaseSync, ids: string): string {
  const logs = new Map<string, TaskLog[]>();
  for (const row of db.prepare(`SELECT l.task_id,${TASK_RECORD_COLUMNS} FROM json_each(?) i JOIN tasks t ON t.external_id=i.value
    JOIN task_log l ON l.task_id=t.id ${TASK_RECORD_JOINS}
    WHERE EXISTS (SELECT 1 FROM task_log a WHERE a.task_id=t.id AND json_extract(a.entry,'$.kind')='asked') AND ${QUESTION_RECORD_SQL} ORDER BY l.task_id,l.ordinal`).iterate(ids)) {
    const task = String(row.task_id);
    logs.set(task, [...logs.get(task) ?? [], taskEvent(row, null)]);
  }
  return JSON.stringify([...logs.values()].flatMap(log => openQuestions(log).map(asked => asked.id)));
}
/** Whether the record `l` brought its task `t` to the end, or to the review, it stands at. */
const SETTLED_SQL = `coalesce(l.kind='reported' AND CASE WHEN t.base_state IN ('waiting','done') THEN json_extract(l.entry,'$.toState') IN ('waiting','done')
  ELSE t.base_state='stopped' AND json_extract(l.entry,'$.toState')='stopped' END,0)`;
/**
 * The record a task `t` speaks through, the one choice every reader of its words follows: a question while it is open ($open, openAsked),
 * else what brought the task to where it stands, else the last it reported. So a result sent back gives way to what came after it.
 */
const SPEAKING_SQL = `(SELECT l.id FROM task_log l WHERE l.task_id=t.id AND (l.kind='reported' OR l.id IN (SELECT value FROM json_each($open)))
  AND json_extract(l.entry,'$.title') IS NOT NULL ORDER BY l.kind='asked' DESC,${SETTLED_SQL} DESC,l.ordinal DESC LIMIT 1)`;

/** What the tasks ask or, once their work ended, reported, and what they handed over. */
function taskWords(db: DatabaseSync, tasks: ReadonlySet<string>) {
  const $ids = JSON.stringify([...tasks]);
  const rows = db.prepare(`SELECT t.external_id AS id,
      (SELECT json_extract(w.entry,'$.title') FROM task_log w WHERE w.id=${SPEAKING_SQL}
        AND (w.kind='asked' OR t.base_state IN ('waiting','done','error','stopped'))) AS reported,
      (SELECT json_group_array(name) FROM (SELECT d.name FROM deliverables d WHERE d.task_id=t.id AND d.dropped_at IS NULL
        ORDER BY d.id DESC LIMIT 2)) AS deliverables
    FROM json_each($ids) i JOIN tasks t ON t.external_id=i.value WHERE t.lifecycle<>'deleted'`).all({ $ids, $open: openAsked(db, $ids) });
  return new Map(rows.map(row => [String(row.id), {
    reported: row.reported === null ? null : String(row.reported), deliverables: JSON.parse(String(row.deliverables)) as string[],
  }]));
}

/** What the tasks a run handed work to say in full, and what each made to be read. */
export function describeWork(db: DatabaseSync, tasks: readonly string[]): z.infer<typeof automationRunWorkSchema>['tasks'] {
  const $ids = JSON.stringify(tasks);
  const rows = db.prepare(`SELECT t.id AS task_id,t.external_id,t.base_state,${SETTLED_SQL} AS settled,${TASK_RECORD_COLUMNS}
    FROM json_each($ids) i JOIN tasks t ON t.external_id=i.value LEFT JOIN task_log l ON l.id=${SPEAKING_SQL} ${TASK_RECORD_JOINS}
    WHERE t.lifecycle<>'deleted' ORDER BY i.key`).all({ $ids, $open: openAsked(db, $ids) });
  const made = db.prepare(`SELECT d.id,d.name,EXISTS (SELECT 1 FROM deliverable_versions v WHERE v.deliverable_id=d.id) AS versioned
    FROM deliverables d WHERE d.task_id=? AND d.dropped_at IS NULL ORDER BY d.id`);
  return rows.map(row => {
    const entry = row.id === null ? null : taskEvent(row, null);
    return { id: String(row.external_id),
      words: entry && { as: entry.kind === 'asked' ? 'question' : row.settled && row.base_state !== 'stopped' ? 'result' : 'progress',
        title: entry.title!, text: recordDescription(entry, row) },
      made: made.all(row.task_id!).map(({ id, name, versioned }) => ({ id: `D${id}`, name: String(name), versioned: Boolean(versioned) })) };
  });
}

/** How long the automation's latest finished work took, up to the hand-off of the tasks it made or asked: the middle one. */
function usualTime(db: DatabaseSync, uuid: SQLOutputValue, automationId: string): number | null {
  const times = db.prepare(`SELECT r.at,coalesce((SELECT max((SELECT min(d.at) FROM task_log d WHERE d.task_id=handed.id AND d.at>=r.at
        AND json_extract(d.entry,'$.toState') IN ('done','waiting'))) FROM (SELECT l.task_id AS id FROM task_log l WHERE ${taskOriginForRun('?', '+r.number')}
          UNION SELECT t.id FROM requests q JOIN tasks t ON t.external_id=q.task_id WHERE ${taskRequestForRun('q', '?', '+r.number')}) handed),r.finished_at) AS ended
    FROM automation_runs r WHERE r.automation_id=? AND r.mode='live' AND r.state='done' ORDER BY r.at DESC,r.number DESC LIMIT ?`)
    .all(automationId, automationId, uuid, USUAL_OF).map(row => Date.parse(String(row.ended)) - Date.parse(String(row.at))).sort((a, b) => a - b);
  return times.length < 3 ? null : times[times.length >> 1]!;
}

/** The groups as rows, each with what its newest run and the tasks that run handed work to say. */
export function describeResults(db: DatabaseSync, groups: readonly Pick<RunGroup, 'uuid' | 'automationId' | 'outcome' | 'rows'>[], read: RunScope): AutomationResultRow[] {
  const runs = runSummaries(db, groups.map(group => group.rows[0]), read);
  const tasks = new Set(runs.flatMap(run => run.tasks.map(task => task.id)));
  const words = taskWords(db, tasks), lastAsking = lastRunAsking(db, tasks);
  const usual = new Map<string, number | null>();
  return groups.map(({ uuid, automationId, outcome, rows }, index) => {
    const { automationId: _, ...run } = runs[index]!;
    // What a task does once a later run asked it for work is that run's result.
    const followed = run.tasks.filter(task => lastAsking(automationId, task.id) <= run.number);
    const atWork = outcome === 'active' || followed.some(task => task.state === 'doing');
    if (atWork && !usual.has(automationId)) usual.set(automationId, usualTime(db, uuid, automationId));
    const said = (row: DbRow) => String(row.summary ?? row.error ?? row.condition_result ?? row.reason);
    const alike = rows.every(row => said(row) === said(rows[0]));
    const times = (alike ? rows : rows.slice(0, 1)).reduce((sum, row) => sum + Number(row.count), 0);
    return {
      automationId, outcome, run, runs: rows.map(row => [Number(row.number), String(row.at)] as [number, string]),
      count: outcome === 'skipped' ? rows.reduce((sum, row) => sum + Number(row.count), 0) : rows.length, alike,
      received: run.event.kind === 'signal' && !run.event.manual ? times : null,
      followed: followed.map(task => task.id),
      reported: followed.length === 1 ? words.get(followed[0]!.id)?.reported ?? null : null,
      deliverables: followed.flatMap(task => words.get(task.id)?.deliverables ?? []).slice(0, 2),
      usualMs: atWork ? usual.get(automationId) ?? null : null,
    };
  });
}

type Results = z.infer<typeof automationRunResultsViewSchema>;
type ResultsPage = RunsOf & { timezone: string; now: Date; show: 'all' | 'result' | 'failed'; days: number; cursor?: string; run?: number };

/** The latest days with runs, each as its results, or only the row that holds one run. */
export function bundleRunResults(db: DatabaseSync, { timezone, now, show, days: limit, cursor, run, ...of }: ResultsPage): Results {
  const read = bundleRunScope(of.scope), dayOf = dayIn(timezone);
  const sectionsTo = (until: string | undefined) => resultSections(resultDays(db, runRows(db, of, until === undefined ? [] : [['r.at<=?', until]]), timezone), dayOf(now.toISOString()));
  if (run !== undefined) {
    const uuid = of.automation!.uuid, number = resolveBundleRunNumber(db, uuid, run);
    const at = db.prepare(`SELECT r.at FROM automation_runs r WHERE r.automation_id=$uuid AND r.number=$number AND ${read.owned('r')}`).get({ ...read.params, $uuid: uuid, $number: number })?.at;
    // Its week is over by then, whatever part of the last day is read.
    if (at !== undefined) for (const { day, from, groups } of sectionsTo(new Date(Date.parse(String(at)) + 7 * DAY_MS).toISOString())) {
      const group = groups.find(({ rows }) => rows.some(row => row.number === number));
      if (group) return { days: [{ day, from, rows: describeResults(db, [group], read) }], nextCursor: null, counts: null };
    }
    return { days: [], nextCursor: null, counts: null };
  }
  const groups: RunGroup[] = [], sections: Section[] = [];
  let nextCursor: string | null = null, days = 0;
  for (const section of sectionsTo(cursor && new Date(cursor).toISOString())) {
    const wanted = show === 'all' ? section.groups : section.groups.filter(group => group.outcome === show);
    if (!wanted.length) continue;
    if (days >= limit || groups.length >= PAGE_ROWS) { nextCursor = String(section.groups[0]!.rows[0].at); break; }
    days += section.days;
    sections.push({ ...section, groups: wanted });
    groups.push(...wanted);
  }
  const rows = describeResults(db, groups, read);
  let index = 0;
  return { days: sections.map(({ day, from, groups: own }) => ({ day, from, rows: rows.slice(index, index += own.length) })), nextCursor,
    counts: of.automation ? countRuns(db, of.automation, read) : null };
}

/**
 * Whether the run `r` failed and nothing worked since. A success marks the failures it mends only while the automation
 * stays on (`resolved_at`), so one after it was turned on anew, or of a later trial, is looked for here. Turning it off
 * mends nothing: whether a failure still asks for a look is another question (the attention of the list).
 */
const UNMENDED_SQL = `r.state='failed' AND r.resolved_at IS NULL AND NOT EXISTS (SELECT 1 FROM automation_runs later
  WHERE later.automation_id=r.automation_id AND later.number>r.number AND later.mode=r.mode AND later.state='done'
    AND (later.mode='trial' OR later.activation_epoch IS NOT r.activation_epoch))`;

/**
 * What each automation last came to, the latest first: a live run before a trial, then the latest one that something
 * came of or that failed with nothing working since. With none of those it is the latest run, a skipped one last. So a
 * check that found nothing, and a run still under way (`running`), leave the last result standing.
 */
export function bundleLatestResults(db: DatabaseSync, of: RunsOf): z.infer<typeof automationLatestResultsViewSchema>['results'] {
  const found = runFilters(db, of);
  if (!found) return [];
  const read = bundleRunScope(of.scope), gained = gains(db);
  const matching = [read.owned('r'), ...found.runs.map(([sql]) => sql)].join(' AND ');
  const going = db.prepare(`SELECT 1 FROM automation_runs r WHERE ${matching} AND r.automation_id=? AND r.state='running' LIMIT 1`);
  const last = db.prepare(`SELECT ${RUN_SUMMARY_COLUMNS} FROM automations a JOIN automation_runs r ON r.automation_id=a.id AND ${matching} WHERE a.id=?
    ORDER BY r.mode='live' DESC,
      (${UNMENDED_SQL} OR r.state='done' AND r.number IN (SELECT value FROM json_each(?))) DESC,
      r.state<>'skipped' DESC,r.at DESC,r.number DESC LIMIT 1`);
  const values = found.runs.flatMap(([, ...rest]) => rest);
  const groups: Pick<RunGroup, 'uuid' | 'automationId' | 'outcome' | 'rows'>[] = [], running = new Set<string>();
  for (const { uuid, id } of db.prepare(`SELECT a.id AS uuid,a.external_id AS id FROM automations a ${found.owners.length ? `WHERE ${found.owners.map(([sql]) => sql).join(' AND ')}` : ''} ORDER BY a.number DESC`)
    .all(...found.owners.flatMap(([, ...rest]) => rest))) {
    const automationId = String(id), { any } = gained(uuid!, automationId);
    const row = last.get(read.params, ...values, uuid!, JSON.stringify([...any]));
    if (!row) continue;
    groups.push({ uuid: uuid!, automationId, outcome: outcomeOf(row, any), rows: [row] });
    if (going.get(read.params, ...values, uuid!)) running.add(automationId);
  }
  return describeResults(db, groups, read).map(row => ({ ...row, running: running.has(row.automationId) })).sort((a, b) => Date.parse(b.run.at) - Date.parse(a.run.at));
}

function countRuns(db: DatabaseSync, automation: NonNullable<RunsOf['automation']>, read: RunScope): NonNullable<Results['counts']> {
  const row = db.prepare(`SELECT coalesce(sum(CASE WHEN r.state='skipped' THEN r.count ELSE 1 END),0) AS total,count(*) FILTER (WHERE r.state='failed') AS failed,
    count(*) FILTER (WHERE r.state='done' AND r.number IN (SELECT value FROM json_each(?))) AS result
    FROM automation_runs r WHERE r.automation_id=? AND ${read.owned('r')}`)
    .get(read.params, JSON.stringify([...gains(db)(automation.uuid, automation.id).any]), automation.uuid)!;
  return { all: Number(row.total), result: Number(row.result), failed: Number(row.failed) };
}
