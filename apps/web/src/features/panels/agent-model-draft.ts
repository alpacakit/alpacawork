import { AGENT_ADAPTERS } from '@alpacawork/contract/agent-adapters';
import { modelListFor, USE_NEW_MODELS, type AgentModelList, type ModelRuleView } from '@alpacawork/contract';
import { agentOffer, draftAdapter, type AgentDraft } from './agent-settings-draft';

export function catalogForAgent(agent: AgentDraft) {
  const adapter = draftAdapter(agent);
  const discovery = adapter && AGENT_ADAPTERS[adapter].modelDiscovery;
  if (!adapter || !discovery || !agent.listed) return null;
  const list = modelListFor(agent.modelLists ?? {}, agent.originalName ?? agent.name, adapter);
  return list ? { list, sources: discovery.sources, command: AGENT_ADAPTERS[adapter].command } : null;
}

export function isNewModel(agent: AgentDraft, model: string): boolean {
  return agent.models !== undefined && !Object.hasOwn(agent.models, model);
}

export function snapshotModels(agent: AgentDraft, list: AgentModelList): NonNullable<AgentDraft['models']> {
  return { ...Object.fromEntries(list.models.map(({ id }) =>
    [id, (isNewModel(agent, id) && !USE_NEW_MODELS ? { use: false } : {}) as NonNullable<AgentDraft['models']>[string]])), ...agent.models };
}

export function changeModel(agent: AgentDraft, model: string, change: NonNullable<AgentDraft['models']>[string]) {
  const catalog = catalogForAgent(agent);
  const models = agent.models ?? (catalog ? snapshotModels(agent, catalog.list) : {});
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
