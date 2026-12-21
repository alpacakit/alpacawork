import type { Caller } from '@alpacawork/contract/command-access';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import {
  AgentUnavailable, InvalidAgentSelection, SelectionRequired, aiStackPrefixSchema, checklistNumber, compileAgentSetting,
  matchingModelKeys, modelEffortLevels, restoredModelContent, modelRulesResultSchema, selectionOffer,
  modelRuleEditSchema, modelRuleKeySchema, modelRuleOrderSchema, modelRulePolicySchema, modelRuleTrialSchema, placementModelPickSchema,
  type AiRow, type AiStackPrefix, type ModelExclusion, type ModelPickInputs, type ModelRuleEdit, type ModelRuleKey,
  type ModelAvailability, type ModelRuleListInput, type ModelRuleSelector, type ModelRuleSetInput,
  type ModelRuleOrder, type ModelRuleOrigin, type ModelRulePolicy, type ModelRuleState, type ModelRuleTrial,
  type ModelRuleVersion, type ModelRuleView, type ModelWorkKey, type PlacementModelPick, type RequestModelPick, type Selection,
} from '@alpacawork/contract';
import { Problem, PROBLEM_CODE, parseInput } from '@alpacawork/core';
import type { AgentsSettings } from '../agents-settings.js';
import { aiLaunchIdentity, completeRootRows, expandRows, InvalidAiRow, resolveAiRow, sameAiLaunch, type AiPrefixRow } from '../ai-stack.js';
import { globalScope, allCatalogProjects, catalogProjects, catalogView } from './check-catalog-state.js';
import { type CanReadHistory, readStoredChangeReason, recordModelRuleHistory, startChangeOperation, validateChangeReason } from './change-history-record.js';
import { taskChecklistEvents } from './checklist-events.js';
import { projectsAbove } from './task-store.js';
import { aiHolds, checkAiStart, heldAi, type AiHold } from '../runs/ai-holds.js';

type SqlRow = Record<string, SQLOutputValue>;
type SelectedCandidate = RequestModelPick['candidates'][number];
type Rejection = RequestModelPick['excluded'][number];
type Source = Pick<Exclude<SelectedCandidate, { source: 'selected' }>, 'source' | 'project' | 'version' | 'named'>;
type Candidate = { row: AiRow; source: Source; rank: number; beforeOverlay?: Source };
type StoredPlacementPick = Pick<PlacementModelPick, 'input' | 'profile' | 'userNamed'> & { prefix: AiStackPrefix | null };
type Filter = { scope: Rejection['excludedBy']['source']; version: number | null; rules: ModelExclusion[] };

const nullableText = (value: SQLOutputValue | undefined) => value === null ? null : String(value);
const invalid = (message: string, detail?: unknown) => new Problem(PROBLEM_CODE.invalidInput, message, detail);
const keyOf = (key: ModelRuleKey): SQLInputValue[] => key.kind === 'policy'
  ? [key.kind, key.project, null, null, null]
  : [key.kind, key.project, key.role, key.work ?? '*', key.target ? JSON.stringify(key.target) : null];
const readKey = (row: SqlRow): ModelRuleKey => modelRuleKeySchema.parse(row.kind === 'policy'
  ? { kind: row.kind, project: row.project }
  : { kind: row.kind, project: row.project, role: row.role, work: row.work === '*' ? null : row.work,
    target: row.target === null ? null : JSON.parse(String(row.target)) });
const keyId = (key: ModelRuleKey) => JSON.stringify(keyOf(key));
const versionColumns = `id, kind, project, role, work, target, version, content, state, expires_at,
  return_version, trial, origin, change_id, created_at`;
const keyWhere = `kind=? AND coalesce(project, '')=coalesce(?, '') AND coalesce(role, '')=coalesce(?, '')
  AND coalesce(work, '')=coalesce(?, '') AND coalesce(target, '')=coalesce(?, '')`;
const EMPTY_ORDER: ModelRuleOrder = { prefix: [], exclude: [], preferTo: [] };
const EMPTY_POLICY: ModelRulePolicy = { works: [], efforts: [], exclude: [] };
export const modelRootKey = (role: '*' | 'coordinator'): ModelRuleKey => ({ kind: 'order', project: null, role, work: null, target: null });
const orderOf = (version: ModelRuleVersion | null): ModelRuleOrder => version ? modelRuleOrderSchema.parse(version.content) : EMPTY_ORDER;
const policyOf = (version: ModelRuleVersion | null): ModelRulePolicy => version ? modelRulePolicySchema.parse(version.content) : EMPTY_POLICY;
const explicitRows = (prefix: AiStackPrefix): AiPrefixRow[] => prefix.filter(row => row !== 'stop');
const lookupRows = (order: ModelRuleOrder, root = EMPTY_ORDER) => [...explicitRows(order.prefix), ...explicitRows(root.prefix)];
const taskKey = (role: ModelWorkKey['role']): ModelWorkKey => ({ role, work: null, target: null });
export const coordinatorModelScope = () => ({ project: null, key: taskKey('coordinator') });
const candidatesOf = (scope: ModelPickInputs, key: ModelWorkKey, project: string | null) =>
  (scope.policyCandidates ?? []).filter(entry => entry.project === project && isDeepStrictEqual(entry.key, key));

function decodeVersion(row: SqlRow): ModelRuleVersion {
  const key = readKey(row);
  const schema = key.kind === 'order' ? modelRuleOrderSchema : modelRulePolicySchema;
  return {
    id: Number(row.id), key, version: Number(row.version), content: schema.parse(JSON.parse(String(row.content))),
    state: row.state as ModelRuleState, expiresAt: nullableText(row.expires_at),
    returnVersion: row.return_version === null ? null : Number(row.return_version),
    trial: row.trial === null ? null : modelRuleTrialSchema.parse(JSON.parse(String(row.trial))),
    origin: row.origin as ModelRuleOrigin, changeId: String(row.change_id), createdAt: String(row.created_at),
  };
}

function expectedSelectionError(error: unknown): error is Error {
  return error instanceof InvalidAiRow || error instanceof AgentUnavailable ||
    error instanceof InvalidAgentSelection || error instanceof SelectionRequired;
}

const excludes = (rule: ModelExclusion, { agent, effective }: ReturnType<typeof aiLaunchIdentity>, work: string | null) => {
  if (work !== null && rule.allowWork?.includes(work)) return false;
  const effort = modelEffortLevels.findIndex(level => effective.effort === level);
  return (rule.agent === undefined || rule.agent === agent) &&
    (rule.model === undefined || rule.model === effective.model) &&
    (rule.modelNot === undefined || effective.model !== null && effective.model !== undefined && !rule.modelNot.includes(effective.model)) &&
    (rule.effortBelow === undefined || effort !== -1 && effort < modelEffortLevels.indexOf(rule.effortBelow)) &&
    Object.entries(rule.values ?? {}).every(([key, value]) => effective[key] === value);
};

function candidateSource(source: Source['source'], version?: ModelRuleVersion | null, named = false, project?: string): Source {
  return { source, version: version?.id ?? null, project: project ?? version?.key.project ?? null, named };
}

function rejectCandidate(candidate: Pick<Candidate, 'source' | 'rank'>, agent: string, reason: string,
  excludedBy: Rejection['excludedBy']): Rejection {
  return { agent, source: candidate.source.source, rank: candidate.rank, reason, excludedBy };
}

function addFilter(filters: Filter[], scope: Filter['scope'], version: ModelRuleVersion | null, rules: ModelExclusion[]) {
  if (rules.length) filters.push({ scope, version: version?.id ?? null, rules });
}

function rejection(config: AgentsSettings, candidate: Candidate, work: string | null, filters: readonly Filter[]): Rejection | undefined {
  const { source, row } = candidate;
  const effective = aiLaunchIdentity(config, row);
  const isRoot = source.source === 'root' || source.source === 'completion';
  const isWork = source.source === 'work' || source.source === 'preferred_work';
  for (const filter of filters) {
    if (filter.scope !== 'request' && filter.scope !== 'placement' && source.named) continue;
    if (filter.scope === 'root' && source.version !== filter.version) continue;
    if (filter.scope === 'work' && !isRoot && !isWork || filter.scope === 'root' && !isRoot) continue;
    const index = filter.rules.findIndex(rule => excludes(rule, effective, work));
    if (index >= 0) return rejectCandidate(candidate, row.agent, `Excluded by ${filter.scope} rule ${index + 1}`,
      { source: filter.scope, index, version: filter.version });
  }
}

type SolveInput = {
  project: string | null;
  key: ModelWorkKey;
  input?: ModelPickInputs;
  prefix?: AiStackPrefix;
  placement?: StoredPlacementPick | { provenance: 'unknown'; prefix: AiStackPrefix | null };
  selected?: Selection;
  requestSelected?: Selection;
  selectedNamed?: boolean;
  userNamed?: boolean;
  automation?: boolean;
  requireCandidate?: boolean;
  preparingPlacement?: boolean;
};

type OrderKey = Extract<ModelRuleKey, { kind: 'order' }>;
type RuleWrite = { changeId?: string; actor?: unknown; caller?: Caller };
type RulePatch = Partial<ModelRuleOrder & ModelRulePolicy>;
type RuleEdit = ModelRuleEdit | (Omit<Extract<ModelRuleEdit, { prefix: AiStackPrefix }>, 'prefix'> & { patch: RulePatch });
type ViewCache = {
  policies: Map<string | null, ModelRuleVersion[]>;
  catalogs: Map<string | null, ReturnType<typeof catalogView>>;
};

/** Owns the durable model matrix, rules in effect at one instant, and the candidate order frozen at admission. */
export class ModelRules {
  private readonly ancestry = new Map<string, readonly (string | null)[]>();
  constructor(readonly db: DatabaseSync, readonly config: AgentsSettings, readonly now = new Date().toISOString()) {}

  private chain(project: string | null) {
    if (project === null) return [null];
    let chain = this.ancestry.get(project);
    if (!chain) {
      chain = [project, ...projectsAbove(this.db, project), null];
      this.ancestry.set(project, chain);
    }
    return chain;
  }

  private find(key: ModelRuleKey, version?: number): ModelRuleVersion | null {
    const row = version === undefined
      ? this.db.prepare(`SELECT ${versionColumns} FROM model_rule_versions WHERE ${keyWhere} ORDER BY version DESC LIMIT 1`).get(...keyOf(key))
      : this.db.prepare(`SELECT ${versionColumns} FROM model_rule_versions WHERE ${keyWhere} AND version=?`).get(...keyOf(key), version);
    return row ? decodeVersion(row) : null;
  }

  private effective(latest: ModelRuleVersion | null) {
    return latest?.expiresAt && latest.createdAt <= this.now && latest.expiresAt > this.now ? latest : this.latestNormal(latest);
  }

  private latestIn(project: string | null): ModelRuleVersion[] {
    const rows = this.db.prepare(`SELECT ${versionColumns} FROM model_rule_versions r
      WHERE r.project IS ? AND r.id = (SELECT newer.id FROM model_rule_versions newer
        WHERE newer.kind=r.kind AND coalesce(newer.project,'')=coalesce(r.project,'') AND coalesce(newer.role,'')=coalesce(r.role,'')
          AND coalesce(newer.work,'')=coalesce(r.work,'') AND coalesce(newer.target,'')=coalesce(r.target,'')
        ORDER BY newer.version DESC LIMIT 1)`).all(project);
    return rows.map(decodeVersion);
  }

  private policies(project: string | null, cache?: ViewCache) {
    const saved = cache?.policies.get(project);
    if (saved) return saved;
    const policies = this.chain(project).flatMap(scope => {
      const policy = this.effective(this.find({ kind: 'policy', project: scope }));
      return policy ? [policy] : [];
    });
    cache?.policies.set(project, policies);
    return policies;
  }

  private inherited(policies: ModelRuleVersion[]): ModelRulePolicy {
    const works = new Set<string>(), efforts = new Map<string, ModelRulePolicy['efforts'][number]>();
    for (const { works: names, efforts: defaults } of policies.map(policyOf)) {
      for (const name of names) works.add(name);
      for (const entry of defaults) {
        const key = JSON.stringify([entry.agent, entry.model]);
        if (!efforts.has(key)) efforts.set(key, entry);
      }
    }
    return { works: [...works], efforts: [...efforts.values()], exclude: [] };
  }

  private validateWork(work: string, works: readonly string[]) {
    if (!works.includes(work)) throw invalid(`Unknown work type: ${work}`, { works });
  }

  keyFor(task: string | undefined, project: string | null, role: ModelWorkKey['role'], input: ModelPickInputs,
    standing?: Pick<PlacementModelPick, 'key' | 'input'>): ModelWorkKey {
    const { work, item } = input.work !== undefined || input.item !== undefined ? input : standing?.input ?? {};
    if (item !== undefined && work === undefined) throw invalid('--item requires --work');
    if (work !== undefined) this.validateWork(work, this.inherited(this.policies(role === 'coordinator' ? null : project)).works);
    if (item === undefined) return { role, work: work ?? null, target: null };
    if (task === undefined) throw invalid('--item requires --task');
    const added = taskChecklistEvents(this.db, task, checklistNumber(item)).find(event => event.kind === 'added');
    if (!added || added.detail.source?.kind !== 'catalog')
      throw invalid(`Checklist item ${item} has no reusable check`, { item });
    const source = added.detail.source;
    const definition = this.db.prepare(`SELECT json_extract(definition, '$.path') AS path FROM check_catalog_events c
      LEFT JOIN tasks p ON p.id=c.project_task_id
      WHERE c.entry=? AND p.external_id IS ? AND c.seq<=?
        AND c.kind IN ('added','promoted','changed') ORDER BY c.seq DESC LIMIT 1`).get(source.check, source.project, source.revision);
    const folder = added.detail.path ?? definition?.path;
    if (typeof folder !== 'string' || !folder) throw invalid(`Checklist item ${item} has no folder`, { item });
    return { role, work: work!, target: { kind: 'check', project: source.project, check: source.check, folder } };
  }

  /** The same selector identifies rows for full JSON edits and for individual command options. */
  commandKey({ key, root, project, kind, role, work, folder, check }: ModelRuleSelector): ModelRuleKey {
    if (key) {
      if (root !== undefined || [project, kind, role, work, folder, check].some(value => value !== undefined))
        throw invalid('Use --key on its own to identify a model rule');
      return key;
    }
    if (root) {
      if ([project, work, folder, check].some(value => value !== undefined) || kind === 'policy' ||
          (role !== undefined && role !== '*' && role !== 'coordinator'))
        throw invalid('Use --root with an optional coordinator role');
      return modelRootKey(role === 'coordinator' ? 'coordinator' : '*');
    }
    if (kind === 'policy') {
      if ([role, work, folder, check].some(value => value !== undefined))
        throw invalid('A policy rule has no role, work or target');
      return { kind, project: project ?? null };
    }
    if (!role || (!project && !work)) throw invalid('Use --root, --kind policy, --project with --role, or --key to identify one rule');
    if (folder && check) throw invalid('Choose one of --folder and --check');
    let target: OrderKey['target'] = folder ? { kind: 'folder', folder } : null;
    if (check) {
      const definition = catalogView(this.db, project ? catalogProjects(this.db, project) : [globalScope]).registrations.get(check);
      if (!definition) throw invalid(`Catalog check ${check} is not visible in the project`, { project, check });
      target = { kind: 'check', check: definition.id, project: definition.project, folder: definition.path };
    }
    return parseInput(modelRuleKeySchema, { kind: 'order', project: project ?? null, role, work: work === '*' ? null : work ?? null, target });
  }

  commandEdits(input: ModelRuleSetInput): RuleEdit[] {
    const { changes, content, aiStack, preferTo, exclude, works, efforts, ...options } = input;
    if (changes) {
      if (Object.entries(input).some(([key, value]) => key !== 'changes' && key !== 'reason' && value !== undefined))
        throw invalid('Pass a model rule batch on its own');
      return changes;
    }
    const { root, key: explicitKey, project, kind, role, work, folder, check, ...edit } = options;
    const orderOptions = aiStack !== undefined || preferTo !== undefined;
    const policyOptions = works !== undefined || efforts !== undefined;
    const inferredKind = kind ?? (policyOptions && !explicitKey ? 'policy' : undefined);
    const key = this.commandKey({ key: explicitKey, root, project, kind: inferredKind, role, work, folder, check });
    if (content !== undefined) {
      if (orderOptions || policyOptions || exclude !== undefined) throw invalid('Use --content or individual content options');
      return [parseInput(modelRuleEditSchema, { ...edit, key, content })];
    }
    if (!orderOptions && !policyOptions && exclude === undefined) throw invalid('Pass model rule content to save');
    if (key.kind === 'order' ? policyOptions : orderOptions) throw invalid('The content options must match the rule kind');
    const parsed = parseInput(modelRuleEditSchema, { ...edit, key, content: key.kind === 'order' ? EMPTY_ORDER : EMPTY_POLICY });
    const patch = Object.fromEntries(Object.entries({ prefix: aiStack, preferTo, exclude, works, efforts })
      .filter(([, value]) => value !== undefined));
    return [{ ...parsed, patch }];
  }

  private workRow(project: string | null, key: Pick<OrderKey, 'role' | 'work' | 'target'>) {
    const expired = [];
    for (const candidate of matchingModelKeys(this.chain(project), key)) {
      const row = this.find(candidate);
      if (!row) continue;
      const active = this.effective(row);
      if (row.expiresAt && row.expiresAt <= this.now) expired.push({ expired: row, active });
      if (active) return { active, expired };
    }
    return { active: null, expired };
  }

  select(input: SolveInput) {
    return this.solve(input);
  }

  private solve({ project, key, input = {}, prefix, placement, selected, requestSelected, selectedNamed, userNamed = false, automation = false,
    requireCandidate = true, preparingPlacement = false }: SolveInput, focus?: ModelRuleVersion, cache?: ViewCache, target: OrderKey['target'] = key.target) {
    const coordinator = key.role === 'coordinator';
    const placing = placement && !('provenance' in placement) ? placement : undefined;
    const rootLast = this.find(modelRootKey(coordinator ? 'coordinator' : '*'));
    const rootFocus = focus?.key.kind === 'order' && focus.key.project === null && focus.key.work === null;
    const root = rootFocus ? focus : this.effective(rootLast);
    const match = focus ? { active: rootFocus ? null : focus, expired: [] } : this.workRow(project, { ...key, target });
    const work = match.active;
    const order = orderOf(work), rootOrder = orderOf(root);
    const stages = [root];
    if (coordinator && !rootOrder.prefix.includes('stop')) stages.push(this.effective(this.find(modelRootKey('*'))));
    const policyRows = this.policies(coordinator ? null : project, cache);
    const { efforts, works } = this.inherited(policyRows);
    if (!focus && key.work !== null) this.validateWork(key.work, works);
    const requestPolicies = candidatesOf(input, key, project), placementPolicies = candidatesOf(placing?.input ?? {}, key, project);
    const chain = this.chain(project);
    for (const candidate of [...input.policyCandidates ?? [], ...placementPolicies]) {
      if (!chain.includes(candidate.source) || candidate.project !== project)
        throw invalid('A policy candidate must come from the task project or an ancestor and name its scope', { candidate });
    }
    if (!preparingPlacement && requestPolicies.length !== (input.policyCandidates?.length ?? 0))
      throw invalid('The policy candidate scope must match the request work key', { project, key });
    const preferWork = requestPolicies.length + placementPolicies.length > 0 &&
      [...requestPolicies, ...placementPolicies].every(candidate => order.preferTo.includes(candidate.source));
    const placedPrefix = placement?.prefix ?? (placing?.profile ? [{ agent: placing.profile }] : []);
    const direct = [
      { prefix: prefix ?? [], source: candidateSource('request', null, userNamed || automation) },
      { prefix: placedPrefix, source: candidateSource('placement', null, placing?.userNamed) },
    ];
    const taskPrefixes = [
      ...direct, ...preferWork ? [{ prefix: order.prefix, source: candidateSource('preferred_work', work) }] : [],
      ...requestPolicies.map(p => ({ prefix: p.prefix, source: candidateSource('request_policy', null, false, p.source) })),
      ...placementPolicies.map(p => ({ prefix: p.prefix, source: candidateSource('placement_policy', null, false, p.source) })),
      ...preferWork ? [] : [{ prefix: order.prefix, source: candidateSource('work', work) }],
    ];
    const defaults = lookupRows(order, rootOrder);
    const filters: Filter[] = [];
    addFilter(filters, 'request', null, input.exclude ?? []);
    addFilter(filters, 'placement', null, placing?.input.exclude ?? []);
    for (const row of policyRows) addFilter(filters, 'policy', row, policyOf(row).exclude);
    addFilter(filters, 'work', work, order.exclude);

    const excluded: Rejection[] = [], accepted: Candidate[] = [];
    const unavailable = (row: AiPrefixRow, source: Source, rank: number, error: Error) => excluded.push(
      rejectCandidate({ source, rank }, row.agent, error.message, { source: 'unavailable', index: null, version: source.version }));
    const resolve = (row: AiPrefixRow, source: Source, rank: number, rows = defaults) => {
      try {
        return resolveAiRow(this.config, row, { rows, efforts });
      } catch (error) {
        if (!expectedSelectionError(error)) throw error;
        if (source.named) throw this.invalidLaunch(row.agent, error);
        unavailable(row, source, rank, error);
      }
    };

    const consider = (row: AiRow, source: Source, rank: number) => {
      const candidate = { row, source, rank };
      const removed = rejection(this.config, candidate, key.work, filters);
      if (removed) excluded.push(removed);
      else accepted.push(candidate);
    };
    expandRows(taskPrefixes, [], (row, source, rank) => {
      const resolved = resolve(row, source, rank);
      if (resolved) consider(resolved, source, rank);
    });
    if ((!focus || rootFocus) && !taskPrefixes.some(entry => entry.prefix.includes('stop'))) {
      const explicit: AiRow[] = [];
      for (const stage of stages) {
        const order = orderOf(stage), source = candidateSource('root', stage);
        addFilter(filters, 'root', stage, order.exclude);
        expandRows([], [{ prefix: order.prefix, source }], (row, source, rank) => {
          const resolved = resolve(row, source, rank, explicitRows(order.prefix));
          if (resolved) {
            explicit.push(resolved);
            consider(resolved, source, rank);
          }
        });
      }
      if (!orderOf(stages.at(-1)!).prefix.includes('stop')) {
        const completionSource = candidateSource('completion', stages.at(-1)!);
        const completion = completeRootRows(this.config, explicit).slice(explicit.length);
        for (const [rank, row] of completion.entries()) {
          // Completion supplies an initial row, independent of unavailable explicit rows.
          try {
            consider(resolveAiRow(this.config, row, { rows: [], efforts, coordinator }), completionSource, rank);
          } catch (error) {
            if (!expectedSelectionError(error)) throw error;
            unavailable(row, completionSource, rank, error);
          }
        }
      }
    }
    const leading = accepted[0];
    if (!leading && requireCandidate) throw invalid('No model candidates remain', { project, key, excluded });
    if (leading && selected && Object.keys(selected).length) {
      const replacingModel = selected.model !== undefined && selected.model !== leading.row.values.model;
      const values = replacingModel ? selected : { ...leading.row.values, ...selected };
      let row: AiRow;
      try { row = resolveAiRow(this.config, { ...leading.row, values }, { rows: defaults, efforts, coordinator }); }
      catch (error) {
        if (!expectedSelectionError(error)) throw error;
        throw this.invalidLaunch(leading.row.agent, error);
      }
      const candidate: Candidate = { ...leading, row, source: { ...leading.source, named: leading.source.named || (selectedNamed ?? userNamed) }, beforeOverlay: leading.source };
      const removed = rejection(this.config, candidate, key.work, filters);
      if (removed) throw invalid('The selected launch values are excluded', { excluded: removed });
      accepted[0] = candidate;
    }
    const rows: AiRow[] = [], candidates: SelectedCandidate[] = [];
    for (const { row, source, rank, beforeOverlay } of accepted) {
      const identity = aiLaunchIdentity(this.config, row);
      if (candidates.some(previous => sameAiLaunch(previous, identity))) continue;
      rows.push(row);
      candidates.push(beforeOverlay ? { ...identity, source: 'selected', rank: 0, version: null, project,
        named: source.named, beforeOverlay: { ...beforeOverlay, rank } } : { ...identity, ...source, rank });
    }
    const record: RequestModelPick = {
      project, key, workVersion: work?.id ?? null, rootVersion: root?.id ?? null, policyVersions: policyRows.map(row => row.id),
      candidates, excluded, selected: selected ?? null,
      summary: '', inputs: { request: input, requestSelected: requestSelected ?? null, userNamed, automation,
        placement: placing ? { ...placing, input: { ...placing.input, policyCandidates: placementPolicies } } : placement ?? null },
    };
    const expired = [...match.expired];
    if (rootLast?.expiresAt && rootLast.expiresAt <= this.now) expired.push({ expired: rootLast, active: root });
    const first = candidates[0];
    const appliedVersion = first?.source === 'selected' ? first.beforeOverlay.version : first?.version;
    const chosen = [work, ...stages].find(row => row?.id === appliedVersion) ?? null;
    record.summary = this.summary(record, chosen, expired);
    return { rows, record, summary: record.summary };
  }

  private summary(record: RequestModelPick, chosen: ModelRuleVersion | null,
    expired: { expired: ModelRuleVersion; active: ModelRuleVersion | null }[]) {
    const label = (row: SelectedCandidate) => [row.agent, row.effective.model, row.effective.effort].filter(Boolean).join(' ');
    const [first, ...following] = record.candidates;
    const key = record.key;
    const title = `${key.role} × ${key.work ?? '*'}${key.target ? ' × ' + key.target.check : ''}`;
    const version = chosen ? ` v${chosen.version}` : '';
    const firstSource = first?.source === 'selected' ? first.beforeOverlay.source : first?.source;
    let source: string | undefined = first?.source;
    if (source === 'request_policy' || source === 'placement_policy') source = 'policy';
    if (source !== 'selected' && first?.named) source = record.inputs.automation ? 'automation' : 'user';
    const fallback = (firstSource === 'root' || firstSource === 'completion')
      ? record.workVersion === null ? ' (root: no matching work row)' : ' (root: no eligible work candidate)' : '';
    const expiry = chosen?.expiresAt ? ` · ${this.ending(chosen) ? 'ending soon, until' : 'until'} ${chosen.expiresAt}` : '';
    const trial = chosen?.trial ? ` · trial, reviewer ${chosen.trial.reviewer.agent} ${Object.values(chosen.trial.reviewer.values).filter(Boolean).join(' ')}` : '';
    const rule = chosen?.key.kind === 'order' ? chosen.key : undefined;
    const row = rule ? ` · ${rule.project ?? 'workspace'}/${rule.role}/${rule.work ?? '*'}${rule.target
      ? '/' + (rule.target.kind === 'check' ? rule.target.check : rule.target.folder) : ''}` : '';
    const restores = expired.map(({ expired, active }) => `v${expired.version} expired → ${active ? 'v' + active.version : 'next matching row'}`).join(', ');
    return `${title}${version} → ${first ? `${label(first)} [${source}]` : 'no eligible candidate'}${following[0] ? ', fallback ' + label(following[0]) : ''}${fallback}${row}${expiry}${trial}${restores ? ' · ' + restores : ''}`;
  }

  private ending(version: ModelRuleVersion) {
    return Date.parse(version.expiresAt!) - Date.parse(this.now) <= 86_400_000;
  }

  private launchChoices(agent: string) {
    const setting = Object.hasOwn(this.config.agents, agent) ? this.config.agents[agent] : undefined;
    const agents = Object.entries(this.config.agents).filter(([, config]) => config.enabled !== false).map(([name]) => name);
    const choices = setting && setting.enabled !== false ? selectionOffer(compileAgentSetting(agent, setting)).choices : [];
    return { agent, agents, choices };
  }

  requireProfile(agent: string) {
    if (Object.hasOwn(this.config.agents, agent)) return;
    throw new Problem(PROBLEM_CODE.invalidInput, 'Placement requires a configured launch profile', this.launchChoices(agent),
      { reason: { kind: 'responsible_placement_requires_configured_launch_profile' },
        issues: [{ path: 'profile', code: 'unknown_profile', message: 'A configured launch profile is required' }] });
  }

  private invalidLaunch(agent: string, error: Error) {
    const detail = error instanceof InvalidAgentSelection ? { key: error.key, candidates: error.candidates }
      : error instanceof SelectionRequired ? { problems: error.problems } : {};
    return invalid(error.message, { ...detail, ...this.launchChoices(agent) });
  }

  private ruleSelection(version: ModelRuleVersion, cache?: ViewCache) {
    if (version.key.kind !== 'order') return null;
    const { project, role, work, target } = version.key;
    return this.solve({ project, key: { role: role === '*' ? 'owner' : role, work,
      target: target?.kind === 'check' ? target : null }, requireCandidate: false }, version, cache);
  }

  private rejectedRows(pick: RequestModelPick) {
    return pick.excluded.filter(row => row.excludedBy.source === 'unavailable');
  }

  private targetNeedsReview(key: ModelRuleKey, cache?: ViewCache) {
    if (key.kind !== 'order' || !key.target) return false;
    let view = cache?.catalogs.get(key.project);
    if (!view) {
      view = catalogView(this.db, key.project ? catalogProjects(this.db, key.project) : [globalScope]);
      cache?.catalogs.set(key.project, view);
    }
    const target = key.target;
    if (target.kind === 'folder') return !view.folders.has(target.folder);
    const check = view.registrations.get(target.check);
    return !check || check.project !== target.project || check.path !== target.folder;
  }

  view(key: ModelRuleKey): ModelRuleView {
    return this.rowView(key, this.find(key)).view;
  }

  private rowView(key: ModelRuleKey, latest: ModelRuleVersion | null, cache?: ViewCache, historical?: ModelRuleVersion) {
    const active = this.effective(latest);
    const checked = historical ?? active;
    const selection = checked && this.ruleSelection(checked, cache);
    const expiry = latest?.expiresAt ? latest.expiresAt <= this.now ? 'expired' : this.ending(latest) ? 'ending' : 'active' : null;
    const unavailable = selection ? this.rejectedRows(selection.record).filter(row => row.source !== 'completion' && row.excludedBy.version === checked?.id)
      .map(({ agent, reason }) => ({ agent, reason })) : [];
    const view: ModelRuleView = { key, latestVersion: latest?.version ?? 0, activeVersion: active?.id ?? null, latest, active, expiry,
      unavailable, reviewTarget: this.targetNeedsReview(key, cache) };
    return { view, selection };
  }

  private availability(result: ReturnType<ModelRules['select']>, path: string, holds: readonly AiHold[]): ModelAvailability {
    const { rows, record } = result;
    const role = record.key.role === 'coordinator' ? 'coordinator' : 'owner';
    const candidates = rows.map((row, index): ModelAvailability['candidates'][number] => {
      const { agent, effective } = record.candidates[index]!;
      const launch = checkAiStart(this.config, { role, launch: { path } }, row);
      if (launch.reason !== undefined) return { agent, effective, status: 'unavailable', reason: launch.reason };
      const hold = heldAi(holds, row);
      return hold ? { agent, effective, status: 'held', heldUntil: new Date(hold.until).toISOString(), reason: hold.availability.cause }
        : { agent, effective, status: 'available' };
    });
    const first = candidates.find(row => row.status === 'available');
    return { candidates, first: first ? { agent: first.agent, effective: first.effective } : null, invalid: this.rejectedRows(record) };
  }

  private inspect({ view, selection }: ReturnType<ModelRules['rowView']>, path: string, holds: readonly AiHold[]) {
    const { key } = view;
    const implicitRoot = !selection && key.kind === 'order' && key.project === null && key.work === null
      ? this.select({ project: null, key: taskKey(key.role === 'coordinator' ? 'coordinator' : 'owner'), requireCandidate: false })
      : null;
    const result = selection ?? implicitRoot;
    const availability = result ? this.availability(result, path, holds)
      : key.kind === 'order' ? { first: null, candidates: [], invalid: [] } : null;
    return { ...view, availability };
  }

  get(key: ModelRuleKey, number?: number, path = process.env.PATH ?? '', history = false,
    canRead: CanReadHistory = () => false) {
    const detail = (snapshot: ModelRuleVersion) => {
      const entry = this.db.prepare('SELECT reason_id FROM change_history WHERE after_model_version_id=?').get(snapshot.id);
      if (entry) {
        return { ...snapshot, reason: readStoredChangeReason(this.db, entry.reason_id === null ? null : Number(entry.reason_id), canRead) };
      }
      if (!canRead({ kind: 'model-rule', targetId: JSON.stringify(snapshot.key), project: snapshot.key.project }))
        return { ...snapshot, reason: { status: 'restricted' as const } };
      const legacy = this.db.prepare('SELECT reason FROM model_rule_versions WHERE id=?').get(snapshot.id);
      if (typeof legacy?.reason !== 'string') throw new Error('Missing model rule history');
      const source = snapshot.origin === 'automatic' ? 'system' as const : 'user' as const;
      return { ...snapshot, reason: { status: 'recorded' as const, source, text: legacy.reason } };
    };
    const latest = this.find(key);
    const version = number === undefined ? undefined : this.find(key, number);
    if (version === null) throw new Problem(PROBLEM_CODE.notFound, 'Model rule version does not exist');
    const row = this.rowView(key, latest, undefined, version);
    return { rows: [this.inspect(row, path, aiHolds(this.db, Date.parse(this.now)))], ...version && { version: detail(version) }, ...history && {
      history: this.db.prepare(`SELECT ${versionColumns} FROM model_rule_versions WHERE ${keyWhere} ORDER BY version DESC`)
        .all(...keyOf(key)).map(row => detail(decodeVersion(row))),
    } };
  }

  list({ project, work, role, kind, text, available, editor }: ModelRuleListInput, canRead: (key: ModelRuleKey) => boolean,
    path = process.env.PATH ?? '') {
    if (project !== undefined) catalogProjects(this.db, project);
    const scopes = project ? this.chain(project) : editor ? [null] : allCatalogProjects(this.db).map(scope => scope.id);
    const cache: ViewCache = { policies: new Map(), catalogs: new Map() };
    const holds = aiHolds(this.db, Date.parse(this.now));
    const query = text?.toLowerCase();
    const rows = scopes.flatMap(scope => this.latestIn(scope)).filter(({ key }) =>
      (kind === undefined || key.kind === kind) &&
      (role === undefined || key.kind === 'order' && key.role === role) &&
      (work === undefined || key.kind === 'order' && (key.work ?? '*') === work) && canRead(key))
      .map(row => this.rowView(row.key, row, cache))
      .filter(row => query === undefined || this.searchTerms(row).some(term => term.toLowerCase().includes(query)))
      .map(row => this.inspect(row, path, holds))
      .filter(row => !available || row.availability?.first);
    if (!editor) return { rows };
    const scope = project ?? null;
    const catalog = catalogView(this.db, scope ? catalogProjects(this.db, scope) : [globalScope]);
    const targets = [
      ...[...catalog.folders.keys()].map(folder => ({ target: { kind: 'folder' as const, folder }, text: folder })),
      ...catalog.checks.map(check => ({ target: { kind: 'check' as const, folder: check.path, project: check.project, check: check.id }, text: check.text })),
    ];
    const keys: OrderKey[] = [{ kind: 'order', project: scope, role: scope ? 'owner' : '*', work: null, target: null }];
    if (!scope) keys.push({ ...keys[0]!, role: 'coordinator' });
    const { works } = this.inherited(this.policies(scope, cache));
    for (const work of works)
      for (const role of ['make', 'review'] as const) keys.push({ kind: 'order', project: scope, role, work, target: null });
    const seen = new Set(keys.map(keyId));
    for (const { key } of rows) {
      if (key.kind !== 'order' || !key.work && key.project !== scope || key.work && (!key.target || key.role !== 'review' ||
          !works.includes(key.work))) continue;
      const scoped = { ...key, project: scope };
      if (!seen.has(keyId(scoped))) keys.push(scoped);
      seen.add(keyId(scoped));
    }
    const previews = keys.map(key => {
      const result = this.solve({ project: scope, key: { ...taskKey(key.role === '*' ? 'owner' : key.role), work: key.work },
        requireCandidate: false }, undefined, cache, key.target);
      return { key, first: this.availability(result, path, holds).first };
    });
    return { rows, editor: { targets, previews } };
  }

  private searchTerms({ view, selection }: ReturnType<ModelRules['rowView']>): string[] {
    const version = view.active ?? view.latest;
    if (!version) return [];
    const { key } = view;
    if (key.kind === 'policy') {
      const { works, efforts } = policyOf(version);
      return [...works, ...efforts.flatMap(entry => [entry.agent, entry.model])];
    }
    const terms = [key.work ?? '*', key.target?.folder ?? '', key.target?.kind === 'check' ? key.target.check : ''];
    for (const row of explicitRows(orderOf(version).prefix)) terms.push(row.agent, row.values?.model ?? '');
    for (const row of selection?.record.candidates ?? []) terms.push(row.agent, row.effective.model ?? '');
    return terms;
  }

  preview(input: SolveInput, path = process.env.PATH ?? '') {
    const result = this.select({ ...input, requireCandidate: false });
    return { ...result.record, availability: this.availability(result, path, aiHolds(this.db, Date.parse(this.now))) };
  }

  private assertWritable(edit: Pick<ModelRuleEdit, 'key' | 'expectedVersion' | 'expectedActiveVersion' | 'replaceTemporary'>) {
    if (!this.db.isTransaction) throw new Error('Model rule edits require the control write transaction');
    const latest = this.find(edit.key);
    const active = this.effective(latest);
    const reference = { key: edit.key, latestVersion: latest?.version ?? 0, activeVersion: active?.id ?? null };
    if (reference.latestVersion !== edit.expectedVersion || reference.activeVersion !== edit.expectedActiveVersion)
      throw new Problem(PROBLEM_CODE.conflict, 'The model rule changed; reload before saving', reference);
    if (active && active.state !== 'normal' && !edit.replaceTemporary)
      throw new Problem(PROBLEM_CODE.conflict, 'Confirm replacement of the active temporary version', reference);
    return latest;
  }

  private latestNormal(latest: ModelRuleVersion | null) {
    if (!latest || latest.state === 'normal') return latest && 'cleared' in latest.content ? null : latest;
    return latest.returnVersion === null ? null : this.find(latest.key, latest.returnVersion);
  }

  private insert(edit: RuleEdit, latest: ModelRuleVersion | null, changeId: string) {
    const key = edit.key;
    if (key.project !== null) catalogProjects(this.db, key.project);
    if (edit.until !== undefined && !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(edit.until))
      throw invalid('The model rule expiry requires a time zone');
    const until = edit.until === undefined ? null : new Date(edit.until).toISOString();
    if (until !== null && until <= this.now) throw invalid('The model rule expiry must be in the future');
    const normal = this.latestNormal(latest);
    if (edit.trial) {
      if (!until) throw invalid('A trial requires an expiry');
      if (key.kind !== 'order' || key.project === null || key.role !== 'make' || key.work === null || !normal)
        throw invalid('A trial requires a project work rule for make with an existing normal version');
    }
    const parse = <T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, input: unknown): T => {
      const parsed = schema.safeParse(input);
      if (!parsed.success) throw invalid('The model rule content must match its key');
      return parsed.data;
    };
    let input: unknown;
    const base = until && key.kind === 'order' ? this.effective(latest) : normal;
    if ('to' in edit) {
      if (until || edit.trial) throw invalid('A restore creates a normal version');
      const version = this.find(key, edit.to);
      if (!version) throw new Problem(PROBLEM_CODE.notFound, 'Model rule version does not exist');
      input = restoredModelContent(version);
    } else if ('patch' in edit) {
      input = { ...(key.kind === 'order' ? orderOf(base) : policyOf(base)), ...edit.patch };
    } else if ('prefix' in edit) {
      if (key.kind !== 'order' || key.project !== null || key.work !== null || !['*', 'coordinator'].includes(key.role))
        throw invalid('A prefix edit requires a workspace root');
      input = { ...orderOf(base), prefix: edit.prefix };
    } else input = edit.content;
    let content: ModelRuleOrder | ModelRulePolicy;
    if (key.kind === 'policy') {
      const policy = parse(modelRulePolicySchema, input);
      if (until) {
        const baseline = policyOf(normal);
        const editsDefaults = 'patch' in edit && (edit.patch.works !== undefined || edit.patch.efforts !== undefined);
        if (editsDefaults || !isDeepStrictEqual(policy.descriptions, baseline.descriptions) || !isDeepStrictEqual(policy.works, baseline.works) || !isDeepStrictEqual(policy.efforts, baseline.efforts))
          throw invalid('Temporary policies can only change exclusions');
      }
      content = policy;
    } else {
      const order = parse(modelRuleOrderSchema, input);
      const chain = this.chain(key.project);
      if (order.cleared && (until || key.project === null && !key.work || order.prefix.length || order.exclude.length ||
          order.preferTo.length || order.description !== undefined)) throw invalid('Clear only a non-root order, without other settings');
      if (!order.cleared && (key.project !== null || key.work !== null) && !order.prefix.length) throw invalid('A work row requires an order');
      if (order.preferTo.some(project => key.work === null || key.project === null || !chain.includes(project)))
        throw invalid('Only a specific work row may precede policy from its project or ancestors');
      content = order;
    }
    const state: ModelRuleState = edit.trial ? 'trial' : until ? 'temporary' : 'normal';
    if (!latest && 'cleared' in content) return null;
    if (latest && latest.state === state && latest.expiresAt === until &&
        isDeepStrictEqual(latest.trial, edit.trial ?? null) && isDeepStrictEqual(latest.content, content)) return null;
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO model_rule_versions
      (kind, project, role, work, target, version, content, state, expires_at, return_version, trial, origin, change_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...keyOf(key), (latest?.version ?? 0) + 1,
      JSON.stringify(content), state, until, until ? normal?.version ?? null : null, edit.trial ? JSON.stringify(edit.trial) : null,
      edit.origin ?? 'user', changeId, this.now);
    return Number(lastInsertRowid);
  }

  /** Removing a declaration can invalidate an unchanged order or description anywhere below it. */
  private checkRemovedWorks(project: string | null, removed: Set<string>, cache: ViewCache) {
    if (!removed.size) return;
    for (const scope of this.db.prepare('SELECT DISTINCT project FROM model_rule_versions').all()) {
      const consumer = nullableText(scope.project);
      if (!this.chain(consumer).includes(project)) continue;
      const { works } = this.inherited(this.policies(consumer, cache));
      if ([...removed].every(work => works.includes(work))) continue;
      for (const latest of this.latestIn(consumer)) {
        const active = this.effective(latest);
        if (!active) continue;
        const { key } = active;
        const references = key.kind === 'order' ? [key.work] : policyOf(active).descriptions?.map(entry => entry.work) ?? [];
        for (const work of references) {
          if (work && removed.has(work) && !works.includes(work))
            throw invalid(`Cannot remove work type "${work}": still used by ${consumer ?? 'global'} settings`,
              { kind: 'work_in_use', work, reference: key });
        }
      }
    }
  }

  private checkSaved(edit: RuleEdit, previous: ModelRuleVersion | null, inserted: number | null, cache: ViewCache) {
    const { key } = edit;
    const latest = this.find(key);
    if (inserted !== null && latest?.id !== inserted) throw new Error('Inserted model rule did not become the latest version');
    const { view: row, selection } = this.rowView(key, latest, cache);
    if (key.kind === 'policy') {
      const policy = policyOf(row.active);
      const removed = policyOf(this.effective(previous)).works.filter(work => !policy.works.includes(work));
      this.checkRemovedWorks(key.project, new Set(removed), cache);
      const { works } = this.inherited(this.policies(key.project, cache));
      for (const entry of policy.descriptions ?? []) this.validateWork(entry.work, works);
    } else if (row.active && key.work !== null) {
      this.validateWork(key.work, this.inherited(this.policies(key.project, cache)).works);
    }
    if (edit.trial) {
      const { efforts } = this.inherited(this.policies(key.project, cache));
      try { resolveAiRow(this.config, edit.trial.reviewer, { rows: [], efforts }); }
      catch (error) {
        if (!expectedSelectionError(error)) throw error;
        throw invalid(`The trial reviewer is unavailable: ${error.message}`);
      }
    }
    const rejected = row.unavailable.filter(({ agent }) =>
      !Object.hasOwn(this.config.agents, agent) || this.config.agents[agent]?.enabled !== false);
    if (rejected.length) throw invalid('The order includes unavailable launch candidates', rejected);
    if (selection && ('to' in edit || key.kind === 'order' && key.role === 'coordinator')) {
      const availability = this.availability(selection, process.env.PATH ?? '', []);
      if (!availability.first) throw invalid('The order has no eligible launch candidates', { kind: 'no_launch_candidates', availability });
    }
    return row;
  }

  set(changes: RuleEdit[], { changeId = randomUUID(), actor, caller, reason }: RuleWrite & { reason?: string } = {}) {
    const shared = reason?.trim();
    if (shared && changes.some(edit => edit.reason?.trim()))
      throw invalid('Provide one change reason or reasons for individual rules');
    const reasons = changes.map(edit => validateChangeReason(caller, shared || edit.reason));
    const unique = new Set(changes.map(edit => keyId(edit.key)));
    if (unique.size !== changes.length) throw invalid('A batch may edit each model rule only once');
    const latest = changes.map(edit => this.assertWritable(edit));
    const each = <T>(apply: (edit: RuleEdit, index: number) => T) => changes.map((edit, index) => {
      try { return apply(edit, index); }
      catch (error) {
        if (changes.length === 1 || !(error instanceof Problem)) throw error;
        throw new Problem(error.code, error.message, { key: edit.key, detail: error.detail }, { cause: error });
      }
    });
    // Validate dependent rows against one final snapshot. Any rejection rolls back the entire write.
    const inserted = each((edit, index) => this.insert(edit, latest[index]!, changeId));
    const cache: ViewCache = { policies: new Map(), catalogs: new Map() };
    const rows = each((edit, index) => this.checkSaved(edit, latest[index]!, inserted[index]!, cache));
    const at = Date.parse(this.now);
    const operation = startChangeOperation(this.db, { at, actor, kind: 'model-rule' });
    let sharedId: number | undefined;
    for (const [index, afterVersionId] of inserted.entries()) {
      if (afterVersionId === null) continue;
      const edit = changes[index]!;
      const { key, active } = rows[index]!;
      const previous = latest[index];
      const text = reasons[index] ?? null;
      const reasonId = text === null ? null : sharedId ?? operation.addReason({ source: 'user', text });
      if (shared && reasonId !== null) sharedId = reasonId;
      recordModelRuleHistory(this.db, {
        at, actor, project: key.project, targetId: JSON.stringify(key),
        title: key.kind === 'policy' ? 'Policy' : [key.role, key.work, key.target?.folder,
          key.target?.kind === 'check' && key.target.check].filter(Boolean).join(' · '),
        action: 'to' in edit ? 'restored' : !active ? 'removed' : previous ? 'updated' : 'created',
        beforeVersionId: previous?.id ?? null, afterVersionId, reasonId,
      });
    }
    const saved = rows.filter((_, index) => inserted[index] !== null);
    const hidden = new Map<string, ModelRuleKey>();
    for (const { key, active } of saved) {
      if (!active || key.kind !== 'order' || key.project === null) continue;
      for (const project of this.chain(key.project).slice(1)) {
        const parent = { ...key, project };
        if (this.effective(this.find(parent))) hidden.set(keyId(parent), parent);
      }
    }
    return modelRulesResultSchema.parse({ rows: saved, hidden: [...hidden.values()], changeId });
  }

  restore(input: Pick<ModelRuleEdit, 'key' | 'expectedActiveVersion' | 'expectedVersion' | 'reason' | 'replaceTemporary'> & { to: number },
    write: RuleWrite = {}) {
    const { rows, changeId } = this.set([input], write);
    return { rows, changeId };
  }
}

/** A missing snapshot on a pre-matrix placement leaves its supplied profile provenance unknown. */
export function placementModelInputs(db: DatabaseSync, placement: string) {
  const row = db.prepare('SELECT ai_prefix, model_pick FROM placements WHERE id=?').get(placement);
  const saved = typeof row?.model_pick === 'string' ? placementModelPickSchema.parse(JSON.parse(row.model_pick)) : undefined;
  const prefix = typeof row?.ai_prefix === 'string' ? aiStackPrefixSchema.parse(JSON.parse(row.ai_prefix)) : null;
  return { saved, prefix };
}

/** Only the rule inputs become part of the frozen request or placement. */
export function modelPickInputs({ work, item, exclude, policyCandidates }: ModelPickInputs): ModelPickInputs {
  return { ...(work === undefined ? {} : { work }), ...(item === undefined ? {} : { item }),
    ...(exclude === undefined ? {} : { exclude }), ...(policyCandidates === undefined ? {} : { policyCandidates }) };
}

/** Default-only consumers share the same choice as an unqualified new launch. */
export function selectDefaultModels(db: DatabaseSync, config: AgentsSettings, project: string | null = null) {
  return new ModelRules(db, config).select({ project, key: taskKey('owner'), requireCandidate: false });
}

export function defaultAiStack(db: DatabaseSync, config: AgentsSettings): AiRow[] {
  return selectDefaultModels(db, config).rows;
}

export function defaultCoordinatorAiStack(db: DatabaseSync, config: AgentsSettings, now?: number): AiRow[] {
  return new ModelRules(db, config, now === undefined ? undefined : new Date(now).toISOString())
    .select({ ...coordinatorModelScope(), requireCandidate: false }).rows;
}
