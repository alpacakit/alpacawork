import { deliverableCommands } from '../deliverable-entries.js';
import { mcpCommandHelp, mcpSkill } from './mcp-help.js';
import { codecs, defineEntry, defineEntryEndpoint, defineEntryNode, defineEntryTree, defineParameter, optional, required, } from '@alpacakit/channels';
import { bindHttpEntry } from '@alpacakit/channels/http';
import { bindCliOptions } from '@alpacawork/cli-kit';
import { commandTree, type Command, type CommandInput } from '@alpacawork/contract/commands';
import { desktopPushTokenSchema, hostEpisodeInput, jsonInput } from '@alpacawork/contract';
import { DEFAULT_SERVER_PORT } from '@alpacawork/contract/default-server';
import { PUBLIC_HOST_PATTERN, agentLimitsReadInput, emptyInput, personNoticesSaveInput, personSettingsSetInput, presencePauseInput, presenceReportInput, pushSubscribeInput, pushUnsubscribeInput, serveInput, taskFinishedInput, taskSearchInput, taskShelvedInput } from '@alpacawork/contract/inputs';
import { PROBLEM_CODE, Problem, parseInput } from '@alpacawork/core';
import { z } from 'zod';
import { noticeReadSchema, snippetMarkInput } from '@alpacawork/contract';
import { readProjectShelf } from '../control/project-shelf.js';
import { readScopedSettings, scopedSettingsWriteAction, writeScopedSettings } from '../control/scoped-settings.js';
import { validateChangeReason } from '../control/change-history-record.js';
import { withControlWrite } from '../control/task-transition.js';
import type { Action } from '../control/authorize.js';
import { isScopedSettingKey, personalSettings, SCOPED_PUSH_KEYS, scopedSettings, type ScopedSettingChanges, type SnippetsResponse } from '@alpacawork/contract';
import { addedByAi } from '../control/added-by-ai.js';
import { SCREEN, authorizeRead, foldersNode, initNode, readControl, requireActor, requireAdmin, requireCaller, requireRoot, taskCommands, checklistCommands, withAct, withRequestLimit,
  type JsonCommandName, type ServerCommand, type Context as TaskContext } from '../entries.js';
import { type HostMonitor } from '../host/monitor.js';
import { readScreenSamples } from '../host/screen-samples.js';
import type { AgentLimitsMonitor } from '../agents/limits.js';
import { maintenance } from '../maintenance.js';
import { ProjectedPages } from './index-pages.js';
const pageReads = new ProjectedPages();

/** Whether the caller may read what an action guards, where a refusal only leaves that part out of the answer. */
function mayRead(root: string, context: TaskContext, action: Action): boolean {
  try { authorizeRead(root, context, action, null); return true; }
  catch (error) { if (error instanceof Problem && error.code === PROBLEM_CODE.forbidden) return false; throw error; }
}

/** One save of a scope's settings and the scope as the caller reads it afterwards, in one write. */
function saveScopedSettings(root: string, context: TaskContext,
  input: { project?: string; expectedRevision: number; values: ScopedSettingChanges; reason?: unknown }) {
  const caller = requireCaller(context), actor = requireActor(context);
  return withControlWrite(root, (_tx, db) => {
    const recorded = scopedSettings.some(definition => definition.history && input.values[definition.key] !== undefined);
    if (!recorded && input.reason !== undefined)
      throw new Problem(PROBLEM_CODE.invalidInput, 'No reason is kept for these settings. Leave the reason out.',
        { reasonKeptFor: scopedSettings.filter(definition => definition.history).map(definition => definition.key) });
    const changed = writeScopedSettings(db, { project: input.project ?? null, expectedRevision: input.expectedRevision, changes: input.values,
      reason: recorded ? validateChangeReason(caller, input.reason) : null, actor, at: new Date().toISOString() });
    if (context.recordSetting) {
      const areas = new Set(changed.map(key => SCOPED_PUSH_KEYS.some(push => push === key)
        ? 'notifications' : input.project ? 'behavior' : 'general'));
      for (const area of areas) context.recordSetting({ area, project: input.project ?? null });
    }
    return readScopedSettings(db, caller, input.project);
  });
}
import { createFirstRunState, createNoticeState, createPersonSettings, createSnippets } from './person-state.js';
import { firstRunNodes } from './first-run-entries.js';
import type { FirstRunSkills } from '../installation/first-run-skills.js';
import { type Presence } from './presence.js';
import { type PushStore } from './push.js';
import { answerOnFrame, checklist, checklistTimeline, files, history, historyReads, query, requireReadFrame, runStats, turnIndex, turns, view, type ProjectedReadContext } from './task-read-entries.js';
import { updateNode } from './update-entries.js';
import { workspaceUrl } from './workspace-url.js';

import type { AnalysisReader } from '../analysis/reads.js';
import { activeAnalysisWork } from '../analysis/active-work.js';
import { readAt, readFindings, readTrace } from '../analysis/timeline-reads.js';

export interface Context extends TaskContext, ProjectedReadContext {
  analysis?: AnalysisReader;
  push?: PushStore;
  desktopPushToken?: string;
  presence?: Presence;
  host?: HostMonitor;
  /** This release records the performance of its screens. */
  screenSampling?: boolean;
  limits?: AgentLimitsMonitor;
  presenceChanged?: () => void;
  presenceSettings?: () => ReturnType<ReturnType<typeof createPersonSettings>['values']>;
  personSettings?: ReturnType<typeof createPersonSettings>;
  noticeState?: ReturnType<typeof createNoticeState>;
  snippets?: ReturnType<typeof createSnippets>;
  firstRun?: ReturnType<typeof createFirstRunState>;
  skills?: FirstRunSkills;
  /** The index Owner already serialized this representation; the HTTP adapter sends its bytes directly. */
  readLive?: () => Promise<Response>;
  personChanged?: (kind: 'settings' | 'notices' | 'snippets' | 'practice', revision: string | null) => void;
}
/** `host[:port]` as browsers send it: lower-case, no scheme, no path. */
export { PUBLIC_HOST_PATTERN };


const serveEntry = defineEntry({
  name: 'serve',
  parameters: [
    defineParameter({
      name: 'port',
      description: `Loopback port (default ${DEFAULT_SERVER_PORT}); 0 selects an available port`,
      // channels' numeric shape only supports positive integers; the input schema
      // accepts zero and checks the port after the CLI has read its text.
      codec: codecs.string(),
      requirement: optional({ default: String(DEFAULT_SERVER_PORT) }),
    }),
    defineParameter({
      name: 'public-host',
      description: 'Host[:port] the tailnet reaches this service by (behind tailscale serve), for example host.example:8443',
      codec: codecs.string(),
      requirement: optional(),
    }),
    defineParameter({ name: 'mcp', description: 'Enable the MCP endpoint', codec: codecs.boolean(), requirement: optional() }),
    defineParameter({ name: 'timing', description: 'Log the duration of each reconciliation step to stderr as JSON lines',
      codec: codecs.boolean(), requirement: optional() }),
  ],
  project: ({ values }) => values,
});
export type ServeOptions = { publicHost?: string; timing?: boolean; mcp?: boolean };
export const serve = defineEntryEndpoint(serveEntry, {
  handler: (input: ReturnType<typeof serveEntry.project>, context: Context) => {
    const values = parseInput(serveInput, input);
    if (!context.serve) throw new Problem(PROBLEM_CODE.forbidden, 'serve is only available from the local CLI', undefined, { reason: { kind: 'serve_only_available_from_local_cli' } });
    const root = requireRoot(context, 'existing');
    requireAdmin(context, () => root);
    return context.serve(root, values.port, { publicHost: values['public-host'], timing: values.timing === true, mcp: values.mcp === true });
  },
  channels: [bindCliOptions(serveEntry.parameters)],
});

function requirePush(context: Context): PushStore {
  if (!context.push) throw new Problem(PROBLEM_CODE.unavailable, 'Push notifications are not running', undefined, { reason: { kind: 'push_notifications_not_running' } });
  return context.push;
}
const pushKey = withAct(defineEntryEndpoint(defineEntry({ name: 'key', parameters: [], project: () => ({}) }), {
  handler: (input: unknown, context: Context) => {
    parseInput(emptyInput, input);
    return { key: requirePush(context).publicKey };
  },
  channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);
const pushDevices = withAct(defineEntryEndpoint(defineEntry({ name: 'devices', parameters: [], project: () => ({}) }), {
  handler: (input: unknown, context: Context) => {
    parseInput(emptyInput, input);
    const push = requirePush(context);
    const token = desktopPushTokenSchema.safeParse(context.desktopPushToken).data;
    return { devices: push.devices(), desktopDeviceId: push.registeredDesktopDeviceId(token) };
  },
  channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);
const subscribeEntry = defineEntry({
  name: 'subscribe',
  parameters: [
    defineParameter({
      name: 'subscription', description: 'Browser subscription or desktop notification token', requirement: required(),
      codec: codecs.define({ schema: jsonInput, shape: { kind: 'string' } }),
    }),
    defineParameter({ name: 'label', description: 'Device name shown in the list', requirement: required(), codec: codecs.string() }),
  ],
  project: ({ values }) => values,
});
const pushSubscribe = withAct(defineEntryEndpoint(subscribeEntry, {
  handler: (input: ReturnType<typeof subscribeEntry.project>, context: Context) => {
    const values = parseInput(pushSubscribeInput, input);
    return requirePush(context).subscribe(values.subscription, values.label);
  },
  channels: [bindHttpEntry({ method: 'POST' })],
}), SCREEN);
const unsubscribeEntry = defineEntry({
  name: 'unsubscribe',
  parameters: [defineParameter({ name: 'id', description: 'Device ID from the list', requirement: required(), codec: codecs.string() })],
  project: ({ values }) => values,
});
const pushUnsubscribe = withAct(defineEntryEndpoint(unsubscribeEntry, {
  handler: (input: ReturnType<typeof unsubscribeEntry.project>, context: Context) => {
    const values = parseInput(pushUnsubscribeInput, input);
    return requirePush(context).unsubscribe(values.id);
  },
  channels: [bindHttpEntry({ method: 'POST' })],
}), SCREEN);
// A page or a search names a project Task as its `scope` to read that project's subtree, nested projects included;
// naming none, it reads every project.
const searchEntry = defineEntry({ name: 'search', parameters: [query('text', 'Search text'),
  defineParameter({ name: 'scope', description: 'Project Task whose subtree to search', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'after', description: 'Continue after this Task', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'limit', description: 'Page size', requirement: optional(), codec: codecs.string() })], project: ({ values }) => values });
const search = withAct(defineEntryEndpoint(searchEntry, {
  handler: (input: ReturnType<typeof searchEntry.project>, context: Context) => {
    const values = parseInput(taskSearchInput, input);
    return requireReadFrame(context).then(frame => pageReads.search(frame, values.text, values.scope ?? null, values.after, values.limit));
  },
  channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);
const finishedEntry = defineEntry({ name: 'finished', parameters: [query('parent', 'Parent Task or root'),
  defineParameter({ name: 'scope', description: 'Project Task whose top level to read', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'after', description: 'Page cursor', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'limit', description: 'Page size up to 20', requirement: optional(), codec: codecs.string() })],
  project: ({ values }) => values });
const finished = withAct(defineEntryEndpoint(finishedEntry, {
  handler: (input: ReturnType<typeof finishedEntry.project>, context: Context) => {
    const values = parseInput(taskFinishedInput, input);
    return requireReadFrame(context).then(frame => pageReads.finished(frame, values.parent === 'root' ? null : values.parent, values.scope ?? null,
      values.after, values.limit));
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);
const shelvedEntry = defineEntry({ name: 'shelved', parameters: [
  defineParameter({ name: 'scope', description: 'Project Task whose subtree to read', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'after', description: 'Page cursor', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'limit', description: 'Page size up to 20', requirement: optional(), codec: codecs.string() })],
  project: ({ values }) => values });
const shelved = withAct(defineEntryEndpoint(shelvedEntry, {
  handler: (input: ReturnType<typeof shelvedEntry.project>, context: Context) => {
    const values = parseInput(taskShelvedInput, input);
    return requireReadFrame(context).then(frame => pageReads.shelved(frame, values.scope ?? null, values.after, values.limit));
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);
const empty = (name: string) => defineEntry({ name, parameters: [], project: () => ({}) });
const live = withAct(defineEntryEndpoint(empty('live'), {
  handler: async (input: unknown, context: Context) => {
    parseInput(emptyInput, input);
    if (!context.readLive) throw new Problem(PROBLEM_CODE.unavailable, 'Index is not running', undefined, { reason: { kind: 'index_not_running' } });
    return context.readLive();
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);
const presenceReportEntry = defineEntry({ name: 'presence', parameters: [
  defineParameter({ name: 'screen', description: 'Page instance ID', requirement: required(), codec: codecs.string() }),
  ...(['seq', 'touchSeq', 'touchedAgo', 'hiddenAgo'] as const).map(name => defineParameter({ name,
    description: name === 'seq' || name === 'touchSeq' ? 'Page-local sequence' : 'Event age in milliseconds, or null',
    requirement: required(), codec: codecs.define({ schema: presenceReportInput.shape[name], shape: { kind: 'string' } }) })),
], project: ({ values }) => values });
const activePresence = withAct(defineEntryEndpoint(presenceReportEntry, {
  handler: (input: unknown, context: Context) => {
    context.presence!.report(parseInput(presenceReportInput, input));
    context.presenceChanged?.();
    return context.presence!.status(context.presenceSettings!());
  }, channels: [bindHttpEntry({ method: 'POST' })],
}), SCREEN);
const awayPresence = withAct(defineEntryEndpoint(empty('away'), {
  handler: (input: unknown, context: Context) => {
    parseInput(emptyInput, input);
    context.presence!.away();
    context.presenceChanged?.();
    return context.presence!.status(context.presenceSettings!());
  }, channels: [bindHttpEntry({ method: 'POST' })],
}), SCREEN);
const pausePresenceEntry = defineEntry({ name: 'pause', parameters: [
  defineParameter({ name: 'duration', description: 'Pause duration', requirement: required(), codec: codecs.string() }),
], project: ({ values }) => values });
const pausePresence = withAct(defineEntryEndpoint(pausePresenceEntry, {
  handler: async (input: ReturnType<typeof pausePresenceEntry.project>, context: Context) => {
    const valid = parseInput(presencePauseInput, input);
    const result = await context.personSettings!.pause(valid.duration);
    context.personChanged?.('settings', result.revision);
    return context.presence!.status(result.values);
  }, channels: [bindHttpEntry({ method: 'POST' })],
}), SCREEN);
const resumePresence = withAct(defineEntryEndpoint(empty('resume'), {
  handler: async (input: unknown, context: Context) => {
    parseInput(emptyInput, input);
    const result = await context.personSettings!.resume();
    context.personChanged?.('settings', result.revision);
    return context.presence!.status(result.values);
  }, channels: [bindHttpEntry({ method: 'POST' })],
}), SCREEN);
/**
 * The person's settings: the one read and the one save the screen and the command line (settings get, settings set)
 * both use. A save from either reaches the screen as a changed revision (personChanged).
 */
const notices = withAct(defineEntryEndpoint(empty('notices'), {
  handler: async (input: unknown, context: Context) => {
    parseInput(emptyInput, input);
    const result = await context.noticeState!.get();
    context.personChanged?.('notices', result.revision);
    if (result.state) return result;
    const frame = await requireReadFrame(context);
    return { ...result, initialBaselines: Object.fromEntries([...frame.records.taskIds()].flatMap(id => {
      const row = frame.projectedSummary(id)?.row;
      return row ? [[id, { log: row.notice.logCount, state: row.state, body: row.notice.bodyHash, turnKey: row.notice.turnKey }]] : [];
    })) };
  },
  channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);
const noticesSaveEntry = defineEntry({ name: 'save', parameters: [
  defineParameter({ name: 'state', description: 'Notice checkpoint or one Task read', requirement: required(), codec: codecs.define({ schema: jsonInput, shape: { kind: 'string' } }) }),
  defineParameter({ name: 'expectedRevision', description: 'Current notice revision', requirement: required(), codec: codecs.define({ schema: jsonInput, shape: { kind: 'string' } }) }),
], project: ({ values }) => values });
const noticeSaveInput = personNoticesSaveInput.extend({
  state: z.union([personNoticesSaveInput.shape.state, noticeReadSchema]),
}).refine(({ state, expectedRevision }) => !('task' in state) || !!expectedRevision, {
  path: ['expectedRevision'], message: 'A Task read requires a saved notice revision',
});
const noticesSave = withAct(withRequestLimit(defineEntryEndpoint(noticesSaveEntry, {
  handler: async (input: ReturnType<typeof noticesSaveEntry.project>, context: Context) => {
    const valid = parseInput(noticeSaveInput, input);
    const result = 'task' in valid.state
      ? await context.noticeState!.markRead(valid.state, valid.expectedRevision!)
      : await context.noticeState!.save(valid.state, valid.expectedRevision);
    context.personChanged?.('notices', result.revision);
    return result;
  }, channels: [bindHttpEntry({ method: 'POST' })],
}), 1024 * 1024), SCREEN);

const snippetsMarkEntry = defineEntry({ name: 'mark', parameters: [
  defineParameter({ name: 'used', description: 'Snippet put into the input', requirement: optional(), codec: codecs.string() }),
  defineParameter({ name: 'seen', description: 'Snippets a list showed', requirement: optional(), codec: codecs.define({ schema: jsonInput, shape: { kind: 'string' } }) }),
], project: ({ values }) => values });
const snippetsMark = withAct(defineEntryEndpoint(snippetsMarkEntry, {
  handler: async (input: ReturnType<typeof snippetsMarkEntry.project>, context: Context) => {
    const result = await context.snippets!.mark(parseInput(snippetMarkInput, input));
    context.personChanged?.('snippets', result.revision);
    return result;
  }, channels: [bindHttpEntry({ method: 'POST' })],
}), SCREEN);

function requireHost(context: Context): HostMonitor {
  if (!context.host) throw new Problem(PROBLEM_CODE.unavailable, 'Host status is not running', undefined, { reason: { kind: 'host_status_not_running' } });
  return context.host;
}
const hostStatus = withAct(defineEntryEndpoint(empty('status'), {
  handler: (input: unknown, context: Context) => {
    parseInput(emptyInput, input);
    return requireHost(context).status();
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);
/** Each kind of agent's plan limits, in the screen's order. */
const agentLimitsEntry = defineEntry({ name: 'limits', parameters: [
  defineParameter({ name: 'fresh', description: 'Ask every agent again now (no model is called)', codec: codecs.boolean(), requirement: optional() }),
], project: ({ values }) => values });
const agentLimits = withAct(defineEntryEndpoint(agentLimitsEntry, {
  handler: (input: ReturnType<typeof agentLimitsEntry.project>, context: Context) =>
    context.limits!.read({ fresh: parseInput(agentLimitsReadInput, input).fresh === true }),
  channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);
const hostEpisodeEntry = defineEntry({ name: 'episode', parameters: [
  defineParameter({ name: 'id', description: 'Episode ID', requirement: required(), codec: codecs.string() }),
], project: ({ values }) => values });
const hostEpisode = withAct(defineEntryEndpoint(hostEpisodeEntry, {
  handler: (input: ReturnType<typeof hostEpisodeEntry.project>, context: Context) => {
    const { id } = parseInput(hostEpisodeInput, input);
    const minutes = requireHost(context).episodeMinutes(id);
    if (!minutes) throw new Problem(PROBLEM_CODE.notFound, `Host episode ${id} is not recorded`, undefined, { reason: { kind: 'host_episode_not_recorded', id: String(id) } });
    return minutes;
  }, channels: [bindHttpEntry({ method: 'GET' })],
}), SCREEN);

const sharedNodes = [updateNode, ...firstRunNodes,
  defineEntryNode({ name: 'host', description: 'This machine (Resources)', children: [
    defineEntryNode({ name: 'status', description: 'Current values, the last hour and tight episodes', endpoints: [hostStatus] }),
    defineEntryNode({ name: 'episode', description: 'Minute values around one tight episode', endpoints: [hostEpisode] }),
  ] }),
  defineEntryNode({ name: 'limits', description: "Agents' plan usage limits", endpoints: [agentLimits] }),
  defineEntryNode({ name: 'presence', description: 'Current screen activity', endpoints: [activePresence], children: [
    defineEntryNode({ name: 'away', description: 'Set away for at least one minute', endpoints: [awayPresence] }),
    defineEntryNode({ name: 'pause', description: 'Pause notifications', endpoints: [pausePresence] }),
    defineEntryNode({ name: 'resume', description: 'Resume notifications', endpoints: [resumePresence] }),
  ] }),
  defineEntryNode({ name: 'task', description: 'Task records and instructions', children: [
    defineEntryNode({ name: 'view', description: 'Opened Task', endpoints: [view] }),
    defineEntryNode({ name: 'files', description: "Opened Task's folder files", endpoints: [files] }),
    defineEntryNode({ name: 'history', description: 'Task chronology', endpoints: [history] }),
    defineEntryNode({ name: 'turn-index', description: 'List History turns', endpoints: [turnIndex] }),
    defineEntryNode({ name: 'turns', description: 'Work in the selected History turns', endpoints: [turns] }),
    defineEntryNode({ name: 'run-stats', description: 'Task Run statistics', endpoints: [runStats] }),
    defineEntryNode({ name: 'checklist', description: 'Task checklist with every result', endpoints: [checklist], children: [
      defineEntryNode({ name: 'timeline', description: 'Recorded events and skills around one checklist item', endpoints: [checklistTimeline] }),
    ] }),
    defineEntryNode({ name: 'search', description: 'Find Tasks', endpoints: [search] }),
    defineEntryNode({ name: 'finished', description: 'Finished direct children', endpoints: [finished] }),
    defineEntryNode({ name: 'shelved', description: 'Archived Tasks', endpoints: [shelved] }),
  ] }),
  defineEntryNode({ name: 'person', description: 'Personal state', children: [
    defineEntryNode({ name: 'notices', description: 'Read checkpoints', endpoints: [notices], children: [
      defineEntryNode({ name: 'save', description: 'Save read checkpoints', endpoints: [noticesSave] }),
    ] }),
    defineEntryNode({ name: 'snippets', description: 'Snippets', children: [
      defineEntryNode({ name: 'mark', description: 'Count a snippet used and mark snippets seen', endpoints: [snippetsMark] }),
    ] }),
  ] }),
  defineEntryNode({ name: 'workspace', description: 'Workspace operations', children: [
    foldersNode,
    defineEntryNode({ name: 'serve', description: 'Serve the local task UI and API', endpoints: [serve] }),
    defineEntryNode({ name: 'live', description: 'Current live projection', endpoints: [live] }),
  ] }),
  defineEntryNode({ name: 'notify', description: 'Notifications and devices', children: [
    defineEntryNode({ name: 'key', description: 'VAPID key', endpoints: [pushKey] }),
    defineEntryNode({ name: 'devices', description: 'Subscribed devices', endpoints: [pushDevices] }),
    defineEntryNode({ name: 'subscribe', description: 'Register a device', endpoints: [pushSubscribe] }),
    defineEntryNode({ name: 'unsubscribe', description: 'Remove a device', endpoints: [pushUnsubscribe] }),
  ] }),
] as const;

const maintenanceEntry = defineEntry({ name: 'maintenance', parameters: [
  defineParameter({ name: 'mode', description: 'inspect, migrate or compact', codec: codecs.string(), requirement: required() }),
], project: ({ values }) => values });
/** The backend executable is only for local, stopped-server administration. */
export const adminNodes = [defineEntryNode({ name: 'workspace', description: 'Local server administration',
  children: [initNode,
    defineEntryNode({ name: 'serve', description: 'Serve the local task UI and API', endpoints: [serve] }),
    defineEntryNode({ name: 'maintenance', description: 'Inspect, migrate or compact with serve stopped', endpoints: [defineEntryEndpoint(
      maintenanceEntry,
      { handler: (input: { mode?: string }, context: Context) => { const root = requireRoot(context);
        requireAdmin(context, () => root);
        return maintenance(root, z.enum(['inspect','migrate','compact']).parse(input.mode)); },
        channels: [bindCliOptions(maintenanceEntry.parameters)] })] }),
  ] })];

export const screenTree = defineEntryTree(
  defineEntryNode({
    name: 'alpacawork',
    description: 'RAW tasks',
    children: sharedNodes,
  }),
);

function savedSnippets(context: Context, expectedRevision: string, result: SnippetsResponse) {
  if (result.revision !== expectedRevision) context.recordSetting?.({ area: 'snippets', project: null });
  context.personChanged?.('snippets', result.revision);
  return result;
}

const implementations = {
  'help': { run: (_root, input) => mcpCommandHelp(input.commands) },
  'guide': { run: (_root, input) => mcpSkill(input.name) },
  ...taskCommands,
  ...checklistCommands,
  ...deliverableCommands,
  'analysis/rebuild': {
    act: () => ({ action: { name: 'admin' }, task: null }),
    run: (_root, _input, context) => context.analysis!.rebuild(),
  },
  'analysis/tasks': { run: (root, input, context) => {
    const analysis = context.analysis!, caller = requireCaller(context);
    const readWork: Parameters<typeof analysis.tasks>[2] = (allows, slices) =>
      answerOnFrame(context, frame => activeAnalysisWork(frame, allows, slices));
    switch (input.view) {
      case 'breakdown': return analysis.tasksBreakdown(input, caller);
      case 'core': return analysis.tasksCore(input, caller, readWork);
      case 'rework': return analysis.tasksRework(input, caller);
      case 'process': return analysis.tasksProcess(input, caller);
      case 'waiting': return analysis.tasksWaiting(input, caller);
      case 'cost': return analysis.tasksCost(input, caller);
      case 'check': {
        const { readScope } = authorizeRead(root, context, { name: 'task.list' }, null);
        return answerOnFrame(context, frame => analysis.tasksCheck(frame, input, caller, readScope));
      }
      default: return analysis.tasks(input, caller, readWork);
    }
  } },
  'analysis/usage': { run: (_root, input, context) => {
    const analysis = context.analysis!, caller = requireCaller(context);
    switch (input.view) {
      case 'operations': return analysis.usageOperations(input, caller);
      case 'dimensions': return analysis.usageDimensions(input, caller);
      case 'cost': return analysis.usageCost(input, caller);
      case 'choices': return analysis.usageChoices(input, caller);
      case 'breakdown': return analysis.usageBreakdown(input, caller);
      case 'history-breakdown': return analysis.usageHistoryBreakdown(input, caller);
      default: return analysis.usage(input, caller);
    }
  } },
  'analysis/list': { run: (root, input, context) => {
    const analysis = context.analysis!, caller = requireCaller(context);
    if (input.view !== 'drilldown') return analysis.list(input, caller);
    if (input.source === 'turnActivity') {
      const { readScope } = authorizeRead(root, context, { name: 'task.list' }, null);
      return answerOnFrame(context, frame => analysis.drilldownTurns(frame, input, caller, readScope,
        (task, origin, at) => historyReads.historyTurnOf(frame, task, origin, at)));
    }
    return analysis.drilldown(input, caller);
  } },
  'analysis/task': { run: (_root, input, context) => context.analysis!.task(input, requireCaller(context)) },
  'analysis/turns': {
    run: (root, input, context) => {
      const { readScope } = authorizeRead(root, context, { name: 'task.list' }, null);
      return answerOnFrame(context, frame => context.analysis!.turns(frame, input, readScope));
    },
  },
  'analysis/trace': {
    run: async (root, input, context) => {
      authorizeRead(root, context, { name: 'task.read' }, input.task);
      return readTrace(root, input, await context.analysis!.activity(requireCaller(context)));
    },
  },
  'analysis/condition-changes': { run: (_root, input, context) => context.analysis!.conditionChanges(input, requireCaller(context)) },
  'analysis/compare': { run: (_root, input, context) => context.analysis!.compare(input, requireCaller(context)) },
  'analysis/change-results': { run: (_root, input, context) => context.analysis!.changeResults(input, requireCaller(context)) },
  'analysis/findings': { run: (root, input, context) => { authorizeRead(root, context, { name: 'task.read' }, input.task); return readFindings(root, input); } },
  'analysis/at': { run: (root, input, context) => { authorizeRead(root, context, { name: 'task.read' }, input.task); return readAt(root, input); } },
  'project/shelf': {
    run: (root, _input, context) => {
      authorizeRead(root, context, SCREEN, null);
      return readProjectShelf(root).catalog();
    },
  },
  'workspace/url': {
    run: root => workspaceUrl(root),
  },
  // The person's own settings for whoever speaks for the user, and under `scoped` the settings a project can decide.
  'settings/get': {
    run: (root, input, context) => {
      if (input.own) {
        authorizeRead(root, context, { name: 'settings.read' }, null);
        return context.personSettings!.get();
      }
      const scoped = readControl(root, db => readScopedSettings(db, requireCaller(context), input.project));
      return { ...(mayRead(root, context, { name: 'settings.read' }) ? context.personSettings!.get() : {}), scoped };
    },
  },
  'settings/set': {
    act: input => {
      const values = parseInput(personSettingsSetInput, input);
      return isScopedSettingKey(values.key)
        ? { action: scopedSettingsWriteAction({ [values.key]: values.value }), task: values.project ?? null }
        : { action: { name: 'settings.set' }, task: null };
    },
    run: async (root, input, context) => {
      const values = parseInput(personSettingsSetInput, input);
      if (isScopedSettingKey(values.key)) return {
        scoped: saveScopedSettings(root, context, { project: values.project, expectedRevision: Number(values.expectedRevision),
          values: { [values.key]: values.value }, reason: values.reason }),
      };
      const { previous, ...result } = await context.saveSettings!({ [values.key]: values.value }, values.expectedRevision);
      if (previous && context.recordSetting) {
        const { key, group } = personalSettings.find(item => item.key === values.key)!;
        const before = previous[key], after = result.values[key];
        context.recordSetting({ area: group === 'display' ? 'general' : group, project: null,
          summary: (key === 'language' || key === 'timezone' || key === 'theme') &&
            typeof before === 'string' && typeof after === 'string' && before !== after
            ? { kind: 'general', fields: [{ key, before, after }] } : undefined });
      }
      return result;
    },
  },
  'scoped-settings/get': {
    run: (root, input, context) => readControl(root, db => readScopedSettings(db, requireCaller(context), input.project)),
  },
  'scoped-settings/set': {
    act: input => ({ action: scopedSettingsWriteAction(input.values), task: input.project ?? null }),
    run: (root, input, context) => saveScopedSettings(root, context, input),
  },
  'host/measurements': {
    run: async (root, input, context) => {
      authorizeRead(root, context, { name: 'host.measurements' }, null);
      const from = Date.parse(input.from), to = Date.parse(input.to);
      return { from: input.from, to: input.to,
        minutes: requireHost(context).minutesBetween(from, to)?.map(row => ({ ...row, at: new Date(row.at).toISOString() })) ?? null,
        screen: { sampling: context.screenSampling === true, ...await readScreenSamples(root, from, to) } };
    },
  },
  'snippet/list': {
    run: (root, input, context) => {
      authorizeRead(root, context, { name: 'snippet.list' }, null);
      return context.snippets!.list(input.text);
    },
  },
  'snippet/get': {
    run: (root, input, context) => {
      authorizeRead(root, context, { name: 'snippet.read' }, null);
      return context.snippets!.get(input.snippet);
    },
  },
  'snippet/set': {
    act: input => ({ action: { name: input.snippet === undefined ? 'snippet.add' : 'snippet.set' }, task: null }),
    run: async (_root, { expectedRevision, source, ...change }, context) => {
      // What an AI adds is new to the person; what the person adds, on the screen or in a terminal, is not.
      const caller = requireCaller(context);
      const result = await context.snippets!.set(change, expectedRevision, { unseen: caller.kind !== 'human', auto: caller.kind === 'run' || addedByAi(caller, source) });
      return savedSnippets(context, expectedRevision, result);
    },
  },
  'snippet/delete': {
    act: () => ({ action: { name: 'snippet.set' }, task: null }),
    run: async (_root, { snippet, expectedRevision }, context) => {
      const result = await context.snippets!.delete(snippet, expectedRevision);
      return savedSnippets(context, expectedRevision, result);
    },
  },
  'operation/get': {
    run: (_root, input, context) => context.readOperation!(input.opId, requireCaller(context)),
  },
} satisfies { [Name in JsonCommandName]: ServerCommand<CommandInput<Name>, Context> };

// Entry projection validates the input associated with this key before the erased route adapter calls it.
const commands = implementations as unknown as Record<JsonCommandName, ServerCommand<Record<string, unknown>, Context>>;
export const serverCommandTree = commandTree<Context>((command, verify) => {
  if (command.file) return () => { throw new Error('File routes are installed by the byte transport'); };
  const implementation = commands[command.id as JsonCommandName];
  if (command.kind !== 'read' && !implementation.act) throw new Error(`Missing write action for ${command.id}`);
  return async (input, context) => {
    return verify(await implementation.run(requireRoot(context), input, context));
  };
});

export const serverCommands = new Map<string, Command & { implementation: ServerCommand<Record<string, unknown>, Context> }>(serverCommandTree.commands.flatMap(command =>
  command.file ? [] : [[`${command.method} ${command.path}`, {
    ...command, implementation: commands[command.id as JsonCommandName],
  }] as const]));
