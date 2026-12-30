import type { DatabaseSync } from 'node:sqlite';
import { automationEventDisplay, automationEventInputSchema, automationEventTaskId, automationOnDeclares, automationOnEvent, automationSignalDataDisplay,
  automationSignalDisplay, automationSignalTitleKeys, automationTriggerKind, automationTriggerMatches, automationTriggers,
  type ProgramAutomationEvent, type ProgramAutomationOn, type ProgramBeforeEvent, type ProgramTrigger, type TaskEventKind } from '@alpacawork/contract/automation-program';
import { parseInput, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { matchTaskSkills, tasksWithSkillsAt } from '../analysis/run-skills.js';
import { readTallyScope } from '../analysis/tally-scope.js';
import { recentTaskEvents, readTaskEventReference, type TaskEvent, type TaskProgramEvent } from './events.js';
import { arrivedReply } from './reply-pass.js';
import { nextAutomationTimes } from './schedule.js';
import { recentValues } from './value-events.js';
import { readBundleEvent } from './bundle-runs.js';
import { bundleRunScope, bundleTaskProject } from './bundle-run-scope.js';
import type { BundleAutomation, RunnableConfig } from './bundle-store.js';

type EventConfig = Pick<RunnableConfig, 'on' | 'timezone'>;
const WEEK_MS = 7 * 86_400_000;
const SKILL_EVIDENCE_WAIT_MS = 60_000;

/** The trigger as far as it can be told before the words it may look for have arrived. */
const withoutWords = (trigger: ProgramTrigger): ProgramTrigger =>
  trigger.where && 'contains' in trigger.where ? { ...trigger, where: { ...trigger.where, contains: undefined } } as ProgramTrigger : trigger;
const skillsOf = ({ where }: ProgramTrigger) => where && 'skills' in where ? where.skills : undefined;

/**
 * The event of one record that starts the automation: the first trigger in the order written that takes one of them.
 * A reply still on its way, or a trigger whose skill evidence may still arrive, holds the ones after it. One that can no longer be confirmed is
 * reported only when no other trigger takes the record.
 */
export function bundleRecordMatch(db: DatabaseSync, on: ProgramAutomationOn, events: readonly TaskEvent[], tallySince: number | null, now: Date):
  { match: 'match' | 'unavailable'; event: TaskProgramEvent } | { match: 'miss' | 'pending' } {
  let unconfirmed: TaskProgramEvent | undefined;
  for (const trigger of automationTriggers(on)) for (const source of events) {
    const { event } = source, skills = skillsOf(trigger);
    if (source.arriving) {
      if (automationTriggerMatches(withoutWords(trigger), event)) return { match: 'pending' };
      continue;
    }
    if (!automationTriggerMatches(trigger, event, source)) continue;
    if (!skills) return { match: 'match', event };
    const deadline = Date.parse(event.at) + SKILL_EVIDENCE_WAIT_MS;
    const result = matchTaskSkills(db, event.task.id, event.at, tallySince, skills, deadline);
    if (result === 'match') return { match: 'match', event };
    if (result === 'miss') continue;
    if (result === 'pending' && now.getTime() < deadline) return { match: 'pending' };
    unconfirmed ??= event;
  }
  return unconfirmed ? { match: 'unavailable', event: unconfirmed } : { match: 'miss' };
}

export const signalFilterMiss = { kind: 'event_not_matched', reason: 'The signal did not match the event filter' } as const;

type EventSource = { event?: string; syntheticEvent?: unknown };
export function bundleEventChoice(db: DatabaseSync, root: string, config: EventConfig, project: string | null,
  automation: BundleAutomation | null, choice: EventSource, now: Date): ProgramAutomationEvent | null {
  const { on } = config;
  if (choice.syntheticEvent !== undefined) {
    const parsed = parseInput(automationEventInputSchema, choice.syntheticEvent);
    if (!automationOnDeclares(on, parsed)) throw new Problem(PROBLEM_CODE.invalidInput, 'Use an event and action declared in config', undefined,
      { reason: { kind: 'automation_event_kind_mismatch' } });
    const taskId = automationEventTaskId(parsed);
    if (taskId !== null) {
      const owner = bundleTaskProject(db, taskId);
      if (!owner || (project !== null && owner.id !== project)) throw new Problem(PROBLEM_CODE.notFound, 'The event task does not exist in this project', undefined,
        { reason: { kind: 'automation_event_task_missing' } });
    }
    return parsed;
  }
  if (choice.event === undefined) return automationOnEvent(on).manual?.(now.toISOString()) ?? null;
  for (const event of candidateEvents(db, root, config, project, automation, now, choice.event)) return event;
  throw new Problem(PROBLEM_CODE.notFound, 'Choose a recent matching event', undefined,
    { reason: { kind: 'automation_event_not_recent' } });
}

export function bundleScheduleTimes(config: EventConfig, after: Date, count = 1, before?: Date) {
  const [trigger] = automationTriggers(config.on);
  if (!trigger || !('event' in trigger) || trigger.event !== 'schedule') throw new Error('A schedule reader requires a cron expression');
  return nextAutomationTimes(trigger.where.cron, config.timezone, after, count, before);
}

/** The choices of a trial: the first match of each record, reading the skills of 16 records at a time. */
function* trialTaskChoices(db: DatabaseSync, on: ProgramAutomationOn, records: Iterable<TaskEvent[]>, tallySince: number | null): Iterable<TaskProgramEvent> {
  type Match = { trigger: ProgramTrigger; event: TaskProgramEvent };
  let batch: Match[][] = [];
  const chosen = () => {
    const confirmed = new Set<Match>();
    for (const trigger of automationTriggers(on)) {
      const skills = skillsOf(trigger), matches = batch.flat().filter(match => match.trigger === trigger);
      if (!skills) for (const match of matches) confirmed.add(match);
      else if (matches.length) {
        const events = new Set<TaskProgramEvent>(tasksWithSkillsAt(db, matches.map(match => match.event), tallySince, skills, SKILL_EVIDENCE_WAIT_MS));
        for (const match of matches) if (events.has(match.event)) confirmed.add(match);
      }
    }
    const events = batch.flatMap(matches => matches.find(match => confirmed.has(match))?.event ?? []);
    batch = [];
    return events.map(event => ({ ...event, manual: true }));
  };
  for (const events of records) {
    const matches = automationTriggers(on).flatMap(trigger => events
      .filter(source => automationTriggerMatches(trigger, source.event, source)).map(({ event }) => ({ trigger, event })));
    if (!matches.length) continue;
    batch.push(matches);
    if (!skillsOf(matches[0]!.trigger) && batch.length === 1 || batch.length === 16) yield* chosen();
  }
  yield* chosen();
}

function* candidateEvents(db: DatabaseSync, root: string, config: EventConfig, project: string | null,
  automation: BundleAutomation | null, now: Date, ref?: string, display = false): Iterable<ProgramAutomationEvent> {
  const { on } = config, row = automationOnEvent(on), triggers = automationTriggers(on);
  const since = new Date(now.getTime() - WEEK_MS).toISOString();
  switch (row.candidates) {
    case 'next': {
      const time = ref === undefined ? bundleScheduleTimes(config, now)[0] : ref;
      if (time && Number.isFinite(Date.parse(time))) {
        const event = row.manual?.(new Date(time).toISOString());
        if (event && automationTriggerMatches(triggers[0]!, event)) yield event;
      }
      break;
    }
    case 'task': {
      const tallySince = readTallyScope(root);
      const records = ref === undefined ? recentTaskEvents(db, project, since, now.toISOString(), display ? {
        kinds: triggers.map(trigger => automationTriggerKind(trigger) as TaskEventKind),
        matchWords: triggers.some(({ where }) => where && 'contains' in where && where.contains !== undefined),
      } : undefined) : [readTaskEventReference(db, project, ref)];
      if (display) {
        yield* trialTaskChoices(db, on, records, tallySince);
        break;
      }
      for (const events of records) {
        if (events.some(({ event }) => event.at < since)) continue;
        const found = bundleRecordMatch(db, on, events, tallySince, now);
        if (found.match === 'match') yield { ...found.event, manual: true };
      }
      break;
    }
    case 'words': {
      for (const { event, arrived } of recentValues(db, project, new Set(triggers.map(trigger => automationTriggerKind(trigger) as ProgramBeforeEvent['kind'])),
        since, now.toISOString(), ref)) {
        const offered = row.source === 'reply' && event.kind === 'reply' ? arrivedReply({ ...event, value: arrived }) : event;
        if (triggers.some(trigger => automationTriggerMatches(trigger, offered, { description: arrived }))) yield { ...offered, manual: true };
      }
      break;
    }
    case 'retained': {
      if (!automation) break;
      const read = bundleRunScope(project);
      for (const run of db.prepare(`SELECT r.number FROM automation_runs r WHERE r.automation_id=? AND r.trigger_kind=? AND r.mode='live'
        AND r.last_at>=? AND (? IS NULL OR r.trigger_ref=? OR 'run:' || r.number=?) AND ${read.owned('r')} ORDER BY r.number DESC`)
        .iterate(read.params, automation.uuid, row.kind, since, ref ?? null, ref ?? null, ref ?? null)) {
        const event = readBundleEvent(db, { uuid: automation.uuid, number: Number(run.number) });
        if (event && automationTriggerMatches(triggers[0]!, event)) yield { ...event, manual: true };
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
  switch (automationOnEvent(config.on).candidates) {
    case 'next': return { candidates: [], example: null };
    case 'retained': return signalTrialCandidates(db, automation, project, now);
    case 'task': case 'words': {
      const events = collectCandidates(candidateEvents(db, root, config, project, automation, now, undefined, true));
      const candidates = events.map(event => ({ ref: event.ref, at: event.at, kind: event.kind, hasMore: false, ...automationEventDisplay(event) }));
      // A record's candidate leaves out long words, so the example reads it again.
      const event = automationOnEvent(config.on).candidates === 'words' ? events[0]
        : events[0] && readTaskEventReference(db, project, events[0].ref).find(({ event }) => event.kind === events[0]!.kind)?.event;
      if (!event) return { candidates, example: null };
      const { kind: _kind, at: _at, ref: _ref, manual: _manual, ...example } = event;
      return { candidates, example };
    }
  }
}
