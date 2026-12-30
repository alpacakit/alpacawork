import { AGENT_ADAPTERS } from '@alpacawork/contract/agent-adapters';
import { type ModelRuleView } from '@alpacawork/contract';
import { draftAdapter, draftModelList, readableOffer, type AgentDraft } from './agent-settings-draft';

export function catalogForAgent(agent: AgentDraft) {
  const adapter = draftAdapter(agent);
  const discovery = adapter && AGENT_ADAPTERS[adapter].modelDiscovery;
  if (!adapter || !discovery || !agent.listed) return null;
  const list = draftModelList(agent, adapter);
  return list ? { list, command: AGENT_ADAPTERS[adapter].command } : null;
}

export function isNewModel(agent: AgentDraft, model: string): boolean {
  return agent.models !== undefined && !Object.hasOwn(agent.models, model);
}

export function changeModel(agent: AgentDraft, model: string, change: NonNullable<AgentDraft['models']>[string]) {
  return { ...agent, models: { ...agent.models, [model]: { ...agent.models?.[model], ...change } } };
}

export function withoutExcludedValues(agent: AgentDraft, model: string) {
  const current = agent.models?.[model];
  return readableOffer(current?.off?.length ? {
    ...agent, models: { ...agent.models, [model]: { ...current, off: [] } },
  } : agent);
}

export function rulesUsingAgent(rows: readonly ModelRuleView[], agent: string): number {
  return new Set(rows.flatMap(({ key, active }) => key.kind === 'order' &&
    active && 'prefix' in active.content && active.content.prefix.some(candidate => candidate !== 'stop' && candidate.agent === agent)
    ? [JSON.stringify([key.project, key.coordinator, key.work, key.target])] : [])).size;
}
