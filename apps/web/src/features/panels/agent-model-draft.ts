import { AGENT_ADAPTERS } from '@alpacawork/contract/agent-adapters';
import { USE_NEW_MODELS, type ModelRuleView } from '@alpacawork/contract';
import { agentOffer, draftAdapter, draftModelList, type AgentDraft } from './agent-settings-draft';

export function catalogForAgent(agent: AgentDraft) {
  const adapter = draftAdapter(agent);
  const discovery = adapter && AGENT_ADAPTERS[adapter].modelDiscovery;
  if (!adapter || !discovery || !agent.listed) return null;
  const list = draftModelList(agent, adapter);
  return list ? { list, sources: discovery.sources, command: AGENT_ADAPTERS[adapter].command } : null;
}

export function isNewModel(agent: AgentDraft, model: string): boolean {
  return agent.models !== undefined && !Object.hasOwn(agent.models, model);
}

export function changeModel(agent: AgentDraft, model: string, change: NonNullable<AgentDraft['models']>[string]) {
  const models = { ...agent.models };
  const catalog = catalogForAgent(agent);
  // A new map limits the offer to its keys. Preserve the known choices, including an initial model
  // temporarily missing from the list. A switch edit also records the visible choices of an existing map.
  if (catalog && (agent.models === undefined || change.use !== undefined)) {
    for (const { id } of catalog.list.models)
      if (!Object.hasOwn(models, id)) models[id] = isNewModel(agent, id) && !USE_NEW_MODELS ? { use: false } : {};
    const initial = agent.initialModel;
    if (initial && initial !== '-' && !Object.hasOwn(models, initial))
      models[initial] = isNewModel(agent, initial) && !USE_NEW_MODELS ? { use: false } : {};
  }
  return { ...agent, models: { ...models, [model]: { ...models[model], ...change } } };
}

export function withoutExcludedValues(agent: AgentDraft, model: string) {
  const current = agent.models?.[model];
  return agentOffer(current?.off?.length ? {
    ...agent, models: { ...agent.models, [model]: { ...current, off: [] } },
  } : agent);
}

export function rulesUsingAgent(rows: readonly ModelRuleView[], agent: string): number {
  return new Set(rows.flatMap(({ key, active }) => key.kind === 'order' && key.work &&
    active && 'prefix' in active.content && active.content.prefix.some(candidate => candidate !== 'stop' && candidate.agent === agent)
    ? [JSON.stringify([key.project, key.work, key.target])] : [])).size;
}
