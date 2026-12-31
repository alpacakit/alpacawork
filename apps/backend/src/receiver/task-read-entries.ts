import { codecs, defineEntry, defineEntryEndpoint, defineParameter, optional, required } from '@alpacakit/channels';
import { bindHttpEntry } from '@alpacakit/channels/http';
import { z } from 'zod';
import { taskChecklistTimelineInput, taskIdSchema, taskRunStatsInput, taskTurnsInput, turnKeySchema } from '@alpacawork/contract';
import { taskViewInput } from '@alpacawork/contract/inputs';
import { PROBLEM_CODE, Problem, parseInput } from '@alpacawork/core';
import { readControlDatabase, withReadSession } from '@alpacawork/db';
import type { ChangeSeq } from '@alpacawork/db';
import { historyPassMarks } from '../automations/pass-marks.js';
import { requireRoot, SCREEN, withAct, type Context as TaskContext } from '../entries.js';
import { jsonHeaders } from './request-scope.js';
import type { TaskFileListing } from './workspace-file-thread.js';
import { hasPublishedTaskRecords } from './projection-owner.js';
import type { PublishedFrame } from './projection-contract.js';
import { ProjectedHistory, projectedViewSteps } from './task-reads.js';
import { finishRecordsAsync } from './record-work.js';
import { historyRunStats } from './history-run-stats.js';
import { RunTallyCache } from './history-turn-tallies.js';
import { askText, requestText } from './history-request-words.js';
import { historyWindowInput } from './task-read-inputs.js';
import { checklistView } from '../control/checklist-events.js';
import { checklistTimeline as readChecklistTimeline } from './checklist-timeline.js';
import { atFrozenReadPoint, FrozenRecordsMoved } from './frozen-records.js';

/** The server captures the arrival floor and supplies the published frame after it reaches that floor. */
export type ProjectedReadContext = {
  readFrame?: (floor?: ChangeSeq, retain?: ReadonlySet<string>, after?: object) => PublishedFrame | Promise<PublishedFrame>;
  readTaskFiles?: (task: string) => Promise<{ frame: PublishedFrame; listing: TaskFileListing }>;
};
type Context = TaskContext & ProjectedReadContext;
export async function requireReadFrame(context: ProjectedReadContext, floor?: ChangeSeq, retain?: ReadonlySet<string>, after?: object): Promise<PublishedFrame> {
  if (!context.readFrame) throw new Problem(PROBLEM_CODE.unavailable, 'Projection is not running', undefined,
    { reason: { kind: 'index_not_running' } });
  return context.readFrame(floor, retain, after);
}
/** A Task read: the published frame, then its answer in one read session, so its body reads share one connection. */
export async function answerOnFrame<T>(context: ProjectedReadContext, answer: (frame: PublishedFrame) => T | Promise<T>): Promise<T> {
  try {
    return await atFrozenReadPoint(async (after, retain) => {
      const frame = await requireReadFrame(context, undefined, retain, after);
      return withReadSession(() => answer(frame));
    });
  } catch (cause) {
    if (!(cause instanceof FrozenRecordsMoved)) throw cause;
    throw new Problem(PROBLEM_CODE.unavailable, 'Task records are being published', undefined, { reason: { kind: 'task_records_publishing' }, cause });
  }
}
export const historyReads = new ProjectedHistory();

export const query = <Name extends string>(name: Name, description: string) => defineParameter({
  name, description, requirement: required(), codec: codecs.string(),
});

export function requireListedTask(frame: PublishedFrame, id: string): void {
  const { records } = frame;
  const task = records.summary(id);
  if (!task) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', { task: id }, { reason: { kind: 'task_does_not_exist' } });
  const available = hasPublishedTaskRecords(frame, id);
  let projectId: string | undefined;
  try { projectId = records.projectOf(id); }
  catch (error) { if (available || error instanceof FrozenRecordsMoved) throw error; }
  const shelf = projectId && records.shelf().of(projectId);
  if (shelf && !shelf.listed) throw new Problem(PROBLEM_CODE.notFound, 'Task belongs to an archived project',
    { task: { id, title: task.title, kind: task.kind, lifecycle: task.lifecycle, projectId }, shelf },
    { reason: { kind: 'task_archived' } });
  if (!available)
    throw new Problem(PROBLEM_CODE.unavailable, 'Task records are temporarily unavailable', { task: id },
      { reason: { kind: 'task_publication_unavailable' } });
}

const viewEntry = defineEntry({ name: 'view', parameters: [
  defineParameter({ name: 'task', description: 'Task ID', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'address', description: 'Task path or ID', requirement: optional(), codec: codecs.string() }),
], project: ({ values }) => values });

export const view = withAct(defineEntryEndpoint(viewEntry, {
  handler: (input: ReturnType<typeof viewEntry.project>, context: Context) => {
    const values = parseInput(taskViewInput, input);
    const address = 'address' in values ? values.address : values.task;
    return answerOnFrame(context, frame => {
      const id = address.slice(address.lastIndexOf('/') + 1), task = frame.records.summary(id);
      if (!task || address !== id && address !== task.path)
        throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', { task: address }, { reason: { kind: 'task_does_not_exist' } });
      requireListedTask(frame, id);
      return finishRecordsAsync(projectedViewSteps(frame, id));
    });
  },
  channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);

const filesEntry = defineEntry({ name: 'files', parameters: [query('task', 'Task ID')], project: ({ values }) => values });
export const files = withAct(defineEntryEndpoint(filesEntry, {
  handler: async (input: ReturnType<typeof filesEntry.project>, context: Context) => {
    const task = parseInput(z.object({ task: taskIdSchema }).strict(), input).task;
    if (!context.readTaskFiles) throw new Problem(PROBLEM_CODE.unavailable, 'Task file reads are not running', undefined,
      { reason: { kind: 'task_files_unreadable' } });
    const { frame, listing } = await context.readTaskFiles(task);
    requireListedTask(frame, task);
    const prefix = new TextEncoder().encode(`{"generation":${JSON.stringify(frame.generation)},"sourcePv":${frame.pv},"files":`);
    const suffix = new Uint8Array([0x7d]); // Closing brace of the response object.
    // The file worker transfers ownership of these bytes. Write them without making another copy.
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(prefix);
        controller.enqueue(listing.json);
        controller.enqueue(suffix);
        controller.close();
      },
    });
    return new Response(body, { headers: { ...jsonHeaders,
      'Content-Length': String(prefix.byteLength + listing.json.byteLength + suffix.byteLength),
    } });
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);

const historyEntry = defineEntry({ name: 'history', parameters: [query('task', 'Task ID'), query('mode', 'History window: latest, since, protect or older'),
  defineParameter({ name: 'at', description: 'Inclusive upper cursor for the window', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'before', description: 'Older than this cursor', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'since', description: 'Refresh from this oldest held key', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'keep', description: 'Keep at most this many newest events', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'protect', description: 'Preserve this key through the upper edge', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'limit', description: 'Older events, at most 80', requirement: optional(), codec: codecs.string() })],
  project: ({ values }) => values });

export const history = withAct(defineEntryEndpoint(historyEntry, {
  handler: (input: ReturnType<typeof historyEntry.project>, context: Context) => {
    const values = parseInput(historyWindowInput, input);
    return answerOnFrame(context, async frame => {
      requireListedTask(frame, values.task);
      const window = await historyReads.readAsync(frame, values.task, values.window);
      // Read with the records they are said under, so that a screen changes once.
      const passes = readControlDatabase(requireRoot(context), db => historyPassMarks(db, values.task, window.events));
      return passes.length ? { ...window, passes } : window;
    });
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);

const tallies = new Map<string, RunTallyCache>();
export function tallyCache(context: Context, generation: string) {
  const root = requireRoot(context), key = JSON.stringify([root, generation]);
  let cache = tallies.get(key);
  if (!cache) {
    cache = new RunTallyCache(root);
    tallies.set(key, cache);
    if (tallies.size > 4) tallies.delete(tallies.keys().next().value!);
  }
  return cache;
}

const turnsEntry = defineEntry({ name: 'turns', parameters: [
  query('task', 'Task ID'), query('turns', 'History turn keys'),
  defineParameter({ name: 'job', description: 'Read one request in full, using a single turn', requirement: optional(), codec: codecs.string() }),
], project: ({ values }) => values });
const historyJob = z.string().min(1).max(512);
const turnIndexEntry = defineEntry({ name: 'turn-index', parameters: [query('task', 'Task ID'),
  defineParameter({ name: 'before', description: 'Turns before this number', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'include', description: 'Ensure the page reaches this History turn key', requirement: optional(), codec: codecs.string() }),
], project: ({ values }) => values });
const turnIndexInput = z.strictObject({
  task: taskIdSchema,
  before: z.coerce.number().int().positive().optional(),
  include: turnKeySchema.optional(),
});
export const turnIndex = withAct(defineEntryEndpoint(turnIndexEntry, {
  handler: (input: ReturnType<typeof turnIndexEntry.project>, context: Context) => {
    const { task, before, include } = parseInput(turnIndexInput, input);
    return answerOnFrame(context, frame => {
      requireListedTask(frame, task);
      return historyReads.turnIndex(frame, task, before, include);
    });
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);
export const turns = withAct(defineEntryEndpoint(turnsEntry, {
  handler: async (input: ReturnType<typeof turnsEntry.project>, context: Context) => {
    const { job: requested, ...selection } = input;
    const { task, turns: keys } = parseInput(taskTurnsInput, selection);
    return answerOnFrame(context, async frame => {
      requireListedTask(frame, task);
      if (requested === undefined) return historyReads.work(frame, task, keys, tallyCache(context, frame.generation));
      if (keys.length !== 1) throw new Problem(PROBLEM_CODE.invalidInput, 'Select one History turn to read a request', undefined,
        { reason: { kind: 'request_parameters_invalid' } });
      const job = parseInput(historyJob, requested), turn = keys[0]!;
      const index = await historyReads.turnRecords(frame, task), work = index.jobOfRequest.get(job);
      const instruction = work?.requests.find(request => request.id === job);
      if (work?.turn === turn && instruction) return requestText(instruction.author.kind, frame.records.requestBodies([job]).get(job)!);
      const ask = index.turns.get(turn)?.boundary.asks.find(event => event.id === job);
      if (ask) return askText(ask);
      throw new Problem(PROBLEM_CODE.notFound, 'Job has no request on this turn', undefined,
        { reason: { kind: 'request_does_not_exist' } });
    });
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);

const checklistParts = new Set(['runs', 'checklist', 'checklistVerdictVersions', 'checklistStarts'] as const);
const checklistEntry = defineEntry({ name: 'checklist', parameters: [query('task', 'Task ID')], project: ({ values }) => values });
export const checklist = withAct(defineEntryEndpoint(checklistEntry, {
  handler: async (input: ReturnType<typeof checklistEntry.project>, context: Context) => {
    const task = parseInput(z.object({ task: taskIdSchema }).strict(), input).task;
    return answerOnFrame(context, async frame => {
      requireListedTask(frame, task);
      const bundle = frame.records.recordParts(task, checklistParts);
      return checklistView(bundle?.checklist ?? [], bundle?.runs ?? [], bundle?.checklistStarts, bundle?.checklistVerdictVersions);
    });
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);

const checklistTimelineEntry = defineEntry({
  name: 'timeline',
  parameters: [query('task', 'Task ID'), query('item', 'Checklist item ID')],
  project: ({ values }) => values,
});
export const checklistTimeline = withAct(defineEntryEndpoint(checklistTimelineEntry, {
  handler: async (input: ReturnType<typeof checklistTimelineEntry.project>, context: Context) => {
    const { task, item } = parseInput(taskChecklistTimelineInput, input);
    return answerOnFrame(context, async frame => {
      requireListedTask(frame, task);
      return readChecklistTimeline(frame, task, item, requireRoot(context), historyReads);
    });
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);

const runStatsEntry = defineEntry({ name: 'run-stats', parameters: [query('task', 'Task ID'), query('scope', 'Self or subtree')],
  project: ({ values }) => values });
export const runStats = withAct(defineEntryEndpoint(runStatsEntry, {
  handler: async (input: ReturnType<typeof runStatsEntry.project>, context: Context) => {
    const values = parseInput(taskRunStatsInput, input);
    return answerOnFrame(context, async frame => {
      requireListedTask(frame, values.task);
      return historyRunStats(frame.records, values.task, values.scope, tallyCache(context, frame.generation));
    });
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);
