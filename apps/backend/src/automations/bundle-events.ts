import type { DatabaseSync } from 'node:sqlite';
import { AUTOMATION_MAX_BYTES, automationEventDisplay, automationEventInputSchema, automationEventMatches, automationEvents, automationSignalDataDisplay, automationSignalDisplay, automationSignalTitleKeys,
  type AutomationConfig, type ProgramAutomationEvent, type ProgramAutomationOn } from '@alpacawork/contract/automation-program';
import { parseInput, Problem, PROBLEM_CODE } from '@alpacawork/core';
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
  while (end > 0 && (encoded[end]! & 0xc0) === 0x80) end--;
  return { text: encoded.subarray(0, end).toString('utf8'), truncated: true };
}

export function programTaskEvent(on: ProgramAutomationOn, source: TaskEvent): TaskProgramEvent | null {
  const reader = automationEvents[on.event];
  if (reader.taskRecord?.event !== source.event) return null;
  const fields = Object.fromEntries(reader.taskRecord.fields.map(field => [field, source[field as keyof TaskEvent]]));
  const text = wordsPrefix(source.description, AUTOMATION_MAX_BYTES);
  const common = {
    ref: source.key, at: source.at, manual: false, title: source.title, description: text.text,
    descriptionTruncated: text.truncated,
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
    const parsed = parseInput(automationEventInputSchema, choice.syntheticEvent);
    if (parsed.kind !== on.event) throw new Problem(PROBLEM_CODE.invalidInput, 'Use the event kind declared in config', undefined,
      { reason: { kind: 'automation_event_kind_mismatch' } });
    if ('task' in parsed) {
      const owner = bundleTaskProject(db, parsed.task.id);
      if (!owner || (project !== null && owner.id !== project)) throw new Problem(PROBLEM_CODE.notFound, 'The event task does not exist in this project', undefined,
        { reason: { kind: 'automation_event_task_missing' } });
    }
    return parsed;
  }
  if (choice.event === undefined) return automationEvents[on.event].manual?.(now.toISOString()) ?? null;
  for (const event of candidateEvents(db, root, config, project, automation, now, choice.event)) return event;
  throw new Problem(PROBLEM_CODE.notFound, 'Choose a recent matching event', undefined,
    { reason: { kind: 'automation_event_not_recent' } });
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

function retainedSignalData(project: string | null, automation: BundleAutomation, now: Date, ref?: string) {
  const read = bundleRunScope(project);
  return {
    sql: `SELECT max(r.number) AS number,r.trigger_ref,coalesce(d.event ->> '$.at',r.last_at) AS event_at,
      coalesce(d.event -> '$.items[0].data',i.item -> '$.data') AS data
    FROM automation_runs r
    LEFT JOIN automation_run_data d ON d.automation_id=r.automation_id AND d.run_number=r.number
    LEFT JOIN automation_signal_items i ON i.automation_id=r.automation_id AND i.run_number=r.number AND i.sequence=(
      SELECT max(s.sequence) FROM automation_signal_items s WHERE s.automation_id=r.automation_id AND s.run_number=r.number)
    WHERE r.automation_id=$automation AND r.trigger_kind='signal' AND r.mode='live' AND r.last_at>=$since AND ${read.owned('r')}
      AND (i.item IS NOT NULL OR json_type(d.event,'$.items[0]')='object')
      ${ref === undefined ? '' : 'AND r.trigger_ref=$ref'}
    GROUP BY r.trigger_ref ORDER BY number DESC LIMIT ${ref === undefined ? 5 : 1}`,
    params: { ...read.params, $automation: automation.uuid, $since: new Date(now.getTime() - WEEK_MS).toISOString(),
      ...(ref === undefined ? {} : { $ref: ref }) },
  };
}

function signalTrialCandidates(db: DatabaseSync, automation: BundleAutomation, project: string | null, now: Date) {
  const recent = retainedSignalData(project, automation, now);
  const rows = db.prepare(`WITH recent AS MATERIALIZED (${recent.sql}), display AS (
    SELECT *, (SELECT f.value FROM json_each(recent.data) f
      JOIN json_each($titleKeys) k ON k.value=f.key WHERE f.type='text' ORDER BY k.key LIMIT 1) AS full_title
    FROM recent
  )
  SELECT trigger_ref,event_at,CASE WHEN number=(SELECT max(number) FROM recent) THEN data END AS example,
    substr(full_title,1,240) AS title,length(full_title)>240 AS title_shortened,
    (SELECT json_group_array(json_array(substr(key,1,120),substr(words,1,240),type,length(key)>120 OR length(words)>240)) FROM (
      SELECT key,CASE type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false'
        WHEN 'null' THEN 'null' ELSE value END AS words,type
      FROM json_each(display.data) WHERE json_type(display.data)='object' LIMIT 13)) AS fields
  FROM display ORDER BY number DESC`).all({ ...recent.params, $titleKeys: JSON.stringify(automationSignalTitleKeys) });
  return {
    candidates: rows.map(row => {
      const fields: [string, string, string, 0 | 1][] = JSON.parse(String(row.fields));
      const excerpt = fields.slice(0, 12);
      const display = automationSignalDisplay(excerpt.map(([key, value, type]) => [key, value, type]));
      return { ref: String(row.trigger_ref), at: String(row.event_at), kind: 'signal' as const,
        title: typeof row.title === 'string' ? row.title : display.title, fields: display.fields,
        hasMore: row.title_shortened === 1 || fields.length > excerpt.length || excerpt.some(field => field[3] === 1) };
    }),
    example: typeof rows[0]?.example === 'string' ? JSON.parse(rows[0].example) : null,
  };
}

export function bundleTrialCandidateDetail(db: DatabaseSync, automation: BundleAutomation, project: string | null, now: Date, ref: string) {
  const selected = retainedSignalData(project, automation, now, ref);
  const row = db.prepare(`SELECT data FROM (${selected.sql})`).get(selected.params);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Choose a recent matching event', undefined,
    { reason: { kind: 'automation_event_not_recent' } });
  return automationSignalDataDisplay(typeof row.data === 'string' ? JSON.parse(row.data) : null);
}

export function bundleTrialCandidates(db: DatabaseSync, root: string, config: EventConfig, project: string | null,
  automation: BundleAutomation, now: Date) {
  switch (automationEvents[config.on.event].candidates) {
    case 'next': return { candidates: [], example: null };
    case 'retained': return signalTrialCandidates(db, automation, project, now);
    case 'task': {
      const events = collectCandidates(candidateEvents(db, root, config, project, automation, now, undefined, true));
      const candidates = events.map(event => ({ ref: event.ref, at: event.at, kind: event.kind, hasMore: false, ...automationEventDisplay(event) }));
      const event = events[0] && readTaskEventReference(db, project, events[0].ref)
        .map(source => programTaskEvent(config.on, source)).find(event => event !== null);
      if (!event) return { candidates, example: null };
      const { kind: _kind, at: _at, ref: _ref, manual: _manual, ...example } = event;
      return { candidates, example };
    }
  }
}
