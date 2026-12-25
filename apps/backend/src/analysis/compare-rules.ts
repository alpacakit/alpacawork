/** `analysis compare --by rule`: the model rules in effect now, and how the Runs they chose the AI for came out. */
import type { DatabaseSync } from 'node:sqlite';
import { modelWorkOrderStages, requestModelPickSchema, type ModelOrderKey, type ModelRuleVersion } from '@alpacawork/contract';
import type { AnalysisCompareDetail, AnalysisCompareRow } from '@alpacawork/contract/analysis-compare';
import { firstActiveModelVersion, modelRuleTitle } from '../control/model-rules.js';
import { projectChain } from '../control/task-store.js';
import type { RunFigures } from './compared-work.js';
import { groupBy } from './compare-views.js';
import type { FactLaunch } from './facts.js';
import { candidatesOf, chosenForRequest } from './request-candidates.js';
import { iso, median } from './rules.js';
import type { Slices } from './slices.js';
import { modelKeyOf, usageIdentity } from './usage-axes.js';

type ModelPick = ReturnType<typeof requestModelPickSchema.parse>;
type Decision = 'adopted' | 'fix' | 'redo' | 'dropped';
type RuleRun = { run: FactLaunch; selected: string | null; model: string; named: boolean; later: boolean; decision: Decision | null };
type Rule = { key: string; work: string | null; version: ModelRuleVersion | null; runs: RuleRun[] };
export type RuleReading = {
  db: DatabaseSync; now: number;
  /** The rules the reader may read. */
  versions: readonly ModelRuleVersion[];
  figures: RunFigures;
};

const isTaskOrder = ({ key }: ModelRuleVersion) => key.kind === 'order' && !key.coordinator;

/** The last instant of each day on which an order changed, newest first. */
export function ruleChangesOf(versions: readonly ModelRuleVersion[], date: (time: number) => string) {
  const last = new Map<string, string>();
  for (const version of versions) if (isTaskOrder(version)) {
    const day = date(Date.parse(version.createdAt));
    if (version.createdAt > (last.get(day) ?? '')) last.set(day, version.createdAt);
  }
  return [...last.values()].sort().reverse();
}

export async function readRules({ db, now, versions, figures }: RuleReading, launches: readonly FactLaunch[], slices: Slices): Promise<Rule[]> {
  const saved = groupBy(versions, version => JSON.stringify(version.key));
  const definition = definitionOf(versions), at = iso(now), chains = new Map<string | null, readonly (string | null)[]>();
  const find = (project: string, work: string | null) => {
    let chain = chains.get(project);
    if (!chain) chains.set(project, chain = projectChain(db, project));
    const row = work === null ? null : definition(work)?.content ?? null;
    for (const { key } of modelWorkOrderStages(project, work, null, row && 'parent' in row ? row.parent : null)) {
      const active = firstActiveModelVersion(chain, at, project => {
        const own = saved.get(JSON.stringify({ ...key, project } satisfies ModelOrderKey)) ?? [];
        return { latest: own.at(-1) ?? null, versionOf: number => own.find(version => version.version === number) ?? null };
      });
      if (active) return active;
    }
    return null;
  };
  // Many Runs come under few rules.
  const inEffect = new Map<string, ModelRuleVersion | null>();
  const current = (project: string, work: string | null) => {
    const key = JSON.stringify([project, work]);
    let version = inEffect.get(key);
    if (version === undefined) inEffect.set(key, version = find(project, work));
    return version;
  };
  const named = JSON.stringify(launches.flatMap(run => run.requestId ?? []));
  const picks = new Map<string, ModelPick>();
  if (slices.due) await slices.pause();
  for (const row of db.prepare(`SELECT id,model_pick FROM requests WHERE id IN (SELECT value FROM json_each(?))
    AND model_pick IS NOT NULL AND model_pick->>'$.key.coordinator' IS NOT 1`).all(named)) {
    picks.set(String(row.id), requestModelPickSchema.parse(JSON.parse(String(row.model_pick))));
    if (slices.due) await slices.pause();
  }
  if (slices.due) await slices.pause();
  const launched = new Map(db.prepare(`SELECT id,record->'$.launch.values' AS launched FROM runs WHERE request_id IN (SELECT value FROM json_each(?))`)
    .all(named).map(row => [`R${row.id}`, String(row.launched)]));
  if (slices.due) await slices.pause();
  const decisions = new Map<string, { code: Decision; run: string | null }>();
  for (const row of db.prepare(`SELECT subject_request_id AS request,code,subject_run_id AS run FROM result_decisions
    WHERE subject_request_id IN (SELECT value FROM json_each(?)) AND code IN ('adopted','fix','redo','dropped') ORDER BY at,rowid`).iterate(named)) {
    const request = String(row.request);
    if (!decisions.has(request)) decisions.set(request, { code: row.code as Decision, run: row.run === null ? null : `R${row.run}` });
  }
  const lastRun = new Map(launches.map(run => [run.requestId, run.id]));
  const rules = new Map<string, Rule>();
  for (const run of launches) {
    if (slices.due) await slices.pause();
    const pick = run.requestId ? picks.get(run.requestId) : undefined, values = launched.get(run.id);
    if (!pick || !values) continue;
    const launch = JSON.parse(values) as Record<string, unknown>, used = candidatesOf({ agent: run.agent, values: launch }, pick.candidates);
    // With no candidate matching, whether a rule chose the AI cannot be told.
    if (!used.length) continue;
    const { work } = pick.key, version = current(pick.project!, work), from = version?.key.project ?? null;
    const key = `${work ?? 'default'}${from === null ? '' : `@${from}`}`;
    let rule = rules.get(key);
    if (!rule) rules.set(key, rule = { key, work, version, runs: [] });
    const decided = decisions.get(run.requestId!);
    rule.runs.push({ run, selected: typeof launch.model === 'string' ? launch.model : null, model: figures.modelOf(run), named: used.every(chosenForRequest),
      later: !version || run.started >= Date.parse(version.createdAt),
      decision: decided && (decided.run ?? lastRun.get(run.requestId!)) === run.id ? decided.code : null });
  }
  return [...rules.values()];
}

const definitionOf = (versions: readonly ModelRuleVersion[]) => (work: string) =>
  versions.filter(version => version.key.kind === 'row' && version.key.work === work).at(-1) ?? null;

/** Reviews are told by the whole rule: a reply taken says nothing of whether the review was right. */
const ofReviews = (runs: readonly RuleRun[], figures: RunFigures) => runs.filter(({ run }) => figures.judges(run)).length > runs.length / 2;

function outcome(runs: readonly RuleRun[], reviews: boolean, figures: RunFigures) {
  const costs = runs.flatMap(({ run }) => figures.cost(run) ?? []);
  const decided = runs.filter(({ decision }) => decision !== null && decision !== 'dropped');
  return { runs: runs.length, decided: decided.length, adopted: reviews ? null : decided.filter(({ decision }) => decision === 'adopted').length,
    cost: median(costs), totalCost: costs.reduce((total, cost) => total + cost, 0) };
}

/** A rule can name a model by an alias, whose meaning moves with releases: what the latest Run given that name reported it used. */
function modelNames(rules: readonly Rule[], figures: RunFigures) {
  const latest = new Map<string, FactLaunch>(), keyOf = (agent: string, model: string) => JSON.stringify([agent, model]);
  for (const { runs } of rules) for (const { run, selected } of runs) if (selected !== null && figures.reading.models.has(run.id)) {
    const key = keyOf(run.agent, selected), known = latest.get(key);
    if (!known || known.started < run.started) latest.set(key, run);
  }
  return (agent: string, model: string) => {
    const run = latest.get(keyOf(agent, model));
    return run ? usageIdentity(run, figures.reading.models).name : model;
  };
}

export function ruleRows(rules: readonly Rule[], { versions, figures }: RuleReading): AnalysisCompareRow<'rule'>[] {
  const definition = definitionOf(versions), modelName = modelNames(rules, figures);
  return rules.map(({ key, work, version, runs }) => {
    const row = work === null ? null : definition(work), later = runs.filter(run => run.later);
    return { key, project: version?.key.project ?? null,
      label: row && work && modelRuleTitle({ kind: 'order', project: null, coordinator: false, work, target: null }, null, definition),
      description: row && 'description' in row.content ? row.content.description : null,
      order: version && 'prefix' in version.content ? version.content.prefix.flatMap(each => {
        if (each === 'stop') return [];
        const { model, effort } = each.values ?? {};
        return [modelKeyOf(model ? modelName(each.agent, model) : each.agent, effort ?? null).label];
      }) : [],
      changedAt: version?.createdAt ?? null, ...outcome(later.filter(run => !run.named), ofReviews(runs, figures), figures),
      named: later.filter(run => run.named).length, before: runs.filter(run => !run.later && !run.named).length };
  }).sort((a, b) => b.totalCost - a.totalCost || a.key.localeCompare(b.key, 'en', { numeric: true }));
}

export function ruleDetail({ runs }: Rule, figures: RunFigures, titleOf: (task: string) => string) {
  const reviews = ofReviews(runs, figures);
  const uses = (some: readonly RuleRun[]) => [...groupBy(some, run => JSON.stringify([run.named, run.model]))].map(([, group]) => ({
    model: group[0]!.model, named: group[0]!.named, tasks: new Set(group.map(({ run }) => run.task)).size, ...outcome(group, reviews, figures),
  })).sort((a, b) => Number(a.named) - Number(b.named) || b.runs - a.runs);
  const unused: Extract<AnalysisCompareDetail, { by: 'rule' }>['unused']['rows'] = [...groupBy(runs
    .filter(({ later, decision }) => later && decision !== null && decision !== 'adopted')
    .sort((a, b) => b.run.started - a.run.started), ({ run }) => run.task)]
    .map(([task, made]) => ({ task: task as `T${number}`, title: titleOf(task), runs: made.map(({ run, model, decision }) =>
      ({ run: run.id as `R${number}`, model, decision: decision as Exclude<Decision, 'adopted'> })) }));
  return { after: uses(runs.filter(run => run.later)), before: uses(runs.filter(run => !run.later)), unused };
}
