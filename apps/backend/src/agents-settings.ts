/** config.yaml is input; each run keeps its own immutable launch snapshot. */
import { randomUUID } from 'node:crypto';
import { parseConfig, requireConfigBytes } from './config.js';
import { z } from 'zod';
import { Problem, PROBLEM_CODE, ExecutableUnavailable, redactSecrets, faultReason, platform } from '@alpacawork/core';
import { CONFIG_FILE } from '@alpacawork/raw';
import type { AgentLaunch } from '@alpacawork/contract/agent-launch';
import type { RunRecord } from '@alpacawork/contract/run';
import { checkAgentsConfigText } from '@alpacawork/contract/config-yaml';
import { attachmentBytes, DEFAULT_LIMITS, limitsShape,
  compileAgentSetting, prepareAgentLaunch, prepareCoordinatorLaunch,
  selectionOffer, settingAdapter, modelListFor, SelectionRequired, InvalidAgentSelection, AgentUnavailable, ConversationAdapterMismatch,
  type AgentModelLists, type AgentSetting, type ResolvedAgentSetting, type Selection, type LaunchAdmission } from '@alpacawork/contract';
import { AGENT_ADAPTERS, builtinAdapterIdSchema } from '@alpacawork/contract/agent-adapters';
import { stringify } from 'yaml';
import { commandPrefix, launchCommand } from './agents/availability.js';
import type { DetectedSetupAgent } from './installation/setup-ai.js';
import { modelListSnapshot, modelListsForAgents } from './agents/model-lists.js';
import { FileWriter } from './raw/storage.js';

export const AGENTS_TEMPLATE = stringify({ agents: { claude: {}, codex: {} } });

/**
 * Creation only: lists the adapters whose sign-in was confirmed, all enabled. Any other is left out rather than written
 * disabled, so the setup screen switches it from its own later check (on once signed in) instead of a stale `false`.
 */
export function initialAgentsTemplate(detected: readonly DetectedSetupAgent[]): string {
  return stringify({ agents: Object.fromEntries(detected.filter(agent => agent.status === 'ready').map(agent => [agent.id, {}])) });
}

const settingsSchema = z.object({
  limits: z.object(Object.fromEntries(Object.entries(limitsShape).map(([key, rule]) =>
    [key, rule.default(DEFAULT_LIMITS[key as keyof typeof DEFAULT_LIMITS])])) as
    { [K in keyof typeof limitsShape]: z.ZodDefault<z.ZodNumber> }).strict().prefault({}),
}).strict();
export type AgentsSettings = z.infer<typeof settingsSchema> & {
  agents: Record<string, ResolvedAgentSetting>;
  modelLists?: AgentModelLists;
};
export function compileProfile(config: AgentsSettings, key: string) {
  const setting = config.agents[key];
  const adapter = setting && settingAdapter(key, setting);
  return compileAgentSetting(key, setting, adapter ? modelListFor(config.modelLists ?? {}, key, adapter) : undefined);
}
export function agentProfile(config: AgentsSettings, key: string) {
  return { key, offer: selectionOffer(compileProfile(config, key)) };
}
export type AgentsSettingsResult = { ok: true; config: AgentsSettings } | { ok: false; error: Problem };

function invalid(error: unknown): Problem {
  const issues = error instanceof Problem ? error.issues : undefined;
  return new Problem(PROBLEM_CODE.invalidSettings,
    `Invalid ${CONFIG_FILE}: ${error instanceof Error ? error.message : String(error)}`, undefined,
    { cause: error, reason: faultReason(error), ...(issues ? { issues } : {}) });
}
export function parseAgentsSettings(text: string): AgentsSettings {
  try {
    const { values } = parseConfig(text);
    const checked = checkAgentsConfigText(text, platform.paths.isAbsolute);
    const agents = checked.agents;
    if (agents === null) {
      // Command issues also go to the screen's field: its form binds `agents.<name>.command` to that card's control.
      const commandIssues = checked.issues.filter(issue => issue.path.startsWith('agents.') && issue.path.endsWith('.command'))
        .map(issue => ({ path: issue.path, code: issue.kind, message: redactSecrets(issue.message),
          ...(issue.line === null ? {} : { params: { line: issue.line } }) }));
      throw new Problem(PROBLEM_CODE.invalidSettings, checked.issues.map(issue =>
        `${issue.line === null ? '?' : issue.line}: ${issue.path}: ${issue.message}`).join('; '), undefined,
        { issues: commandIssues, reason: { kind: 'config_invalid', path: CONFIG_FILE, issues: checked.issues.map(issue => ({
          code: issue.kind, path: issue.path, line: issue.line ?? undefined, diagnostic: redactSecrets(issue.message) })) } });
    }
    return { ...settingsSchema.parse({ limits: values.limits }), agents };
  } catch (error) { throw invalid(error); }
}
/**
 * The last text parsed and its settings. Serve reads config.yaml for each project's tree, each routing and each settle;
 * the file is small to read, while parsing and checking it costs more than the rest of a quiet project's read.
 */
let lastParsed: { root: string; text: string; lists: AgentModelLists; config: AgentsSettings } | undefined;
export function readAgentsSettings(root: string): AgentsSettingsResult {
  let writer: FileWriter | undefined;
  try {
    writer = new FileWriter(root);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(requireConfigBytes(writer));
    const lists = modelListSnapshot(root);
    if (lastParsed?.root !== root || lastParsed.text !== text || lastParsed.lists !== lists) {
      const config = lastParsed?.text === text ? lastParsed.config : parseAgentsSettings(text);
      lastParsed = { root, text, lists, config: { ...config, modelLists: modelListsForAgents(root, config.agents) } };
    }
    return { ok: true, config: lastParsed.config };
  } catch (error) {
    return { ok: false, error: error instanceof Problem && error.code === PROBLEM_CODE.invalidSettings ? error : invalid(error) };
  } finally { writer?.close(); }
}
/** limits.attachment_mib in bytes; a missing or broken config.yaml keeps the default, as every other limit does. */
export const attachmentLimitOf = (settings: AgentsSettingsResult) => attachmentBytes(settings.ok ? settings.config.limits : DEFAULT_LIMITS);
export const attachmentLimit = (root: string) => attachmentLimitOf(readAgentsSettings(root));
/** The refusal names the limit a person can change in settings. */
export const fileTooLarge = (limit: number) => new Problem(PROBLEM_CODE.tooLarge, `File exceeds ${limit / 1024 / 1024} MiB`, undefined,
  { reason: { kind: 'file_exceeds_mib', limit: String(limit / 1024 / 1024) } });
/** Session assignment is an adapter capability, independent of edited argv. */
export const assignedSession = (launch: AgentLaunch, provider: string): RunRecord['session'] =>
  AGENT_ADAPTERS[builtinAdapterIdSchema.parse(launch.adapter)].system.start.includes('session') ? { provider, id: randomUUID() } : null;

/** All admission failures are translated once to the existing business refusal envelope. */
function admission<T>(run: () => T): T {
  try { return run(); } catch (error) {
    if (error instanceof SelectionRequired)
      throw new Problem(PROBLEM_CODE.invalidInput, error.message, undefined, { reason: { kind: 'selection_required', problems: error.problems } });
    if (error instanceof InvalidAgentSelection)
      throw new Problem(PROBLEM_CODE.invalidInput, error.message, undefined, { reason: { kind: 'invalid_selection', name: error.key,
        value: typeof error.value === 'string' ? error.value : null } });
    if (error instanceof AgentUnavailable)
      throw new Problem(PROBLEM_CODE.invalidInput, error.message, undefined, { reason: { kind: 'agent_unavailable' } });
    if (error instanceof ConversationAdapterMismatch)
      throw new Problem(PROBLEM_CODE.invalidInput, error.message, undefined, { reason: { kind: 'new_conversation_required', previous: error.previous, current: error.current } });
    throw error;
  }
}
/** Share lookup and the tagged admission; coordinator restart facts stay in its own preparation. */
type PreviousLaunch = Pick<RunRecord['launch'], 'adapter' | 'values'> & { selectionBase?: Selection; applied?: Selection };
function snapshotAdmission(config: AgentsSettings, agentName: string, mode: 'start' | 'resume', path: string,
  selected: Selection, previous?: PreviousLaunch | { values: Selection }) {
  const setting = Object.hasOwn(config.agents, agentName) ? config.agents[agentName] : undefined;
  if (!setting) return { ok: false as const, code: 'not_found' as const };
  let input: LaunchAdmission;
  if (mode === 'resume') {
    if (!previous || !('adapter' in previous)) return { ok: false as const, code: 'not_resumable' as const };
    input = { mode, path, explicit: selected, previous: { adapter: previous.adapter, values: previous.values, applied: previous.applied },
      ...(previous.selectionBase === undefined ? {} : { initial: previous.selectionBase }) };
  } else input = { mode, path, explicit: selected, ...(previous ? { initial: previous.values } : {}) };
  return { ok: true as const, compiled: compileProfile(config, agentName), input };
}
export function launchSnapshot(config: AgentsSettings, agentName: string, mode: 'start' | 'resume', path: string,
  selected: Selection = {}, previous?: PreviousLaunch | { values: Selection }) {
  const prepared = snapshotAdmission(config, agentName, mode, path, selected, previous);
  if (prepared.ok === false) return prepared;
  const result = admission(() => prepareAgentLaunch(prepared.compiled, prepared.input));
  // The task's Run owns executable availability and can hand off before transferring the request.
  const unavailable = bindCommand(result.launch, prepared.compiled.setting);
  if (unavailable) result.launch.unavailableCommand = { path: unavailable.path, detail: unavailable.detail };
  return { ok: true as const, launch: result.launch };
}
/** An automatic launch may start fresh when the resume command cannot carry the planned choices. */
export function launchIfResumable<T>(prepare: () => T): T | undefined {
  try { return prepare(); }
  catch (error) {
    if (!(error instanceof Problem) || error.reason?.kind !== 'selection_required' ||
        !error.reason.problems.every(problem => problem.recovery === 'new_conversation')) throw error;
  }
}
/** Resolve the coordinator's invocation and the choices its command applies. */
export function coordinatorLaunchSnapshot(config: AgentsSettings, agentName: string, mode: 'start' | 'resume', path: string,
  selected: Selection = {}, previous?: Pick<RunRecord['launch'], 'adapter' | 'values'>) {
  const prepared = snapshotAdmission(config, agentName, mode, path, selected, previous);
  if (prepared.ok === false) return prepared;
  const result = admission(() => prepareCoordinatorLaunch(prepared.compiled, prepared.input));
  const unavailable = bindCommand(result.launch, prepared.compiled.setting);
  if (unavailable) throw new Problem(PROBLEM_CODE.invalidInput, unavailable.message, undefined,
    { reason: { kind: 'agent_command_unavailable', path: unavailable.path, detail: unavailable.detail } });
  return { ok: true as const, ...result };
}

/** Pin a usable command when known. Keep a configured path even when unavailable so it cannot fall through to PATH. */
function bindCommand(launch: RunRecord['launch'], setting: AgentSetting): ExecutableUnavailable | undefined {
  const adapter = builtinAdapterIdSchema.parse(launch.adapter);
  let command: string | undefined, unavailable: ExecutableUnavailable | undefined;
  try { command = launchCommand(adapter, setting, launch.path); }
  catch (error) {
    if (!(error instanceof ExecutableUnavailable)) throw error;
    unavailable = error;
    command = setting.command;
  }
  const prefix = commandPrefix(adapter, command);
  launch.argv = [...prefix, ...launch.argv.slice(AGENT_ADAPTERS[adapter].prefix.length)];
  return unavailable;
}

/** Placement selects a profile; executable resolution belongs to Run admission. */
export function validateAgentSelection(config: AgentsSettings, key: string, selected: Selection) {
  return admission(() => {
    const compiled = compileProfile(config, key);
    prepareAgentLaunch(compiled, { mode: 'start', path: platform.commands.path(process.env) || platform.commands.defaultPath(), explicit: selected });
    return compiled.adapter;
  });
}
