import { createHash } from 'node:crypto';
import type { AnalysisAxisBy, AnalysisUsageFilters } from '@alpacawork/contract/analysis';
import type { ModelRun } from './rules.js';
import { Kept } from './slices.js';
import type { AnalysisTallyBy } from '@alpacawork/contract/analysis';
import type { Tally } from '../agents/adapters/tally.js';

export type UsageIdentity = { name: string; effort: string | null };

export const recordedModelName = (run: ModelRun, reportedModels: ReadonlyMap<string, string>) =>
  reportedModels.get(run.id) ?? run.model;

export function usageIdentity(run: ModelRun, reportedModels: ReadonlyMap<string, string>): UsageIdentity {
  return { name: recordedModelName(run, reportedModels) ?? run.agent, effort: run.effort };
}

export function matchesUsage({ name, effort }: UsageIdentity, filters: AnalysisUsageFilters) {
  return (filters.model === undefined || filters.model === name) &&
    (filters.effort === undefined || filters.effort === effort) && (!filters.effortMissing || effort === null);
}

const groups = new Kept<string, { key: string; label: string; value: string | null }>(256);
export function usageGroup(axis: AnalysisAxisBy, value: string | null) {
  const id = JSON.stringify([axis, value]);
  let group = groups.get(id);
  if (!group) {
    group = { key: createHash('sha256').update(id).digest('base64url'), label: value ?? 'Not recorded', value };
    groups.set(id, group);
  }
  return group;
}

/** A model and its effort as grouped for the owner of a task or turn. */
const modelKeys = new Kept<string, { key: string; label: string; model: { name: string; effort: string | null } }>(256);
export function modelKeyOf(name: string, effort: string | null) {
  const id = JSON.stringify([name, effort]);
  let found = modelKeys.get(id);
  if (!found) {
    const label = effort === null ? name : `${name}(${effort})`;
    const key = createHash('sha256').update(id).digest('base64url');
    modelKeys.set(id, found = { key, label, model: { name, effort } });
  }
  return found;
}

const tallyFields = { skill: 'skills', tool: 'tools', mcp: 'mcp' } as const;

/** Calls of a tool or MCP tool, and one use per skill in each Run. */
export function tallyCalls(tally: Tally, by: AnalysisTallyBy, name?: string) {
  const counts = tally[tallyFields[by]];
  if (by === 'skill') return name === undefined ? Object.keys(counts).length : Number(Object.hasOwn(counts, name));
  return name === undefined ? Object.values(counts).reduce((sum, count) => sum + count, 0) : counts[name] ?? 0;
}

export function tallyGroups(tally: Tally, by: AnalysisTallyBy) {
  return Object.keys(tally[tallyFields[by]]).map(name => ({
    name, calls: tallyCalls(tally, by, name), ...(by === 'skill' ? { key: name, label: name } :
      { key: JSON.stringify([tally.provider, name]), label: `${name} · ${tally.provider}` }),
  }));
}

// Claude launch selectors can remain in old Run records even when later measurements name the same model.
const modelAliases = new Map([
  ['opus', 'claude-opus-5-5'], ['fable', 'claude-fable-5-2'], ['sonnet', 'claude-sonnet-5-5'],
]);

export function canonicalUsageIdentity(run: ModelRun, reportedModels: ReadonlyMap<string, string>): UsageIdentity {
  const model = recordedModelName(run, reportedModels);
  return { name: model === null ? run.agent : modelAliases.get(model) ?? model, effort: run.effort };
}
