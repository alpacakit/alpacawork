import type { DatabaseSync } from 'node:sqlite';
import { compileAgentSetting, agentChoices, resolveAgentSelection, type AiRow } from '@alpacawork/contract';
import { runFolder } from '@alpacawork/contract/run';
import type { AgentsSettings } from '../agents-settings.js';
import { defaultAiStack } from '../ai-stack.js';
import { readRunTally } from '../analysis/tally-file.js';
import type { CatalogModel } from './catalog.js';

const providers: Readonly<Record<string, string>> = { claude: 'anthropic', codex: 'openai', grok: 'xai' };
const aliases: Readonly<Record<string, string>> = {
  opus: 'claude-opus-5-5', fable: 'claude-fable-5-2', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5',
};
const effortOrder = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const weights = { input: 0.007, output: 0.004, cache_read: 0.972, cache_write: 0.018 } as const;

export function pricedTokens(cost: CatalogModel['cost'], tokens: Record<keyof typeof weights, number>) {
  let total = 0;
  for (const key of Object.keys(weights) as (keyof typeof weights)[]) {
    if (tokens[key] === 0) continue;
    const price = cost?.[key];
    if (price === undefined) return null;
    total += price * tokens[key];
  }
  return total / 1_000_000;
}

function modelKey(provider: string | undefined, model: string) {
  return model.includes('/') ? model : provider ? `${provider}/${model}` : null;
}

export function observedModel(root: string, run: number, configured: string | null): string | null {
  return readRunTally(runFolder(root, `R${run}`))?.model ??
    (configured !== null && !Object.hasOwn(aliases, configured) ? configured : null);
}

type Candidate = {
  agent: string; model: string; id: string | null; assumed: boolean;
  compiled: ReturnType<typeof compileAgentSetting>; defaults: AiRow['values'];
};

export function modelCandidates(root: string, db: DatabaseSync, config: AgentsSettings) {
  const defaults = defaultAiStack(config);
  const executions = db.prepare(`SELECT id FROM runs WHERE json_extract(record,'$.agent')=?
    AND json_extract(record,'$.launch.values.model')=? AND json_extract(record,'$.ended_at') IS NOT NULL
    AND json_extract(record,'$.started_at') IS NOT NULL ORDER BY id DESC LIMIT 10`);
  const seen = new Set<string>();
  return defaults.flatMap(({ agent, values }) => {
    if (seen.has(agent)) return [];
    seen.add(agent);
    const compiled = compileAgentSetting(agent, config.agents[agent]);
    return (agentChoices(compiled).find(choice => choice.key === 'model')?.candidates ?? []).flatMap(model => {
      if (model === null) return [];
      const provider = providers[compiled.adapter];
      const alias = provider === 'anthropic' && Object.hasOwn(aliases, model) ? aliases[model] : undefined;
      const observed = alias ? executions.all(agent, model).map(row => observedModel(root, Number(row.id), null))
        .find(id => id !== null) : undefined;
      const resolved = alias ? observed ?? process.env[`ANTHROPIC_DEFAULT_${model.toUpperCase()}_MODEL`] ?? alias : model;
      return [{ agent, model, id: modelKey(provider, resolved), assumed: !!alias && !observed, compiled, defaults: values }];
    });
  });
}

export type ModelRung = AiRow & { model: string; effort: string; cost: number; assumed: boolean };

function makeRung(candidate: Candidate, effort: string, cost: number): ModelRung {
  const { agent, model, id, assumed, compiled, defaults } = candidate;
  const values = resolveAgentSelection(compiled, { ...defaults, model, effort,
    // Use standard pricing even when the profile offers a faster service tier.
    ...(agentChoices(compiled).some(choice => choice.key === 'fast' && choice.candidates.includes(null)) ? { fast: null } : {}) }).values;
  return { agent, values, model: id!, effort, cost, assumed };
}

function supportsEffort(candidate: Candidate, model: CatalogModel | undefined, effort: string) {
  return agentChoices(candidate.compiled, candidate.model).some(choice =>
    choice.key === 'effort' && choice.active && choice.candidates.includes(effort)) &&
    (model?.efforts?.includes(effort) ?? true);
}

function needsNamedModel(candidate: Candidate) {
  return /(?:^|[-/])(?:fable|astra)(?:$|[-.])/.test(candidate.id ?? candidate.model);
}

function autoEffort(candidate: Candidate, effort: string) {
  const level = effortOrder.indexOf(effort);
  if (level < 0 || level > effortOrder.indexOf('high')) return false;
  return candidate.compiled.adapter !== 'claude' || candidate.model === 'opus' ||
    candidate.id?.startsWith('anthropic/claude-opus-') || level >= effortOrder.indexOf('high');
}

export function modelLadder(config: AgentsSettings, candidates: readonly Candidate[], models: readonly CatalogModel[]) {
  const catalog = new Map(models.map(model => [model.id, model]));
  const start = defaultAiStack(config)[0];
  const baseline = candidates.find(candidate => candidate.agent === start?.agent && candidate.model === start.values.model);
  const effort = start?.values.effort;
  const unit = (candidate: Candidate) => {
    const price = pricedTokens(catalog.get(candidate.id ?? '')?.cost, weights);
    return price === null ? null : price * 1_000_000;
  };
  const baseCost = baseline ? unit(baseline) : null;
  const baselineModel = catalog.get(baseline?.id ?? '');
  const ladder: ModelRung[] = [], cheaper: ModelRung[] = [];
  const excluded: { agent: string; model: string; id: string | null; reason: string }[] = [];
  const seen = new Set<string>();
  const hasBaseline = !!(baseline && effort && baseCost !== null && supportsEffort(baseline, baselineModel, effort) &&
    !needsNamedModel(baseline) && autoEffort(baseline, effort));
  if (hasBaseline) {
    ladder.push(makeRung(baseline, effort, baseCost));
    seen.add(baseline.id!);
    const lower = effortOrder.slice(0, effortOrder.indexOf(effort)).reverse().find(value => supportsEffort(baseline, baselineModel, value));
    if (lower && autoEffort(baseline, lower)) ladder.push(makeRung(baseline, lower, baseCost));
  }
  for (const candidate of candidates) {
    if (hasBaseline && candidate === baseline) continue;
    const cost = unit(candidate);
    const reason = needsNamedModel(candidate) ? 'named_only' : cost === null ? 'unknown_price' : !hasBaseline ? 'no_starting_point' :
      seen.has(candidate.id!) ? 'duplicate_model' : cost >= baseCost ? 'not_cheaper' :
      !supportsEffort(candidate, catalog.get(candidate.id!), effort) || !autoEffort(candidate, effort) ? 'effort_unavailable' : null;
    if (reason) {
      excluded.push({ agent: candidate.agent, model: candidate.model, id: candidate.id, reason });
    } else {
      seen.add(candidate.id!);
      cheaper.push(makeRung(candidate, effort!, cost!));
    }
  }
  return { ladder: [...ladder, ...cheaper.sort((left, right) => right.cost - left.cost)], excluded };
}
