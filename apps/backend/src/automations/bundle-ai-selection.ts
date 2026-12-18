/**
 * Single authoritative Owner for automation AI alias resolution, settings-based launch freezing,
 * default/coordinator candidate stack resolution, and preview AI display selection.
 */
import type { DatabaseSync } from 'node:sqlite';
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import type {
  AutomationAi, AutomationConfig, AutomationOperation, SdkTaskDetail,
} from '@alpacawork/contract/automation-program';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { coordinatorLaunchSnapshot, launchSnapshot, readAgentsSettings, type AgentsSettings } from '../agents-settings.js';
import { readControlDatabase } from '@alpacawork/db';
import { ModelRules, selectDefaultModels } from '../control/model-rules.js';
import { aiHolds, rowsToTry } from '../runs/ai-holds.js';
import { AlpacaworkError } from './bundle-ipc.js';
import type { RecordedAiUses } from './bundle-source.js';

export type ResolvedBundleAi = {
  agent: string;
  model: string | null;
  effort: string | null;
  launch: ReturnType<typeof frozenBundleAi>;
  summary?: string;
};

/** Resolve a single declared AI alias from `config.uses.ai`, rejecting undeclared aliases. */
export function resolveDeclaredAiAlias(
  config: Pick<AutomationConfig, 'uses'>,
  operation: AutomationOperation,
  alias: string,
): AutomationAi {
  const declared = config.uses?.ai;
  if (!declared || !Object.hasOwn(declared, alias)) {
    throw new AlpacaworkError('forbidden', operation, 'Use an AI declared by this automation');
  }
  return declared[alias]!;
}

/** Normalize an optional AI alias (single or array) into declared `AutomationAi` selections (`null` when omitted). */
export function resolveDeclaredAiAliases(
  config: Pick<AutomationConfig, 'uses'>,
  operation: AutomationOperation,
  inputAi: string | readonly string[] | undefined,
): AutomationAi[] | null {
  if (inputAi === undefined) return null;
  const aliases = Array.isArray(inputAi) ? inputAi : [inputAi];
  return aliases.map(alias => resolveDeclaredAiAlias(config, operation, alias));
}

export function frozenBundleAiFromSettings(config: AgentsSettings, selection: AutomationAi) {
  const { agent, model, effort } = selection;
  const snap = launchSnapshot(config, agent, 'start', process.env.PATH ?? '', {
    ...(model === null ? {} : { model }),
    ...(effort === null ? {} : { effort }),
  });
  if (!snap.ok) {
    throw new Problem(PROBLEM_CODE.invalidInput, `Unknown agent "${agent}"`, undefined,
      { reason: { kind: 'agent_not_configured', agent } });
  }
  if (model !== null && (snap.launch.values.model ?? null) !== model) {
    throw new Problem(PROBLEM_CODE.invalidInput, 'Choose a valid model and effort for this agent', undefined,
      { reason: { kind: 'invalid_selection', name: 'model', value: model } });
  }
  if (effort !== null && (snap.launch.values.effort ?? null) !== effort) {
    throw new Problem(PROBLEM_CODE.invalidInput, 'Choose a valid model and effort for this agent', undefined,
      { reason: { kind: 'invalid_selection', name: 'effort', value: effort } });
  }
  return snap.launch;
}

export function frozenBundleAi(root: string, selection: AutomationAi) {
  const settings = readAgentsSettings(root);
  if (settings.ok === false) throw settings.error;
  return frozenBundleAiFromSettings(settings.config, selection);
}

/** Single owner resolving configured AI candidates from settings (workspace default stack or caller-preferred stack). */
export function availableBundleAiCandidates(
  config: AgentsSettings,
  stack: ReadonlyArray<{ agent: string; values: Readonly<Record<string, string | null>> }>,
  snapshot: (config: AgentsSettings, agentName: string, mode: 'start', path: string,
    selected?: Readonly<Record<string, string | null>>) => ReturnType<typeof launchSnapshot> = launchSnapshot,
): ResolvedBundleAi[] {
  const pathEnv = process.env.PATH ?? '';
  const resolved: ResolvedBundleAi[] = [];
  for (const row of stack) {
    try {
      const snap = snapshot(config, row.agent, 'start', pathEnv, row.values);
      if (!snap.ok) continue;
      const { modelId, effort } = launchModelAndEffort(snap.launch);
      resolved.push({
        agent: row.agent,
        model: modelId,
        effort,
        launch: snap.launch,
      });
    } catch { continue; }
  }
  return resolved;
}

/** Single owner resolving the workspace default AI launch when `agent.run` omits `ai`. */
export function resolveDefaultBundleAi(root: string, db?: DatabaseSync, project: string | null = null): ResolvedBundleAi | null {
  const settings = readAgentsSettings(root);
  if (!settings.ok) return null;
  const read = (connection: DatabaseSync) => {
    const plan = selectDefaultModels(connection, settings.config, project);
    const candidate = availableBundleAiCandidates(settings.config, plan.rows).find(row => !row.launch.unavailableCommand);
    return candidate ? { ...candidate, summary: plan.summary } : null;
  };
  return db ? read(db) : readControlDatabase(root, read);
}

/** Single owner resolving the launch target for `agent.run` (declared alias or workspace default). */
export function resolveAgentBundleAi(
  root: string,
  config: Pick<AutomationConfig, 'uses'>,
  alias: string | undefined,
): ResolvedBundleAi {
  if (alias !== undefined) {
    const selection = resolveDeclaredAiAlias(config, 'agent.run', alias);
    try {
      const launch = frozenBundleAi(root, selection);
      if (launch.unavailableCommand) {
        throw new AlpacaworkError('temporary', 'agent.run', 'The declared AI is currently unavailable', 'ai_unavailable', { reason: 'no_ai' });
      }
      const { modelId, effort } = launchModelAndEffort(launch);
      return { agent: selection.agent, model: modelId, effort, launch };
    } catch (error) {
      if (error instanceof AlpacaworkError) throw error;
      throw new AlpacaworkError('temporary', 'agent.run', 'The declared AI is currently unavailable', 'ai_unavailable', { reason: 'no_ai' });
    }
  }
  const resolved = resolveDefaultBundleAi(root);
  if (!resolved) {
    throw new AlpacaworkError('temporary', 'agent.run', 'The declared AI is currently unavailable', 'ai_unavailable', { reason: 'no_ai' });
  }
  return resolved;
}

/**
 * Single owner resolving the ordered AI candidate stack for `coordinator.run`,
 * using `availableBundleAiCandidates` with the screen coordinator's launch snapshot (`coordinatorLaunchSnapshot`).
 * When `selections` is null, uses the workspace coordinator default stack ordered by `aiHolds`;
 * when explicit selections are given, returns them in declared order without falling back to workspace defaults.
 */
export function resolveCoordinatorBundleAiStack(
  root: string,
  db: DatabaseSync,
  selections: readonly AutomationAi[] | null,
  now = Date.now(),
): ResolvedBundleAi[] {
  const settings = readAgentsSettings(root);
  if (!settings.ok) return [];
  if (selections === null) {
    const plan = new ModelRules(db, settings.config, new Date(now).toISOString())
      .select({ project: null, key: { role: 'coordinator', work: null, target: null }, requireCandidate: false });
    const rows = rowsToTry(plan.rows, aiHolds(db, now));
    return availableBundleAiCandidates(settings.config, rows, coordinatorLaunchSnapshot)
      .filter(candidate => !candidate.launch.unavailableCommand)
      .map(candidate => ({ ...candidate, summary: plan.summary }));
  }
  const resolved: ResolvedBundleAi[] = [];
  for (const selection of selections) {
    const { agent, model, effort } = selection;
    const candidate = availableBundleAiCandidates(
      settings.config,
      [{ agent, values: { ...(model === null ? {} : { model }), ...(effort === null ? {} : { effort }) } }],
      coordinatorLaunchSnapshot,
    )[0];
    if (!candidate || candidate.launch.unavailableCommand) continue;
    if ((model !== null && (candidate.launch.values.model ?? null) !== model)
      || (effort !== null && (candidate.launch.values.effort ?? null) !== effort)) continue;
    resolved.push(candidate);
  }
  return resolved;
}

/** Resolve an AI label for preview-simulated tasks and runs from declared aliases, an existing owner, or defaults. */
export function resolvePreviewAiChoice(
  root: string,
  db: DatabaseSync,
  config: Pick<AutomationConfig, 'uses'>,
  inputAi: unknown,
  fallbackOwner: SdkTaskDetail['owner'],
  coordinator = false,
  project: string | null = null,
): NonNullable<SdkTaskDetail['owner']> {
  const declared = config.uses?.ai;
  const aliases = typeof inputAi === 'string' ? [inputAi] : Array.isArray(inputAi) ? inputAi : [];
  for (const alias of aliases) {
    if (typeof alias === 'string' && declared && Object.hasOwn(declared, alias)) {
      const choice = declared[alias]!;
      return { agent: choice.agent, model: choice.model ?? null, effort: choice.effort ?? null };
    }
  }
  if (fallbackOwner) return fallbackOwner;
  const first = coordinator ? resolveCoordinatorBundleAiStack(root, db, null)[0] : resolveDefaultBundleAi(root, db, project);
  if (first) return { agent: first.agent, model: first.model, effort: first.effort };
  return { agent: 'default', model: null, effort: null };
}

export function checkBuiltinAi(root: string, config: AutomationConfig, aiUses: RecordedAiUses): void {
  const selections = Object.values(config.uses?.ai ?? {});
  const needsDefault = aiUses.default.length > 0;
  try {
    const namedReady = selections.every(selection => !frozenBundleAi(root, selection).unavailableCommand);
    const defaultReady = !needsDefault || resolveDefaultBundleAi(root) !== null;
    if (namedReady && defaultReady) return;
  } catch { /* A bundled program stays off if its configured launch is unavailable. */ }
  throw new Problem(PROBLEM_CODE.unavailable, 'Configured AIs are required to run this built-in automation',
    undefined, { reason: { kind: 'automation_builtin_ai_unavailable' } });
}
