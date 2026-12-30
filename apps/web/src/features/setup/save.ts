import type { AiStackPrefix, ServerSettings } from '@alpacawork/contract';
import type { AgentDraft, AgentsDraft } from '@/features/panels/agent-settings-draft';
import { coordinatorStart, fillStack, pinRows, readStack, startValues, type StackRowDraft } from '@/features/panels/ai-stack-draft';
import { serverAgentsYaml } from '@/features/panels/server-agent-draft';
import { configYaml, rootChanges, serverDraft } from '@/features/panels/settings-draft';
import { chosenAgents, type AgentSwitches, type StartAgent } from './rules';

type Values = Record<string, string | null>;

/** Move the chosen AI's explicit row to the front, retaining a fixed order's stop. */
export function setupStack(stack: Readonly<AiStackPrefix>, agents: readonly AgentDraft[], first: string | null,
  start: (agent: AgentDraft) => Values = startValues): AiStackPrefix {
  const firstAgent = first ? agents.find(agent => agent.name === first) : undefined;
  if (!firstAgent) return [...stack];
  const at = stack.findIndex(row => row !== 'stop' && row.agent === firstAgent.name);
  const head = at === -1 ? { agent: firstAgent.name, values: start(firstAgent) } : stack[at]!;
  return [head, ...stack.filter((_, index) => index !== at)];
}

/**
 * The Default runs only on the agents it names, so the setup names in it, after those already there, every agent it
 * switches on: all the enabled ones while it names none. An agent enabled before and left out of it stays out.
 */
function withSwitchedOn(rows: StackRowDraft[], named: boolean, agents: readonly AgentDraft[], before: readonly AgentDraft[]) {
  const on = new Set(before.filter(agent => named && agent.enabled !== false).map(agent => agent.name));
  return pinRows(fillStack(rows, agents.filter(agent => !on.has(agent.name)), startValues));
}

/** Setup saves the switches in config and the first AI choice in the task order and an explicit coordinator order. */
export function setupDraft(loaded: ServerSettings, drafts: AgentsDraft, rows: readonly StartAgent[], on: AgentSwitches,
  first: string | null) {
  const chosen = chosenAgents(drafts.agents, rows, on, first);
  const agents = chosen ?? drafts.agents;
  const before = serverDraft(loaded);
  const draft = { ...before, agents: { ok: true as const, value: { ...drafts, agents } },
    aiStack: loaded.aiStack.includes('stop') ? readStack(setupStack(loaded.aiStack, agents, first))
      : withSwitchedOn(readStack(setupStack(loaded.aiStack, agents, first)), loaded.aiStack.length > 0, agents, drafts.agents),
    coordinatorAiStack: loaded.modelRoots.coordinator.activeVersion === null ? []
      : readStack(setupStack(loaded.coordinatorAiStack, agents, first, coordinatorStart)) };
  return { draft, configChanged: !!chosen, changes: rootChanges(loaded, draft, before) };
}

export function setupSave({ draft, configChanged, changes }: ReturnType<typeof setupDraft>, expected: string, reason: string) {
  const yaml = serverAgentsYaml(draft);
  if (!yaml.ok) throw new Error('Invalid agent settings');
  return {
    ...(configChanged ? { config: { yaml: configYaml(draft), agents: yaml.value, expected } } : {}),
    ...(changes.length ? { roots: { changes, reason } } : {}),
  };
}
