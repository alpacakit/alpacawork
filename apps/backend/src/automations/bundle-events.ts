import type { DatabaseSync } from 'node:sqlite';
import { automationEventDisplay, automationEventMatches, automationEventSchema, automationEvents, automationSignalDisplay,
  type AutomationConfig, type ProgramAutomationEvent, type ProgramAutomationOn } from '@alpacawork/contract/automation-program';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { matchTaskSkills, tasksWithSkillsAt } from '../analysis/run-skills.js';
import { readTallyScope } from '../analysis/tally-scope.js';
import { recentTaskEvents, readTaskEventReference, type TaskEvent } from './events.js';
import { nextAutomationTimes } from './schedule.js';
import { readBundleEvent } from './bundle-runs.js';
import { bundleRunScope, bundleTaskProject } from './bundle-run-scope.js';
import type { BundleAutomation } from './bundle-store.js';

type EventConfig = Pick<AutomationConfig, 'on' | 'timezone'>;
type TaskProgramEvent = Extract<ProgramAutomationEvent, { task: unknown }>;
const WEEK_MS = 7 * 86_400_000;
const SKILL_EVIDENCE_WAIT_MS = 60_000;

export function wordsPrefix(value: string, bytes: number) {
  const encoded = Buffer.from(value);
  if (encoded.length <= bytes) return { text: value, truncated: false };
  let end = bytes;
  while ((encoded[end]! & 0xc0) === 0x80) end--;
  return { text: encoded.subarray(0, end).toString('utf8'), truncated: true };
}

export function programTaskEvent(on: ProgramAutomationOn, source: TaskEvent): TaskProgramEvent | null {
  const reader = automationEvents[on.event];
  if (reader.taskRecord?.event !== source.event) return null;
  const fields = Object.fromEntries(reader.taskRecord.fields.map(field => [field, source[field as keyof TaskEvent]]));
  const text = wordsPrefix(source.description, 65_536);
  const common = {
    ref: source.key, at: source.at, manual: false, title: source.title, description: text.text,
    ...(text.truncated ? { descriptionTruncated: true as const } : {}),
    task: { id: source.fields['task.id']!, title: source.fields['task.title']!, state: source.fields['task.state'],
      userRequested: source.userRequested, origin: source.origin },
  };
  const event = reader.event.parse({ ...common, ...fields, kind: on.event });
  return 'task' in event ? event : null;
}

export function bundleTaskMatch(db: DatabaseSync, config: Pick<EventConfig, 'on'>, event: TaskProgramEvent, row: TaskEvent,
  tallySince: number | null, now: Date): 'match' | 'miss' | 'pending' | 'unavailable' {
  const { on } = config;
  if (!automationEventMatches(on, event, row)) return 'miss';
  const skills = on.where && 'skills' in on.where ? on.where.skills : undefined;
  if (!skills) return 'match';
  const deadline = Date.parse(event.at) + SKILL_EVIDENCE_WAIT_MS;
  const result = matchTaskSkills(db, event.task.id, event.at, tallySince, skills, deadline);
  return result === 'match' || result === 'miss' ? result : result === 'pending' && now.getTime() < deadline ? 'pending' : 'unavailable';
}

export const signalFilterMiss = { kind: 'event_not_matched', reason: 'The signal did not match the event filter' } as const;

type EventSource = { event?: string; syntheticEvent?: unknown };
export function bundleEventChoice(db: DatabaseSync, root: string, config: EventConfig, project: string | null,
  automation: BundleAutomation | null, choice: EventSource, now: Date): ProgramAutomationEvent | null {
  const { on } = config;
  if (choice.syntheticEvent !== undefined) {
    const source = choice.syntheticEvent;
    const parsed = automationEventSchema.parse(source && typeof source === 'object' && !Array.isArray(source)
      ? { ...source, manual: true } : source);
    if (parsed.kind !== on.event) throw new Problem(PROBLEM_CODE.invalidInput, 'Use the event kind declared in config');
    if ('task' in parsed) {
      const owner = bundleTaskProject(db, parsed.task.id);
      if (!owner || (project !== null && owner.id !== project)) throw new Problem(PROBLEM_CODE.notFound, 'The event task does not exist in this project');
    }
    return parsed;
  }
  if (choice.event === undefined) return automationEvents[on.event].manual?.(now.toISOString()) ?? null;
  for (const event of candidateEvents(db, root, config, project, automation, now, choice.event)) return event;
  throw new Problem(PROBLEM_CODE.notFound, 'Choose a recent matching event');
}

export function bundleScheduleTimes(config: EventConfig, after: Date, count = 1, before?: Date) {
  const { where } = config.on;
  if (!where || !('cron' in where)) throw new Error('A schedule reader requires a cron expression');
  return nextAutomationTimes(where.cron, config.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, after, count, before);
}

function* trialTaskChoices(db: DatabaseSync, on: ProgramAutomationOn, rows: Iterable<TaskEvent>, tallySince: number | null) {
  const skills = on.where && 'skills' in on.where ? on.where.skills : undefined;
  const batch: TaskProgramEvent[] = [];
  for (const source of rows) {
    const event = programTaskEvent(on, source);
    if (!event || !automationEventMatches(on, event, source)) continue;
    const choice = { ...event, manual: true };
    if (!skills) yield choice;
    else {
      batch.push(choice);
      if (batch.length === 16) yield* tasksWithSkillsAt(db, batch.splice(0), tallySince, skills, SKILL_EVIDENCE_WAIT_MS);
    }
  }
  if (skills) yield* tasksWithSkillsAt(db, batch, tallySince, skills, SKILL_EVIDENCE_WAIT_MS);
}

function* candidateEvents(db: DatabaseSync, root: string, config: EventConfig, project: string | null,
  automation: BundleAutomation | null, now: Date, ref?: string, display = false): Iterable<ProgramAutomationEvent> {
  const { on } = config, row = automationEvents[on.event];
  const since = new Date(now.getTime() - WEEK_MS).toISOString();
  switch (row.candidates) {
    case 'next': {
      const time = ref === undefined ? bundleScheduleTimes(config, now)[0] : ref;
      if (time && Number.isFinite(Date.parse(time))) {
        const event = row.manual?.(new Date(time).toISOString());
        if (event && automationEventMatches(on, event)) yield event;
      }
      break;
    }
    case 'task': {
      const tallySince = readTallyScope(root);
      const rows = ref === undefined ? recentTaskEvents(db, project, since, now.toISOString(), display && row.taskRecord ? {
        event: row.taskRecord.event, matchWords: on.event === 'task.message' && !!on.where.contains,
      } : undefined) : readTaskEventReference(db, project, ref);
      if (display) {
        yield* trialTaskChoices(db, on, rows, tallySince);
        break;
      }
      for (const source of rows) {
        if (source.at < since) continue;
        const event = programTaskEvent(on, source);
        if (event && bundleTaskMatch(db, config, event, source, tallySince, now) === 'match') yield { ...event, manual: true };
      }
      break;
    }
    case 'retained': {
      if (!automation) break;
      const read = bundleRunScope(project);
      for (const run of db.prepare(`SELECT r.number FROM automation_runs r WHERE r.automation_id=? AND r.trigger_kind=? AND r.mode='live'
        AND r.last_at>=? AND (? IS NULL OR r.trigger_ref=? OR 'run:' || r.number=?) AND ${read.owned('r')} ORDER BY r.number DESC`)
        .iterate(read.params, automation.uuid, on.event, since, ref ?? null, ref ?? null, ref ?? null)) {
        const event = readBundleEvent(db, { uuid: automation.uuid, number: Number(run.number) });
        if (event && automationEventMatches(on, event)) yield { ...event, manual: true };
      }
      break;
    }
  }
}

function collectCandidates(events: Iterable<ProgramAutomationEvent>): ProgramAutomationEvent[] {
  const candidates: ProgramAutomationEvent[] = [];
  const refs = new Set<string>();
  for (const event of events) {
    if (refs.has(event.ref)) continue;
    refs.add(event.ref);
    candidates.push(event);
    if (candidates.length === 5) break;
  }
  return candidates;
}

export function bundleEventCandidates(db: DatabaseSync, root: string, config: EventConfig, project: string | null,
  automation: BundleAutomation | null, now: Date): ProgramAutomationEvent[] {
  return collectCandidates(candidateEvents(db, root, config, project, automation, now));
}

function signalTrialCandidates(db: DatabaseSync, automation: BundleAutomation, project: string | null, since: string) {
  const read = bundleRunScope(project);
  const rows = db.prepare(`WITH recent AS MATERIALIZED (
    SELECT max(r.number) AS number,r.trigger_ref,coalesce(d.event ->> '$.at',r.last_at) AS event_at,
      coalesce(d.event -> '$.items[0].data',i.item -> '$.data') AS data
    FROM automation_runs r
    LEFT JOIN automation_run_data d ON d.automation_id=r.automation_id AND d.run_number=r.number
    LEFT JOIN automation_signal_items i ON i.automation_id=r.automation_id AND i.run_number=r.number AND i.sequence=(
      SELECT max(s.sequence) FROM automation_signal_items s WHERE s.automation_id=r.automation_id AND s.run_number=r.number)
    WHERE r.automation_id=? AND r.trigger_kind='signal' AND r.mode='live' AND r.last_at>=? AND ${read.owned('r')}
      AND (i.item IS NOT NULL OR json_type(d.event,'$.items[0]')='object')
    GROUP BY r.trigger_ref ORDER BY number DESC LIMIT 5
  )
  SELECT trigger_ref,event_at,CASE WHEN number=(SELECT max(number) FROM recent) THEN data END AS example,
    (SELECT json_group_array(json_array(key,value,type)) FROM (
      SELECT substr(key,1,120) AS key, substr(CASE type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false'
        WHEN 'null' THEN 'null' ELSE value END,1,240) AS value,type
      FROM json_each(recent.data) WHERE json_type(recent.data)='object' LIMIT 12)) AS fields
  FROM recent ORDER BY number DESC`).all(read.params, automation.uuid, since);
  return {
    candidates: rows.map(row => ({ ref: String(row.trigger_ref), at: String(row.event_at), kind: 'signal' as const,
      ...automationSignalDisplay(JSON.parse(String(row.fields))) })),
    example: typeof rows[0]?.example === 'string' ? JSON.parse(rows[0].example) : null,
  };
}

export function bundleTrialCandidates(db: DatabaseSync, root: string, config: EventConfig, project: string | null,
  automation: BundleAutomation, now: Date) {
  switch (automationEvents[config.on.event].candidates) {
    case 'next': return { candidates: [], example: null };
    case 'retained': return signalTrialCandidates(db, automation, project, new Date(now.getTime() - WEEK_MS).toISOString());
    case 'task': {
      const events = collectCandidates(candidateEvents(db, root, config, project, automation, now, undefined, true));
      const candidates = events.map(event => ({ ref: event.ref, at: event.at, kind: event.kind, ...automationEventDisplay(event) }));
      const event = events[0] && readTaskEventReference(db, project, events[0].ref)
        .map(source => programTaskEvent(config.on, source)).find(event => event !== null);
      if (!event) return { candidates, example: null };
      const { kind: _kind, at: _at, ref: _ref, manual: _manual, ...example } = event;
      return { candidates, example };
    }
  }
}
