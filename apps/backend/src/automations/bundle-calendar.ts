import type { DatabaseSync } from 'node:sqlite';
import type { CommandInput } from '@alpacawork/contract/commands';
import type { AutomationConfig, automationCalendarSchema } from '@alpacawork/contract/automation-program';
import type { z } from 'zod';
import { savedTimeZone } from '../receiver/person-state.js';
import { automationLocalDay, type RunnableConfig } from './bundle-store.js';
import { bundleScheduleTimes } from './bundle-events.js';
import { bundleRunScope } from './bundle-run-scope.js';

type Calendar = z.infer<typeof automationCalendarSchema>;
type Entry = Calendar['entries'][number];
const LIMIT = 1000;

export function bundleCalendar(db: DatabaseSync, root: string, input: CommandInput<'automation/calendar'>, scope: string | null, now: Date): Calendar {
  const { under = null } = input;
  if (scope !== null && under !== null && scope !== under) return { entries: [], truncated: false };

  const project = scope ?? under;
  const live = `SELECT a.id,a.external_id,a.name,a.number,v.config FROM automations a
    JOIN automation_versions v ON v.automation_id=a.id AND v.digest=a.live_digest
    WHERE a.enabled=1 AND a.deleted=0 AND json_extract(v.config,'$.on.event')='schedule'`;
  const branch = `WITH RECURSIVE branch(id) AS (
    SELECT id FROM tasks WHERE external_id=?
    UNION SELECT t.id FROM tasks t JOIN branch ON t.parent_id=branch.id WHERE t.kind='project'
  )`;
  const schedules = project === null ? db.prepare(live + ' ORDER BY a.number').all()
    : db.prepare(`${scope === null ? branch : ''} ${live}
      AND a.project_task_id IN (${scope === null ? 'SELECT id FROM branch' : 'SELECT id FROM tasks WHERE external_id=?'})
      UNION ALL ${live} AND a.project_task_id IS NULL ORDER BY number`).all(project);
  if (!schedules.length) return { entries: [], truncated: false };

  const start = new Date(input.start), end = new Date(input.end);
  const historyEnd = new Date(Math.min(end.getTime(), now.getTime()));
  const read = bundleRunScope(scope);
  const history = start < historyEnd ? db.prepare(`SELECT a.external_id, a.name, r.at, r.state
    FROM automation_runs r JOIN automations a ON a.id=r.automation_id
    WHERE r.automation_id IN (SELECT value FROM json_each(?)) AND r.at>=? AND r.at<?
      AND r.mode='live' AND r.trigger_kind='schedule' AND r.state IN ('done','failed') AND ${read.owned('r')}
    ORDER BY r.at DESC, r.automation_id, r.number DESC LIMIT ?`)
    .all(read.params, JSON.stringify(schedules.map(row => row.id)), start.toISOString(), historyEnd.toISOString(), LIMIT + 1) : [];
  const entries: Entry[] = history.slice(0, LIMIT).map(row => ({
    automationId: String(row.external_id), name: String(row.name), at: String(row.at), state: row.state as 'done' | 'failed',
  }));

  const after = new Date(Math.max(start.getTime() - 1, now.getTime()));
  const upcoming: Entry[] = [];
  let truncated = history.length > LIMIT;
  if (after < end) {
    const timezone = savedTimeZone(root);
    for (const row of schedules) {
      // Include the nearest times across all schedules, even when one recurs every minute.
      const config: RunnableConfig = { timezone, ...JSON.parse(String(row.config)) as AutomationConfig };
      const until = config.limits.until;
      if (until && automationLocalDay(config.timezone, after) > until) continue;
      for (const at of bundleScheduleTimes(config, after, LIMIT + 1, end)) {
        if (until && automationLocalDay(config.timezone, new Date(at)) > until) break;
        upcoming.push({ automationId: String(row.external_id), name: String(row.name), at, state: 'scheduled' });
      }
      if (upcoming.length > LIMIT) {
        truncated = true;
        upcoming.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
        upcoming.length = LIMIT;
      }
    }
  }
  return { entries: [...entries, ...upcoming], truncated };
}
