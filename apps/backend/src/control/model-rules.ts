import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import {
  AgentUnavailable, InvalidAgentSelection, SelectionRequired, aiStackPrefixSchema, checklistNumber, modelEffortLevels,
  modelRuleKeySchema, modelRuleOrderSchema, modelRulePolicySchema, modelRuleTrialSchema, placementModelPickSchema,
  type AiRow, type AiStackPrefix, type ModelExclusion, type ModelPickInputs, type ModelRuleEdit, type ModelRuleKey,
  type ModelRuleOrder, type ModelRuleOrigin, type ModelRulePolicy, type ModelRuleState, type ModelRuleTrial,
  type ModelRuleVersion, type ModelRuleView, type ModelWorkKey, type PlacementModelPick, type RequestModelPick, type Selection,
} from '@alpacawork/contract';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { AgentsSettings } from '../agents-settings.js';
import { aiLaunchIdentity, completeRootRows, expandRows, InvalidAiRow, resolveAiRow, sameAiLaunch, type AiPrefixRow } from '../ai-stack.js';
import { allCatalogProjects, catalogProjects, catalogView } from './check-catalog-state.js';
import { taskChecklistEvents } from './checklist-events.js';
import { projectsAbove } from './task-store.js';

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
    origin: row.origin as ModelRuleOrigin, reason: String(row.reason), changeId: String(row.change_id), createdAt: String(row.created_at),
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
type ViewCache = {
  efforts: Map<string | null, ModelRulePolicy['efforts']>;
  catalogs: Map<string, ReturnType<typeof catalogView>>;
};

function coversTarget(scope: OrderKey['target'], target: OrderKey['target']): boolean {
  if (scope === null) return true;
  if (target === null) return false;
  return scope.kind === 'check' ? isDeepStrictEqual(scope, target)
    : target.folder === scope.folder || target.folder.startsWith(scope.folder + '/');
}

function matchingRank(rule: ModelRuleKey, key: ModelWorkKey): number {
  if (rule.kind !== 'order' || (rule.role !== key.role && rule.role !== '*')) return Infinity;
  if (rule.work === null) return 10_000;
  if (rule.work !== key.work || !coversTarget(rule.target, key.target)) return Infinity;
  if (rule.target === null) return 9_999;
  return rule.target.kind === 'check' ? 0 : 9_998 - rule.target.folder.split('/').length;
}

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
      ? this.db.prepare(`SELECT * FROM model_rule_versions WHERE ${keyWhere} ORDER BY version DESC LIMIT 1`).get(...keyOf(key))
      : this.db.prepare(`SELECT * FROM model_rule_versions WHERE ${keyWhere} AND version=?`).get(...keyOf(key), version);
    return row ? decodeVersion(row) : null;
  }

  private effective(latest: ModelRuleVersion | null) {
    if (!latest || latest.state === 'normal') return latest;
    return latest.createdAt <= this.now && latest.expiresAt! > this.now ? latest
      : latest.returnVersion === null ? null : this.find(latest.key, latest.returnVersion);
  }

  private latestIn(project: string | null): ModelRuleVersion[] {
    const rows = this.db.prepare(`SELECT r.* FROM model_rule_versions r
      WHERE r.project IS ? AND r.id = (SELECT newer.id FROM model_rule_versions newer
        WHERE newer.kind=r.kind AND coalesce(newer.project,'')=coalesce(r.project,'') AND coalesce(newer.role,'')=coalesce(r.role,'')
          AND coalesce(newer.work,'')=coalesce(r.work,'') AND coalesce(newer.target,'')=coalesce(r.target,'')
        ORDER BY newer.version DESC LIMIT 1)`).all(project);
    return rows.map(decodeVersion);
  }

  private policies(project: string | null) {
    return this.chain(project).flatMap(scope => {
      const policy = this.effective(this.find({ kind: 'policy', project: scope }));
      return policy ? [policy] : [];
    });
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

  keyFor(task: string, project: string, role: ModelWorkKey['role'], input: ModelPickInputs,
    standing?: Pick<PlacementModelPick, 'key' | 'input'>): ModelWorkKey {
    const { work, check } = input.work !== undefined || input.check !== undefined ? input : standing?.input ?? {};
    if (check !== undefined && work === undefined) throw invalid('--check requires --work');
    const works = this.inherited(this.policies(project)).works;
    if (work !== undefined && !works.includes(work)) throw invalid(`Unknown work type: ${work}`, { works });
    if (check === undefined) return { role, work: work ?? null, target: null };
    const added = taskChecklistEvents(this.db, task, checklistNumber(check)).find(event => event.kind === 'added');
    if (!added || added.detail.source?.kind !== 'catalog')
      throw invalid(`Checklist item ${check} has no reusable check`, { check });
    const source = added.detail.source;
    const definition = this.db.prepare(`SELECT json_extract(definition, '$.path') AS path FROM check_catalog_events c
      LEFT JOIN tasks p ON p.id=c.project_task_id
      WHERE c.entry=? AND p.external_id IS ? AND c.seq<=?
        AND c.kind IN ('added','promoted','changed') ORDER BY c.seq DESC LIMIT 1`).get(source.check, source.project, source.revision);
    const folder = added.detail.path ?? definition?.path;
    if (typeof folder !== 'string' || !folder) throw invalid(`Checklist item ${check} has no folder`, { check });
    return { role, work: work!, target: { kind: 'check', project: source.project, check: source.check, folder } };
  }

  private workRow(project: string | null, key: ModelWorkKey) {
    const expired = [];
    for (const scope of this.chain(project)) {
      if (scope === null) break;
      const matches = this.latestIn(scope).map(row => ({ row, rank: matchingRank(row.key, key) }))
        .filter(match => Number.isFinite(match.rank)).sort((a, b) => a.rank - b.rank ||
          Number(a.row.key.kind === 'order' && a.row.key.role === '*') - Number(b.row.key.kind === 'order' && b.row.key.role === '*'));
      for (const { row } of matches) {
        const active = this.effective(row);
        if (row.state !== 'normal' && row.expiresAt! <= this.now) expired.push({ expired: row, active });
        if (active) return { active, expired };
      }
    }
    return { active: null, expired };
  }

  select({ project, key, input = {}, prefix, placement, selected, requestSelected, selectedNamed, userNamed = false, automation = false,
    requireCandidate = true, preparingPlacement = false }: SolveInput) {
    const coordinator = key.role === 'coordinator';
    const placing = placement && !('provenance' in placement) ? placement : undefined;
    const rootLast = this.find(modelRootKey(coordinator ? 'coordinator' : '*'));
    const root = this.effective(rootLast);
    const match = this.workRow(project, key);
    const work = match.active;
    const order = orderOf(work), rootOrder = orderOf(root);
    const policyRows = this.policies(project);
    const { efforts, works } = this.inherited(policyRows);
    if (key.work !== null && !works.includes(key.work)) throw invalid(`Unknown work type: ${key.work}`, { works });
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
    addFilter(filters, 'root', root, rootOrder.exclude);
    const excluded: Rejection[] = [], accepted: Candidate[] = [];
    const unavailable = (row: AiPrefixRow, source: Source, rank: number, error: Error) => excluded.push(
      rejectCandidate({ source, rank }, row.agent, error.message, { source: 'unavailable', index: null, version: source.version }));
    const resolve = (row: AiPrefixRow, source: Source, rank: number, rootRows: boolean) => {
      try {
        const rows = rootRows ? explicitRows(rootOrder.prefix) : defaults;
        return resolveAiRow(this.config, row, { rows, efforts });
      } catch (error) {
        if (!expectedSelectionError(error)) throw error;
        unavailable(row, source, rank, error);
      }
    };
    const rootSource = candidateSource('root', root), completionSource = candidateSource('completion', root);
    const consider = (row: AiRow, source: Source, rank: number) => {
      const candidate = { row, source, rank };
      const removed = rejection(this.config, candidate, key.work, filters);
      if (removed) excluded.push(removed);
      else accepted.push(candidate);
    };
    expandRows(taskPrefixes, [], (row, source, rank) => {
      const resolved = resolve(row, source, rank, false);
      if (resolved) consider(resolved, source, rank);
    });
    if (!taskPrefixes.some(entry => entry.prefix.includes('stop'))) {
      const explicit: AiRow[] = [];
      expandRows([], [{ prefix: rootOrder.prefix, source: rootSource }], (row, source, rank) => {
        const resolved = resolve(row, source, rank, true);
        if (resolved) {
          explicit.push(resolved);
          consider(resolved, source, rank);
        }
      });
      if (!rootOrder.prefix.includes('stop')) {
        const first = coordinator && !explicit.length
          ? this.select({ project: null, key: taskKey('owner'), requireCandidate: false }).rows[0]?.agent : undefined;
        const completion = completeRootRows(this.config, explicit, first).slice(explicit.length);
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
        throw invalid(error.message, error instanceof InvalidAgentSelection ? { candidates: error.candidates, key: error.key } : undefined);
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
    const chosen = [work, root].find(row => row?.id === appliedVersion) ?? null;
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
    const fallback = (firstSource === 'root' || firstSource === 'completion')
      ? record.workVersion === null ? ' (root: no matching work row)' : ' (root: no eligible work candidate)' : '';
    const expiry = chosen?.expiresAt ? ` · ${this.ending(chosen) ? 'ending soon, until' : 'until'} ${chosen.expiresAt}` : '';
    const trial = chosen?.trial ? ` · trial, reviewer ${chosen.trial.reviewer.agent} ${Object.values(chosen.trial.reviewer.values).filter(Boolean).join(' ')}` : '';
    const rule = chosen?.key.kind === 'order' ? chosen.key : undefined;
    const row = rule ? ` · ${rule.project ?? 'workspace'}/${rule.role}/${rule.work ?? '*'}${rule.target
      ? '/' + (rule.target.kind === 'check' ? rule.target.check : rule.target.folder) : ''}` : '';
    const restores = expired.map(({ expired, active }) => `v${expired.version} expired → ${active ? 'v' + active.version : 'next matching row'}`).join(', ');
    return `${title}${version} → ${first ? label(first) : 'no eligible candidate'}${following[0] ? ', fallback ' + label(following[0]) : ''}${fallback}${row}${expiry}${trial}${restores ? ' · ' + restores : ''}`;
  }

  private ending(version: ModelRuleVersion) {
    return Date.parse(version.expiresAt!) - Date.parse(this.now) <= 86_400_000;
  }

  private unavailable(version: ModelRuleVersion | null, cache?: ViewCache) {
    if (!version || version.key.kind !== 'order') return [];
    const order = orderOf(version);
    const { project } = version.key;
    const root = project === null ? EMPTY_ORDER : orderOf(this.effective(this.find(modelRootKey('*'))));
    const rows = lookupRows(order, root);
    let efforts = cache?.efforts.get(project);
    if (!efforts) {
      efforts = this.inherited(this.policies(project)).efforts;
      cache?.efforts.set(project, efforts);
    }
    return explicitRows(order.prefix).flatMap(row => {
      try { resolveAiRow(this.config, row, { rows, efforts }); return []; }
      catch (error) {
        if (!expectedSelectionError(error)) throw error;
        return [{ agent: row.agent, reason: error.message }];
      }
    });
  }

  private targetNeedsReview(key: ModelRuleKey, cache?: ViewCache) {
    if (key.kind !== 'order' || !key.target || key.project === null) return false;
    let view = cache?.catalogs.get(key.project);
    if (!view) {
      view = catalogView(this.db, catalogProjects(this.db, key.project));
      cache?.catalogs.set(key.project, view);
    }
    const target = key.target;
    if (target.kind === 'folder') return !view.folders.has(target.folder);
    const check = view.registrations.get(target.check);
    return !check || check.project !== target.project || check.path !== target.folder;
  }

  view(key: ModelRuleKey): ModelRuleView {
    return this.rowView(key, this.find(key));
  }

  private rowView(key: ModelRuleKey, latest: ModelRuleVersion | null, cache?: ViewCache): ModelRuleView {
    const active = this.effective(latest);
    const expiry = latest?.expiresAt ? latest.expiresAt <= this.now ? 'expired' : this.ending(latest) ? 'ending' : 'active' : null;
    return { key, latestVersion: latest?.version ?? 0, activeVersion: active?.id ?? null, latest, active, expiry,
      unavailable: this.unavailable(active, cache), reviewTarget: this.targetNeedsReview(key, cache) };
  }

  get(input: { project?: string; key?: ModelRuleKey; version?: number }) {
    if (input.key) {
      const version = input.version === undefined ? null : this.find(input.key, input.version);
      if (input.version !== undefined && !version) throw new Problem(PROBLEM_CODE.notFound, 'Model rule version does not exist');
      return { rows: [this.view(input.key)], ...(version ? { version } : {}) };
    }
    if (input.version !== undefined) throw invalid('A version requires a rule key');
    const scopes = input.project ? this.chain(input.project) : allCatalogProjects(this.db).map(scope => scope.id);
    const cache: ViewCache = { efforts: new Map(), catalogs: new Map() };
    return { rows: scopes.flatMap(scope => this.latestIn(scope).map(row => this.rowView(row.key, row, cache))) };
  }

  private assertWritable(edit: Pick<ModelRuleEdit, 'key' | 'expectedVersion' | 'expectedActiveVersion' | 'replaceTemporary'>) {
    if (!this.db.isTransaction) throw new Error('Model rule edits require the control write transaction');
    const latest = this.find(edit.key);
    const active = this.effective(latest);
    if ((latest?.version ?? 0) !== edit.expectedVersion || (active?.id ?? null) !== edit.expectedActiveVersion)
      throw new Problem(PROBLEM_CODE.conflict, 'The model rule changed; reload before saving', this.rowView(edit.key, latest));
    if (active && active.state !== 'normal' && !edit.replaceTemporary)
      throw new Problem(PROBLEM_CODE.conflict, 'Confirm replacement of the active temporary version', this.rowView(edit.key, latest));
    return latest;
  }

  private latestNormal(latest: ModelRuleVersion | null) {
    if (!latest || latest.state === 'normal') return latest;
    return latest.returnVersion === null ? null : this.find(latest.key, latest.returnVersion);
  }

  private insert(edit: ModelRuleEdit, latest: ModelRuleVersion | null, changeId: string, restoring = false) {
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
      const { efforts } = this.inherited(this.policies(key.project));
      try { resolveAiRow(this.config, edit.trial.reviewer, { rows: [], efforts }); }
      catch (error) {
        if (!expectedSelectionError(error)) throw error;
        throw invalid(`The trial reviewer is unavailable: ${error.message}`);
      }
    }
    const parse = <T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, input: unknown): T => {
      const parsed = schema.safeParse(input);
      if (!parsed.success) throw invalid('The model rule content must match its key');
      return parsed.data;
    };
    let input: unknown;
    if ('prefix' in edit) {
      if (key.kind !== 'order' || key.project !== null || key.work !== null || !['*', 'coordinator'].includes(key.role))
        throw invalid('A prefix edit requires a workspace root');
      input = { ...orderOf(until ? this.effective(latest) : normal), prefix: edit.prefix };
    } else input = edit.content;
    let content: ModelRuleOrder | ModelRulePolicy;
    if (key.kind === 'policy') {
      const policy = parse(modelRulePolicySchema, input);
      content = until ? { ...policyOf(normal), exclude: policy.exclude } : policy;
    } else {
      const order = parse(modelRuleOrderSchema, input);
      const chain = this.chain(key.project);
      if (key.work !== null && !this.inherited(this.policies(key.project)).works.includes(key.work))
        throw invalid(`Unknown work type: ${key.work}`, { works: this.inherited(this.policies(key.project)).works });
      if (key.project !== null && !order.prefix.length) throw invalid('A work row requires an order');
      if (order.preferTo.some(project => key.work === null || key.project === null || !chain.includes(project)))
        throw invalid('Only a specific work row may precede policy from its project or ancestors');
      content = order;
    }
    const state: ModelRuleState = edit.trial ? 'trial' : until ? 'temporary' : 'normal';
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO model_rule_versions
      (kind, project, role, work, target, version, content, state, expires_at, return_version, trial, origin, reason, change_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...keyOf(key), (latest?.version ?? 0) + 1,
      JSON.stringify(content), state, until, until ? normal?.version ?? null : null, edit.trial ? JSON.stringify(edit.trial) : null,
      edit.origin ?? 'user', edit.reason, changeId, this.now);
    const row = this.view(key);
    if (row.activeVersion !== Number(lastInsertRowid)) throw new Error('Inserted model rule did not become active');
    const rejected = row.unavailable.filter(candidate => this.config.agents[candidate.agent]?.enabled !== false);
    if (!restoring && rejected.length) throw invalid('The order includes unavailable launch candidates', rejected);
    return row;
  }

  set(changes: ModelRuleEdit[], changeId: string = randomUUID()) {
    const unique = new Set(changes.map(edit => keyId(edit.key)));
    if (unique.size !== changes.length) throw invalid('A batch may edit each model rule only once');
    const latest = changes.map(edit => this.assertWritable(edit));
    // Register work types and defaults before checking orders in the same atomic batch.
    const rows: ModelRuleView[] = [];
    for (const kind of ['policy', 'order'] as const)
      for (const [index, edit] of changes.entries()) if (edit.key.kind === kind) rows[index] = this.insert(edit, latest[index]!, changeId);
    const hidden = new Map<string, ModelRuleKey>();
    for (const { key } of rows) {
      if (key.kind !== 'order' || key.project === null) continue;
      for (const scope of projectsAbove(this.db, key.project)) {
        for (const row of this.latestIn(scope)) {
          const parent = row.key;
          if (parent.kind === 'order' && (key.role === '*' || parent.role === key.role) &&
              (key.work === null || parent.work === key.work) && coversTarget(key.target, parent.target) && this.effective(row)) {
            hidden.set(keyId(parent), parent);
          }
        }
      }
    }
    return { rows, hidden: [...hidden.values()], changeId };
  }

  restore(input: Pick<ModelRuleEdit, 'key' | 'expectedActiveVersion' | 'expectedVersion' | 'reason' | 'replaceTemporary'> & { to: number },
    changeId: string = randomUUID()) {
    const latest = this.assertWritable(input);
    const from = this.find(input.key, input.to);
    if (!from) throw new Problem(PROBLEM_CODE.notFound, 'Model rule version does not exist');
    const content = from.key.kind === 'order'
      ? { ...orderOf(from), preferTo: from.state === 'normal' ? orderOf(from).preferTo : [] } : policyOf(from);
    return { rows: [this.insert({ ...input, content }, latest, changeId, true)], changeId };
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
export function modelPickInputs({ work, check, exclude, policyCandidates }: ModelPickInputs): ModelPickInputs {
  return { ...(work === undefined ? {} : { work }), ...(check === undefined ? {} : { check }),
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
    .select({ project: null, key: taskKey('coordinator'), requireCandidate: false }).rows;
}
