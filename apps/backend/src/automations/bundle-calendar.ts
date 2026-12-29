import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { CommandInput } from '@alpacawork/contract/commands';
import { CALENDAR_DAYS, type AutomationConfig, type automationCalendarSchema } from '@alpacawork/contract/automation-program';
import { bundleScheduleTimes } from './bundle-events.js';
import { describeResults, resultDays, runRows, type RunGroup } from './bundle-run-results.js';
import { bundleRunScope } from './bundle-run-scope.js';
import { automationLocalDay, runnableConfig, type BundleAutomation } from './bundle-store.js';
import { runFilters } from './bundle-runs.js';
import { dayIn, MANY_A_DAY } from './recent-marks.js';
import { nextAutomationTimes } from './schedule.js';

type Calendar = z.infer<typeof automationCalendarSchema>;
type Entry = Calendar['entries'][number];

/** What the runs came to and when the schedules run next; with `disabled`, also when the disabled ones would. A day on which an automation runs many times is one row of it. */
export function bundleCalendar(db: DatabaseSync, root: string, { under, timezone, automation, scope, now, disabled = false, ...range }:
  Omit<CommandInput<'automation/calendar'>, 'automation' | 'timezone'> & { automation?: BundleAutomation; timezone: string; scope: string | null; now: Date }): Calendar {
  // Times are kept, and so compared, with their milliseconds.
  const start = new Date(range.start).toISOString(), end = new Date(range.end).toISOString();
  const entries: Entry[] = [], busyDays = new Map<string, Calendar['busyDays'][number]>();
  const read = bundleRunScope(scope), of = { automation, scope, under };
  const filters = runFilters(db, of)?.owners;
  if (!filters) return { entries: [], busyDays: [] };
  const past = runRows(db, of, [["r.mode='live' AND r.state<>'skipped' AND a.deleted=0 AND r.at>=? AND r.at<?", start, end]]);
  const drawn: RunGroup[] = [];
  const runsOn = new Map<string, number>(), dayKey = (id: string, day: string) => `${id} ${day}`;
  for (const { day, groups } of resultDays(db, past, timezone)) {
    for (const automationId of new Set(groups.map(group => group.automationId))) {
      const own = groups.filter(group => group.automationId === automationId);
      const count = own.reduce((sum, group) => sum + group.rows.length, 0);
      runsOn.set(dayKey(automationId, day), count);
      if (count <= MANY_A_DAY) {
        // Each run stands at its own time.
        drawn.push(...own.flatMap(group => group.rows.map((row): RunGroup => ({ ...group, rows: [row] }))));
        continue;
      }
      const failed = own.filter(group => group.outcome === 'failed'), results = own.filter(group => group.outcome === 'result');
      const runs = (list: RunGroup[]) => list.reduce((sum, group) => sum + group.rows.length, 0);
      busyDays.set(dayKey(automationId, day), { automationId, name: '', day, count, failed: runs(failed),
        unresolved: runs(failed.filter(group => group.rows[0].resolved_at === null)) });
      drawn.push(...own.filter(group => group.outcome === 'active'), ...failed, ...results.length <= MANY_A_DAY ? results : []);
    }
  }
  const automations = db.prepare(`SELECT a.external_id,a.name,a.enabled,v.config FROM automations a
    LEFT JOIN automation_versions v ON v.automation_id=a.id AND v.digest=coalesce(a.live_digest,a.latest_digest)
    WHERE ${['a.deleted=0', ...filters.map(([sql]) => sql), ...automation ? ['a.id=?'] : []].join(' AND ')} ORDER BY a.number`)
    .all(...filters.flatMap(([, ...values]) => values), ...automation ? [automation.uuid] : []);
  const names = new Map(automations.map(row => [String(row.external_id), String(row.name)]));
  for (const result of describeResults(db, drawn, read)) {
    const times = result.runs, first = times.at(-1)![1];
    entries.push({ automationId: result.automationId, name: names.get(result.automationId) ?? result.automationId, at: first,
      until: times.length > 1 ? times[0]![1] : null, count: times.length, outcome: result.outcome as Entry['outcome'],
      followed: result.followed, run: { number: result.run.number, state: result.run.state, tasks: result.run.tasks, recoveredAt: result.run.recoveredAt, phase: result.run.phase, passed: result.run.passed },
      received: result.received,
      text: (result.outcome === 'failed' ? null : result.reported ?? (result.run.tasks.length === 1 ? result.run.tasks[0]!.title : null)) ?? result.run.summary ?? result.run.error?.message ?? result.run.reason });
  }

  const dayOf = dayIn(timezone), last = new Date(end);
  const days = now >= last ? [] : [new Date(Math.max(Date.parse(start) - 1, now.getTime())), ...nextAutomationTimes('0 0 * * *', timezone, new Date(Math.max(Date.parse(start), now.getTime())), CALENDAR_DAYS + 1, last)
    .map(midnight => new Date(Date.parse(midnight) - 1))].filter(from => from < last);
  for (const row of automations) {
    if (!row.enabled && !disabled || row.config === null) continue;
    const saved = JSON.parse(String(row.config)) as AutomationConfig;
    if (Array.isArray(saved.on) || !('event' in saved.on) || saved.on.event !== 'schedule') continue;
    const automationId = String(row.external_id), name = String(row.name);
    const config = runnableConfig(root, saved, timezone), { until } = config.limits;
    for (const [index, from] of days.entries()) {
      const times = bundleScheduleTimes(config, from, MANY_A_DAY + 1, days[index + 1] ? new Date(days[index + 1]!.getTime() + 1) : last)
        .filter(at => !until || automationLocalDay(config.timezone, new Date(at)) <= until);
      if (!times.length) continue;
      const day = dayOf(times[0]!), key = dayKey(automationId, day), before = runsOn.get(key) ?? 0;
      if (before + times.length > MANY_A_DAY) {
        if (!busyDays.has(key)) busyDays.set(key, { automationId, name, day, count: before, failed: 0, unresolved: 0 });
        continue;
      }
      entries.push(...times.map((at): Entry => ({ automationId, name, at, until: null, count: 1, outcome: 'scheduled', followed: [], run: null, received: null, text: null })));
    }
  }
  return { entries: entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
    busyDays: [...busyDays.values()].map(row => ({ ...row, name: names.get(row.automationId) ?? row.automationId })) };
}
