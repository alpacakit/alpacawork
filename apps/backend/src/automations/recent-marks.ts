import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { AutomationRecent } from '@alpacawork/contract/automation-program';
import { automationOpenTasksAsked } from './automation-task-records.js';
import type { RunScope } from './bundle-run-scope.js';
import { gainsSince, outcomeOf } from './run-outcome.js';

/** More live runs than this in a day, and a list or a calendar speaks of the day rather than of each run. */
export const MANY_A_DAY = 7;
const MARKS = 7;
const DAY_MS = 86_400_000;

/** The local day of a time, by one formatter. */
export function dayIn(timezone: string): (at: string) => string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return at => day.format(new Date(at));
}

type Mark = AutomationRecent['marks'][number];
type Row = Record<string, SQLOutputValue>;
/** The mark of a run that ended: what it came to, a failure told apart once something worked since. */
const markOf = (row: Row, any: ReadonlySet<number>): Mark => row.resolved_at === null ? outcomeOf(row, any) as Mark : 'recovered';
/** The mark that stands for several runs: the first of these that any of them has. */
const MARK_ORDER = ['failed', 'recovered', 'result', 'quiet', 'stopped'] as const;

/**
 * Reads how an automation's latest live runs ended: run by run, or day by day once it runs many times a day, and what it
 * still has under way. Many a day is told by the newest runs lying within 24 hours of each other, so that it does not
 * turn back to runs every midnight.
 */
export function recentMarks(db: DatabaseSync, read: RunScope): (automation: { uuid: string; id: string }, timezone: string) => AutomationRecent {
  const ended = db.prepare(`SELECT r.number,r.at,r.state,r.resolved_at FROM automation_runs r
    WHERE r.automation_id=$uuid AND r.mode='live' AND r.state IN ('done','failed','stopped') AND ${read.owned('r')} ORDER BY r.at DESC,r.number DESC`);
  const running = db.prepare(`SELECT 1 FROM automation_runs r INDEXED BY automation_running_owner
    WHERE r.automation_id=$uuid AND r.mode='live' AND r.state='running' AND ${read.owned('r')} LIMIT 1`);
  const gained = gainsSince(db), asked = automationOpenTasksAsked(db, read);
  return ({ uuid, id }, timezone) => {
    // More than a day apart, the runs read so far are all there is to say.
    const latest: Row[] = [], days: { day: string; rows: Row[] }[] = [], dayOf = dayIn(timezone);
    let often = false;
    for (const row of ended.iterate({ ...read.params, $uuid: uuid })) {
      latest.push(row);
      if (latest.length === MANY_A_DAY + 1) {
        often = Date.parse(String(latest[0]!.at)) - Date.parse(String(row.at)) < DAY_MS;
        if (!often) break;
      }
      const day = dayOf(String(row.at));
      if (days.at(-1)?.day !== day) {
        if (days.length === MARKS) break;
        days.push({ day, rows: [] });
      }
      days.at(-1)!.rows.push(row);
    }
    // One group of runs a mark, the newest first.
    const groups = often ? days.map(({ rows }) => rows) : latest.slice(0, MARKS).map(row => [row]);
    const { any } = gained(uuid, id, Math.min(...groups.flat().map(row => Number(row.number))));
    const marks = groups.map(rows => {
      const own = new Set(rows.map(row => markOf(row, any)));
      return MARK_ORDER.find(mark => own.has(mark))!;
    });
    return { by: often ? 'day' : 'run', marks: marks.reverse(), running: running.get({ ...read.params, $uuid: uuid }) !== undefined, asked: asked.get(id) ?? [] };
  };
}
