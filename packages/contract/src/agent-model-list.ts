import { z } from 'zod';
import { BUNDLED_AGENT_MODELS } from './bundled-agent-models.js';
import { AGENT_ADAPTERS, type BuiltinAdapterId } from './agent-adapters.js';

const option = z.strictObject({ values: z.array(z.string()), recommended: z.string().nullable() });
export const listedModelSchema = z.strictObject({
  id: z.string().min(1), name: z.string().min(1), aliases: z.array(z.string()), options: z.record(z.string(), option),
});
export const agentModelListSchema = z.strictObject({
  models: z.array(listedModelSchema), recommendedModel: z.string().nullable(),
  fetchedAt: z.iso.datetime().nullable(), sources: z.record(z.string(), z.enum(['ok', 'unavailable', 'signed_out'])),
});
export const agentModelListsSchema = z.record(z.string(), agentModelListSchema);
export type ListedModel = z.infer<typeof listedModelSchema>;
export type AgentModelList = z.infer<typeof agentModelListSchema>;
export type AgentModelLists = z.infer<typeof agentModelListsSchema>;
export const USE_NEW_MODELS = false;

export function retainModelList(previous: AgentModelList, sources: AgentModelList['sources'],
  acquired?: Pick<AgentModelList, 'models' | 'recommendedModel'>, fetchedAt = new Date().toISOString()): AgentModelList {
  return acquired ? { ...acquired, fetchedAt, sources } : { ...previous, sources };
}

export function modelListKey(profile: string, adapter: BuiltinAdapterId, command?: string): string {
  return command === undefined || !AGENT_ADAPTERS[adapter].modelDiscovery ? adapter : `profile:${profile}`;
}
export function modelListFor(lists: AgentModelLists, profile: string, adapter: BuiltinAdapterId, command?: string): AgentModelList | undefined {
  return lists[modelListKey(profile, adapter, command)] ?? BUNDLED_AGENT_MODELS[adapter];
}
export function removedModelSettings(list: AgentModelList | undefined,
  models: Readonly<Record<string, { off?: readonly string[] }>>, sources: readonly string[]) {
  if (!list?.fetchedAt || !sources.every(source => list.sources[source] === 'ok')) return [];
  const current = new Map(list.models.map(model => [model.id, new Set(Object.values(model.options).flatMap(option => option.values))]));
  return Object.entries(models).flatMap(([model, setting]): { model: string; off?: string[] }[] => {
    const values = current.get(model);
    if (!values) return [{ model }];
    const off = setting.off?.filter(value => values.has(value));
    return off && off.length !== setting.off?.length ? [{ model, off }] : [];
  });
}
