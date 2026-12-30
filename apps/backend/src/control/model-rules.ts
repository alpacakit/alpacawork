import type { Caller } from '@alpacawork/contract/command-access';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import {
  AgentUnavailable, InvalidAgentSelection, SelectionRequired, aiStackPrefixSchema, checklistNumber, clearedModelOrder, emptyModelOrder,
  modelWorkOrderStages, modelRowRestoration, modelOrderKey, modelRowNameSchema, modelExclusionMatches, restoredModelContent, modelRulesResultSchema, offeredChoices, selectionOffer, sharedWithCoordinator, recommendedModelEdits,
  modelRuleKeySchema, modelRuleOrderSchema, modelRuleRowSchema, modelRuleTrialSchema, placementModelPickSchema,
  type AiRow, type AiStackPrefix, type ModelExclusion, type ModelPickInputs, type ModelRuleEdit, type ModelRuleKey,
  type ModelAvailability, type ModelRuleListInput, type ModelRuleSelector, type ModelRuleSetInput,
  type ModelRuleOrder, type ModelRuleOrigin, type ModelRuleRow, type ModelRuleState,
  type ModelRowKey, type ModelRuleVersion, type ModelRuleView, type ModelWorkKey, type PlacementModelPick, type RequestModelPick, type Selection,
} from '@alpacawork/contract';
import { Problem, PROBLEM_CODE, parseInput, type ProblemReason } from '@alpacawork/core';
import { defaultUiLocale, type UiLocale } from '@alpacawork/core/ui-language';
import { compileProfile, type AgentsSettings } from '../agents-settings.js';
import { recommendedModelRows } from './recommended-model-rows.js';
import { aiLaunchIdentity, completeRootRows, InvalidAiRow, resolveAiRow, sameAiLaunch, type AiPrefixRow } from '../ai-stack.js';
import { globalScope, allCatalogProjects, catalogProjects, catalogView } from './check-catalog-state.js';
import { type CanReadHistory, readStoredChangeReason, recordModelRuleHistory, startChangeOperation, systemChangeReason, validateChangeReason } from './change-history-record.js';
import { taskChecklistEvents } from './checklist-events.js';
import { inProjects, projectChain, projectValues, type Projects } from './task-store.js';
import { aiHolds, checkAiStart, heldAi, type AiHold } from '../runs/ai-holds.js';

type SqlRow = Record<string, SQLOutputValue>;
type SelectedCandidate = RequestModelPick['candidates'][number];
type Rejection = RequestModelPick['excluded'][number];
type Source = Pick<Exclude<SelectedCandidate, { source: 'selected' }>, 'source' | 'project' | 'version' | 'named'>;
type Candidate = { row: AiRow; source: Source; rank: number; beforeOverlay?: Source };
type StoredPlacementPick = Pick<PlacementModelPick, 'input' | 'profile' | 'userNamed'> & { prefix: AiStackPrefix | null };
type Filter = { scope: Rejection['excludedBy']['source']; rules: ModelExclusion[] };

const nullableText = (value: SQLOutputValue | undefined) => value === null ? null : String(value);
const invalid = (message: string, detail?: unknown, reason: ProblemReason = { kind: 'model_rule_invalid' }) =>
  new Problem(PROBLEM_CODE.invalidInput, message, detail, { reason });
const keyOf = (key: ModelRuleKey): SQLInputValue[] => [
  key.kind, key.project, key.kind === 'order' && key.coordinator ? 1 : 0, key.work,
  key.kind === 'order' && key.target ? JSON.stringify(key.target) : null,
];
const readKey = (row: SqlRow): ModelRuleKey => modelRuleKeySchema.parse(row.kind === 'row'
  ? { kind: row.kind, project: row.project, work: row.work }
  : modelOrderKey(nullableText(row.project), nullableText(row.work),
    row.target === null ? null : JSON.parse(String(row.target)), row.coordinator === 1));
const keyId = (key: ModelRuleKey) => JSON.stringify(keyOf(key));
const versionColumns = `id, kind, project, coordinator, work, target, version, content, state, expires_at,
  return_version, trial, origin, change_id, created_at`;
const keyWhere = `kind=? AND coalesce(project, '')=coalesce(?, '') AND coordinator=?
  AND coalesce(work, '')=coalesce(?, '') AND coalesce(target, '')=coalesce(?, '')`;
export const modelRootKey = (coordinator = false) => modelOrderKey(null, null, null, coordinator);
const orderOf = (version: ModelRuleVersion | null): ModelRuleOrder => version ? modelRuleOrderSchema.parse(version.content) : emptyModelOrder;
const rowOf = (version: Pick<ModelRuleVersion, 'content'>): ModelRuleRow => modelRuleRowSchema.parse(version.content);
/** A work row's name after its parent's, as it is chosen by. `definition` reads the latest version of a row. */
function rowPath(row: Pick<ModelRuleVersion, 'content'>, definition: (work: string) => ModelRuleVersion | null): string {
  const { name, parent } = rowOf(row);
  const ancestor = parent ? definition(parent) : null;
  return ancestor ? `${rowOf(ancestor).name}/${name}` : name;
}
/** What the change history calls a rule: a row by its path, an order by its work row, folder and check. */
export function modelRuleTitle(key: ModelRuleKey, saved: Pick<ModelRuleVersion, 'content'> | null,
  definition: (work: string) => ModelRuleVersion | null): string {
  if (key.kind === 'row') return rowPath(saved!, definition);
  return [key.work ? rowPath(definition(key.work)!, definition) : key.coordinator ? 'Coordinator' : 'Default', key.target?.folder,
    key.target?.kind === 'check' && key.target.check].filter(Boolean).join(' · ');
}
const explicitRows = (prefix: AiStackPrefix): AiPrefixRow[] => prefix.filter(row => row !== 'stop');
/** The order's AIs as this reader takes them: the coordinator shares the Default order, apart from its effort. */
function prefixOf(version: ModelRuleVersion | null, coordinator: boolean): AiStackPrefix {
  const { prefix } = orderOf(version);
  if (!coordinator || version?.key.kind !== 'order' || version.key.coordinator) return prefix;
  return prefix.map(row => row === 'stop' || !row.values ? row : { ...row, values: sharedWithCoordinator(row.values) });
}
const taskKey = (coordinator = false): ModelWorkKey => ({ coordinator, work: null, target: null });
export const coordinatorModelScope = () => ({ project: null, key: taskKey(true) });
const candidatesOf = (scope: ModelPickInputs, key: ModelWorkKey, project: string | null) =>
  (scope.policyCandidates ?? []).filter(entry => entry.project === project && isDeepStrictEqual(entry.key, key));

export function nextModelWorkNumber(db: DatabaseSync): number {
  const row = db.prepare(`SELECT coalesce(max(CAST(substr(work, 2) AS INTEGER)), 0)+1 AS id
    FROM model_rule_versions WHERE kind='row'`).get()!;
  return Number(row.id);
}

function decodeVersion(row: SqlRow): ModelRuleVersion {
  const key = readKey(row);
  const schema = key.kind === 'order' ? modelRuleOrderSchema : modelRuleRowSchema;
  return {
    id: Number(row.id), key, version: Number(row.version), content: schema.parse(JSON.parse(String(row.content))),
    state: row.state as ModelRuleState, expiresAt: nullableText(row.expires_at),
    returnVersion: row.return_version === null ? null : Number(row.return_version),
    trial: row.trial === null ? null : modelRuleTrialSchema.parse(JSON.parse(String(row.trial))),
    origin: row.origin as ModelRuleOrigin, changeId: String(row.change_id), createdAt: String(row.created_at),
  };
}

/** One version of a rule, the latest unless another is named. */
function findModelVersion(db: DatabaseSync, key: ModelRuleKey, version?: number): ModelRuleVersion | null {
  const row = version === undefined
    ? db.prepare(`SELECT ${versionColumns} FROM model_rule_versions WHERE ${keyWhere} ORDER BY version DESC LIMIT 1`).get(...keyOf(key))
    : db.prepare(`SELECT ${versionColumns} FROM model_rule_versions WHERE ${keyWhere} AND version=?`).get(...keyOf(key), version);
  return row ? decodeVersion(row) : null;
}

/**
 * Every saved version of the rules of these projects, oldest first. A rule for a check of a project outside them is
 * left out.
 */
export const readModelVersions = (db: DatabaseSync, projects: Projects) =>
  db.prepare(`SELECT ${versionColumns} FROM model_rule_versions WHERE ${inProjects('project')}
    AND (target->>'$.kind' IS NOT 'check' OR ${inProjects("target->>'$.project'")}) ORDER BY id`)
    .all(...projectValues(projects), ...projectValues(projects)).map(decodeVersion);

/** The lasting version a rule stands at, given its latest one; `versionOf` reads another version of the same rule. */
export function normalModelVersion(latest: ModelRuleVersion | null, versionOf: (version: number) => ModelRuleVersion | null) {
  if (!latest || latest.state === 'normal') return latest && 'cleared' in latest.content ? null : latest;
  return latest.returnVersion === null ? null : versionOf(latest.returnVersion);
}

/** The version of a rule in effect at `at`: a temporary or trial one until it expires, else the lasting one. */
export function activeModelVersion(latest: ModelRuleVersion | null, at: string, versionOf: (version: number) => ModelRuleVersion | null) {
  return latest?.expiresAt && latest.createdAt <= at && latest.expiresAt > at ? latest : normalModelVersion(latest, versionOf);
}

/**
 * The edit that puts a rule back to what lasted at one of its versions (null: before it was first saved), with the
 * versions it goes from and to, null where the rule sets nothing. A temporary version is never put back: what it returns
 * to is. Null when the rule already stands there.
 */
export function modelRuleRestoration(db: DatabaseSync, key: ModelRuleKey, versionId: number | null, now = new Date().toISOString()) {
  const versionOf = (version: number) => findModelVersion(db, key, version);
  const saved = (version: ModelRuleVersion | null) => version && !(key.kind === 'row' && rowOf(version).deleted) ? version : null;
  const latest = findModelVersion(db, key)!;
  const active = activeModelVersion(latest, now, versionOf);
  const from = saved(active);
  const row = versionId === null ? null : db.prepare(`SELECT ${versionColumns} FROM model_rule_versions WHERE id=?`).get(versionId)!;
  const to = saved(normalModelVersion(row && decodeVersion(row), versionOf));
  if ((!from || from.state === 'normal') && isDeepStrictEqual(from?.content, to?.content)) return null;
  const root = key.project === null && !key.work;
  const stamp = { key, expectedVersion: latest.version, expectedActiveVersion: active?.id ?? null,
    ...(active && active.state !== 'normal' && { replaceTemporary: true }) };
  const edit: ModelRuleEdit = to ? { ...stamp, to: to.version }
    : { ...stamp, content: key.kind === 'row' ? { ...rowOf(latest), deleted: true } : root ? emptyModelOrder : clearedModelOrder };
  return { edit, from: from?.id ?? null, to: to?.id ?? null };
}

/**
 * The rule in effect at `at` for one work and target: the first version in effect along `projects` (a `projectChain`).
 * `rule` reads one place's latest version at that time and its other versions; `searched` is told what each place stands at.
 */
export function firstActiveModelVersion(projects: readonly (string | null)[], at: string,
  rule: (project: string | null) => { latest: ModelRuleVersion | null; versionOf: (version: number) => ModelRuleVersion | null },
  searched?: (latest: ModelRuleVersion | null, active: ModelRuleVersion | null) => void): ModelRuleVersion | null {
  for (const project of projects) {
    const { latest, versionOf } = rule(project);
    const active = activeModelVersion(latest, at, versionOf);
    searched?.(latest, active);
    if (active) return active;
  }
  return null;
}

function expectedSelectionError(error: unknown): error is Error {
  return error instanceof InvalidAiRow || error instanceof AgentUnavailable ||
    error instanceof InvalidAgentSelection || error instanceof SelectionRequired;
}

function candidateSource(source: Source['source'], version?: ModelRuleVersion | null, named = false, project: string | null = null): Source {
  return { source, version: version?.id ?? null, project: project ?? version?.key.project ?? null, named };
}

function rejectCandidate(candidate: Pick<Candidate, 'source' | 'rank'>, agent: string, reason: string,
  excludedBy: Rejection['excludedBy']): Rejection {
  return { agent, source: candidate.source.source, rank: candidate.rank, reason, excludedBy };
}

function rejection(config: AgentsSettings, candidate: Candidate, filters: readonly Filter[]): Rejection | undefined {
  const { row } = candidate;
  const effective = aiLaunchIdentity(config, row);
  for (const filter of filters) {
    const index = filter.rules.findIndex(rule => modelExclusionMatches(rule, effective.agent, effective.effective));
    if (index >= 0) return rejectCandidate(candidate, row.agent, `Excluded by ${filter.scope} rule ${index + 1}`,
      { source: filter.scope, index, version: null });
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
  workSelector?: string;
  selectedNamed?: boolean;
  userNamed?: boolean;
  automation?: boolean;
  requireCandidate?: boolean;
  preparingPlacement?: boolean;
};

type OrderKey = Extract<ModelRuleKey, { kind: 'order' }>;
type RuleWrite = { changeId?: string; actor?: unknown; caller: Caller };
type RuleBatchWrite = (RuleWrite & { reason?: string; systemReason?: never })
  | { changeId?: string; actor: { kind: 'system' }; caller?: never; reason?: never; systemReason: ReturnType<typeof systemChangeReason> };
type RulePatch = Partial<ModelRuleOrder>;
type RuleEdit = ModelRuleEdit | (Omit<Extract<ModelRuleEdit, { to: number }>, 'to'> & { patch: RulePatch });
type ViewCache = {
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
      chain = projectChain(this.db, project);
      this.ancestry.set(project, chain);
    }
    return chain;
  }

  private find(key: ModelRuleKey, version?: number): ModelRuleVersion | null {
    return findModelVersion(this.db, key, version);
  }

  private effective(latest: ModelRuleVersion | null, at = this.now) {
    return activeModelVersion(latest, at, version => this.find(latest!.key, version));
  }

  private latestIn(project: string | null): ModelRuleVersion[] {
    const rows = this.db.prepare(`SELECT ${versionColumns} FROM model_rule_versions r
      WHERE r.project IS ? AND r.id = (SELECT newer.id FROM model_rule_versions newer
        WHERE newer.kind=r.kind AND coalesce(newer.project,'')=coalesce(r.project,'') AND newer.coordinator=r.coordinator
          AND coalesce(newer.work,'')=coalesce(r.work,'') AND coalesce(newer.target,'')=coalesce(r.target,'')
        ORDER BY newer.version DESC LIMIT 1)`).all(project);
    return rows.map(decodeVersion);
  }

  private nextWork() {
    return `W${nextModelWorkNumber(this.db)}`;
  }

  private definition(work: string): ModelRuleVersion | null {
    const row = this.db.prepare(`SELECT ${versionColumns} FROM model_rule_versions
      WHERE kind='row' AND work=? ORDER BY version DESC LIMIT 1`).get(work);
    return row ? decodeVersion(row) : null;
  }

  private visibleDefinitions(project: string | null) {
    return this.chain(project).flatMap(scope => this.latestIn(scope)).filter(row => row.key.kind === 'row');
  }

  private path(row: ModelRuleVersion): string {
    return rowPath(row, work => this.definition(work));
  }

  private resolveWork(project: string | null, work: string, options: { deleted?: boolean; optional?: boolean } = {}) {
    const byId = /^W\d+$/.test(work);
    const row = byId ? this.definition(work)
      : this.visibleDefinitions(project).find(row => !rowOf(row).deleted && this.path(row) === work);
    if (row && this.chain(project).includes(row.key.project) && (options.deleted || !rowOf(row).deleted)) return row;
    if (!options.optional || byId) throw invalid(`Unknown work row: ${work}`, {
      works: this.visibleDefinitions(project).filter(row => !rowOf(row).deleted).map(row => ({ id: row.key.work, name: this.path(row), description: rowOf(row).description })),
    });
  }

  private checklistSelection(task: string, item: string) {
    const added = taskChecklistEvents(this.db, task, checklistNumber(item)).find(event => event.kind === 'added');
    const source = added?.detail.source?.kind === 'catalog' ? added.detail.source : undefined;
    const definition = source && this.db.prepare(`SELECT json_extract(definition, '$.path') AS path FROM check_catalog_events c
      LEFT JOIN tasks p ON p.id=c.project_task_id
      WHERE c.entry=? AND p.external_id IS ? AND c.seq<=?
        AND c.kind IN ('added','promoted','changed') ORDER BY c.seq DESC LIMIT 1`).get(source.check, source.project, source.revision);
    const path = added?.detail.path ?? definition?.path;
    return { source, folder: typeof path === 'string' && path ? path : null };
  }

  keyFor(task: string | undefined, project: string | null, input: ModelPickInputs & { review?: readonly string[] },
    standing?: Pick<PlacementModelPick, 'key'>): ModelWorkKey {
    const inherited = input.work === undefined && input.item === undefined ? standing?.key : undefined;
    const { work = inherited?.work ?? undefined, item, review } = input;
    if (item !== undefined && work === undefined) throw invalid('--item requires --work');
    const key = inherited ?? { ...taskKey(), work: work === undefined ? null : this.resolveWork(project, work)!.key.work! };
    if (inherited?.work) this.resolveWork(project, inherited.work);
    let target = key.target;
    if (item !== undefined) {
      if (task === undefined) throw invalid('--item requires --task');
      const { source, folder } = this.checklistSelection(task, item);
      if (!source) throw invalid(`Checklist item ${item} has no reusable check`, { item });
      if (!folder) throw invalid(`Checklist item ${item} has no folder`, { item });
      target = { kind: 'check', project: source.project, check: source.check, folder };
    }
    if (target && review?.length && (!task || review.some(check => this.checklistSelection(task, check).folder !== target?.folder)))
      target = null;
    return { ...key, target };
  }

  private rowWriteKey(row: Pick<ModelRuleVersion, 'key' | 'content'>, scope: string | null) {
    const key = row.key;
    if (key.kind !== 'row') throw new Error('A model row definition was required');
    if (key.project !== scope) throw invalid('Edit this row definition in its own scope', { key });
    return key;
  }

  commandKey({ key, root, project, role, work, folder, check }: ModelRuleSelector,
    action: 'get' | 'set' | 'restore' | 'delete' = 'get', definition?: Pick<ModelRuleVersion, 'key' | 'content'>): ModelRuleKey {
    if (key) {
      if ([root, project, role, work, folder, check].some(value => value !== undefined))
        throw invalid('Use --key on its own to identify a model rule');
      return key;
    }
    const scope = project ?? null;
    if (role && (!root || project)) throw invalid('Use --root for the workspace coordinator');
    if (root && (work !== undefined || folder || check)) throw invalid('Use --root without a work row or check');
    if (!root && work === undefined) throw invalid('Use --root, --work or --key to identify a rule');
    if (folder && check) throw invalid('Choose one of --folder and --check');
    const row = definition ?? (work === undefined ? null : this.resolveWork(scope, work, { deleted: action !== 'set' }));
    if (row && (action === 'delete' || rowOf(row).deleted)) {
      if (folder || check) throw invalid('A row definition has no check or folder');
      return action === 'get' ? row.key : this.rowWriteKey(row, scope);
    }
    let target: OrderKey['target'] = folder ? { kind: 'folder', folder } : null;
    if (check) {
      const definition = catalogView(this.db, scope ? catalogProjects(this.db, scope) : [globalScope]).registrations.get(check);
      if (!definition) throw invalid(`Catalog check ${check} is not visible in the project`, { project, check });
      target = { kind: 'check', check: definition.id, project: definition.project, folder: definition.path };
    }
    return parseInput(modelRuleKeySchema, modelOrderKey(scope, row?.key.work ?? null, target, role === 'coordinator'));
  }

  private stamp(key: ModelRuleKey, expectedVersion?: number, expectedActiveVersion?: number | null) {
    if (expectedVersion === undefined) throw invalid('Pass --expected-version to save a model rule');
    return { expectedVersion, expectedActiveVersion: expectedActiveVersion === undefined
      ? this.effective(this.find(key))?.id ?? null : expectedActiveVersion };
  }

  commandEdits(input: ModelRuleSetInput): RuleEdit[] {
    const { changes, content, aiStack, preferTo, description, rename,
      expectedVersion, expectedActiveVersion, until, trial, replaceTemporary, origin } = input;
    if (changes) {
      if (Object.entries(input).some(([key, value]) => key !== 'changes' && key !== 'reason' && value !== undefined))
        throw invalid('Pass a model rule batch on its own');
      return changes;
    }
    const { root, key, project, role, work, folder, check } = input;
    const selector = { root, key, project, role, work, folder, check };
    const scope = project ?? null;
    const orderOptions = aiStack !== undefined || preferTo !== undefined ||
      until !== undefined || trial !== undefined || replaceTemporary !== undefined;
    if (content !== undefined && (aiStack !== undefined || preferTo !== undefined))
      throw invalid('Use --content or individual content options');
    const row = work === undefined ? null : this.resolveWork(scope, work, { optional: true });
    const edits: RuleEdit[] = [];
    let orderKey: ModelRuleKey | undefined;
    if (row && (rename !== undefined || description !== undefined)) {
      if (root || key || role || folder || check) throw invalid('Edit a row definition without a check or another selector');
      if (orderOptions || content !== undefined) throw invalid('Edit the row definition and its order in separate commands');
      const rowKey = this.rowWriteKey(row, scope);
      const previous = rowOf(row);
      edits.push({ key: rowKey, content: { ...previous, name: rename ?? previous.name,
        description: description ?? previous.description }, ...this.stamp(rowKey, expectedVersion),
        ...(origin && { origin }) });
    } else if (!row && work !== undefined) {
      if (root || key || role || rename !== undefined) throw invalid('Use the new row name in --work');
      if (expectedVersion !== 0) this.resolveWork(scope, work);
      const path = work.split('/');
      const name = parseInput(modelRowNameSchema, path.pop()!);
      const parent = path.length ? this.resolveWork(scope, path.join('/'))!.key.work! : null;
      const rowKey: ModelRowKey = { kind: 'row', project: scope, work: this.nextWork() };
      const definition = { name, description: description ?? '', parent, deleted: false };
      edits.push({ key: rowKey, content: definition, ...this.stamp(rowKey, expectedVersion),
        ...(origin && { origin }) });
      orderKey = this.commandKey(selector, 'set', { key: rowKey, content: definition });
    } else if (description !== undefined || rename !== undefined) throw invalid('Use --work to edit a row definition');
    if (orderOptions || content !== undefined) {
      const order = orderKey ?? this.commandKey(selector, 'set', row ?? undefined);
      const edit = { key: order, ...this.stamp(order, expectedVersion, expectedActiveVersion), until, trial, replaceTemporary, origin };
      if (content !== undefined) edits.push({ ...edit, content });
      else edits.push({ ...edit, patch: Object.fromEntries(Object.entries({ prefix: aiStack, preferTo })
        .filter(([, value]) => value !== undefined)) });
    }
    if (!edits.length) throw invalid('Pass a row definition or order to save');
    return edits;
  }

  private findStage(key: OrderKey, expired: { expired: ModelRuleVersion; active: ModelRuleVersion | null }[]) {
    return firstActiveModelVersion(this.chain(key.project), this.now, project => {
      const latest = this.find({ ...key, project });
      return { latest, versionOf: version => this.find(latest!.key, version) };
    }, (latest, active) => {
      if (latest?.expiresAt && latest.expiresAt <= this.now) expired.push({ expired: latest, active });
    });
  }

  select(input: SolveInput) {
    return this.solve(input);
  }

  private solve({ project, key, input = {}, prefix, placement, selected, requestSelected, workSelector, selectedNamed, userNamed = false, automation = false,
    requireCandidate = true, preparingPlacement = false }: SolveInput, focus?: ModelRuleVersion, target: OrderKey['target'] = key.target,
    includeDeleted = false) {
    const { coordinator } = key;
    const placing = placement && !('provenance' in placement) ? placement : undefined;
    const expired: { expired: ModelRuleVersion; active: ModelRuleVersion | null }[] = [];
    const find = (key: OrderKey | undefined) => key ? this.findStage(key, expired) : null;
    const selectedRow = key.work ? this.definition(key.work) : null;
    if (key.work && !focus) this.resolveWork(project, key.work, { deleted: includeDeleted });
    const parent = selectedRow ? rowOf(selectedRow).parent : null;
    const focusKey = focus?.key.kind === 'order' ? focus.key : null;
    const rootFocus = focusKey !== null && focusKey.work === null;
    const hierarchy = modelWorkOrderStages(coordinator ? null : project, key.work, target, parent);
    const stageKey = (kind: (typeof hierarchy)[number]['kind']) => hierarchy.find(stage => stage.kind === kind)?.key;
    const work = focus ? rootFocus ? null : focus : find(stageKey('work'));
    const root = focus && rootFocus && !focusKey.coordinator ? focus : find(stageKey('default'));
    const beforeParent = focus ? [work] : hierarchy.flatMap(stage =>
      stage.kind === 'work' ? [work] : stage.kind === 'check' ? [find(stage.key)] : []);
    const rootStages = [
      ...(coordinator ? [rootFocus ? focus! : find(modelRootKey(true))] : []), root,
    ];
    const requestPolicies = candidatesOf(input, key, project), placementPolicies = candidatesOf(placing?.input ?? {}, key, project);
    const chain = this.chain(project);
    for (const candidate of [...input.policyCandidates ?? [], ...placementPolicies]) {
      if (!chain.includes(candidate.source) || candidate.project !== project)
        throw invalid('A policy candidate must come from the global policy, the task project or an ancestor, and name its scope', { candidate });
    }
    if (!preparingPlacement && requestPolicies.length !== (input.policyCandidates?.length ?? 0))
      throw invalid('The policy candidate scope must match the request work key', { project, key });
    const policies = [...requestPolicies, ...placementPolicies];
    const preferWork = policies.length > 0 && policies.every(({ source }) => source !== null && orderOf(work).preferTo.includes(source));
    type Stage = { prefix: AiStackPrefix; source: Source; root?: boolean };
    const orderStages = (versions: (ModelRuleVersion | null)[], kind: 'work' | 'root' | 'preferred_work'): Stage[] =>
      versions.flatMap(version => version
        ? [{ prefix: prefixOf(version, coordinator), source: candidateSource(kind, version), root: kind === 'root' }] : []);
    const specific = orderStages(beforeParent, preferWork ? 'preferred_work' : 'work');
    const parentStage = focus ? null : find(stageKey('parent'));
    const defaults = [...specific.flatMap(row => explicitRows(row.prefix)),
      ...explicitRows(orderOf(parentStage).prefix), ...rootStages.flatMap(row => explicitRows(prefixOf(row, coordinator)))];
    const policyStages = [
      ...requestPolicies.map(p => ({ prefix: p.prefix, source: candidateSource('request_policy', null, false, p.source) })),
      ...placementPolicies.map(p => ({ prefix: p.prefix, source: candidateSource('placement_policy', null, false, p.source) })),
    ];
    const roots = orderStages(rootStages, 'root');
    const stages: Stage[] = [
      { prefix: prefix ?? [], source: candidateSource('request', null, userNamed || automation) },
      { prefix: placement?.prefix ?? (placing?.profile ? [{ agent: placing.profile }] : []),
        source: candidateSource('placement', null, placing?.userNamed) },
      ...preferWork ? specific : [], ...policyStages, ...preferWork ? [] : specific,
      ...orderStages([parentStage], 'work'),
      ...!focus || rootFocus ? roots : [],
    ];
    const filters: Filter[] = [{ scope: 'request', rules: input.exclude ?? [] }, { scope: 'placement', rules: placing?.input.exclude ?? [] }];
    const excluded: Rejection[] = [], accepted: Candidate[] = [];
    const overlay = selected && Object.keys(selected).length ? selected : undefined;
    const resolve = (row: AiPrefixRow, source: Source, rank: number, lookup: readonly AiPrefixRow[]) => {
      try { return resolveAiRow(this.config, row, { rows: lookup, coordinator }); }
      catch (error) {
        if (!expectedSelectionError(error)) throw error;
        if (source.named) throw this.invalidLaunch(row.agent, error);
        excluded.push(rejectCandidate({ source, rank }, row.agent, error.message,
          { source: 'unavailable', index: null, version: source.version }));
      }
    };
    const applySelection = (candidate: Candidate, values: Selection): Candidate => {
      const { row, source } = candidate;
      const changingModel = values.model !== undefined && values.model !== row.values.model;
      let resolved: AiRow;
      try {
        resolved = resolveAiRow(this.config, { ...row, values: changingModel ? values : { ...row.values, ...values } },
          { rows: defaults, coordinator });
      } catch (error) {
        if (!expectedSelectionError(error)) throw error;
        throw this.invalidLaunch(row.agent, error);
      }
      return { ...candidate, row: resolved, source: { ...source, named: source.named || (selectedNamed ?? userNamed) }, beforeOverlay: source };
    };
    const consider = (row: AiRow, source: Source, rank: number) => {
      const base = { row, source, rank };
      const candidate = overlay && prefix?.length && source.source === 'request' && rank === 0 ? applySelection(base, overlay) : base;
      const removed = rejection(this.config, candidate, filters);
      if (removed) excluded.push(removed);
      else accepted.push(candidate);
    };
    const explicit: AiRow[] = [];
    const completion = (): Stage => ({
      prefix: completeRootRows(this.config, explicit).slice(explicit.length),
      source: candidateSource('completion', rootStages.at(-1)),
    });
    const traversal = function* () {
      yield* stages;
      // A Default that names its agents runs on those alone; one that names none runs on the enabled agents.
      if ((!focus || rootFocus) && !orderOf(root).prefix.length) yield completion();
    };
    stagesLoop: for (const entry of traversal()) {
      const { source } = entry;
      const lookup = entry.root ? explicitRows(entry.prefix) : source.source === 'completion' ? [] : defaults;
      for (const [rank, row] of entry.prefix.entries()) {
        if (row === 'stop') break stagesLoop;
        const resolved = resolve(row, source, rank, lookup);
        if (resolved) {
          if (entry.root) explicit.push(resolved);
          consider(resolved, source, rank);
        }
      }
    }
    const leading = accepted[0];
    if (!leading && requireCandidate) throw invalid('No model candidates remain', { project, key, excluded });
    if (leading && overlay && !prefix?.length) {
      const candidate = applySelection(leading, overlay);
      const removed = rejection(this.config, candidate, filters);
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
      project, key, workVersion: beforeParent.find(version => version !== null)?.id ?? parentStage?.id ?? null,
      rootVersion: (coordinator ? rootStages[0] : root)?.id ?? null,
      candidates, excluded, selected: selected ?? null,
      summary: '', inputs: { request: input, requestSelected: requestSelected ?? null, userNamed, automation,
        ...(workSelector !== undefined && workSelector !== input.work ? { workSelector } : {}),
        placement: placing ? { ...placing, input: { ...placing.input, policyCandidates: placementPolicies } } : placement ?? null },
    };
    const first = candidates[0];
    const appliedVersion = first?.source === 'selected' ? first.beforeOverlay.version : first?.version;
    const chosen = appliedVersion == null ? null : this.byId(appliedVersion);
    record.summary = this.summary(record, chosen, expired);
    return { rows, record, summary: record.summary };
  }

  private byId(id: number) {
    const row = this.db.prepare(`SELECT ${versionColumns} FROM model_rule_versions WHERE id=?`).get(id);
    return row ? decodeVersion(row) : null;
  }

  private summary(record: RequestModelPick, chosen: ModelRuleVersion | null,
    expired: { expired: ModelRuleVersion; active: ModelRuleVersion | null }[]) {
    const label = (row: SelectedCandidate) => [row.agent, row.effective.model, row.effective.effort].filter(Boolean).join(' ');
    const [first, ...following] = record.candidates;
    const key = record.key;
    const title = `${key.coordinator ? 'Coordinator' : key.work ?? 'Default'}${key.target ? ' × ' + key.target.check : ''}`;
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
    const row = rule ? ` · ${rule.project ?? 'workspace'}/${rule.coordinator ? 'coordinator' : rule.work ?? 'default'}${rule.target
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
    const choices = setting && setting.enabled !== false ? offeredChoices(selectionOffer(compileProfile(this.config, agent))) : [];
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
    return invalid(error.message, { ...detail, ...this.launchChoices(agent) },
      error instanceof Problem ? error.reason : undefined);
  }

  private ruleSelection(version: ModelRuleVersion) {
    if (version.key.kind !== 'order') return null;
    const { project, coordinator, work, target } = version.key;
    const parent = work ? this.definition(work) : null;
    if (parent && rowOf(parent).deleted) return null;
    return this.solve({ project, key: { coordinator, work, target: target?.kind === 'check' ? target : null },
      requireCandidate: false }, version, target);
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

  private editView(latest: ModelRuleVersion): ModelRuleView {
    const active = this.effective(latest);
    return { key: latest.key, latest, active, latestVersion: latest.version, activeVersion: active?.id ?? null,
      expiry: null, unavailable: [], reviewTarget: false };
  }

  view(key: ModelRuleKey): ModelRuleView {
    return this.rowView(key, this.find(key)).view;
  }

  private rowView(key: ModelRuleKey, latest: ModelRuleVersion | null, cache?: ViewCache, historical?: ModelRuleVersion) {
    const active = this.effective(latest);
    const checked = historical ?? active;
    const selection = checked && this.ruleSelection(checked);
    const expiry = latest?.expiresAt ? latest.expiresAt <= this.now ? 'expired' : this.ending(latest) ? 'ending' : 'active' : null;
    const unavailable = selection ? this.rejectedRows(selection.record).filter(row => row.source !== 'completion' && row.excludedBy.version === checked?.id)
      .map(({ agent, reason }) => ({ agent, reason })) : [];
    const view: ModelRuleView = { key, latestVersion: latest?.version ?? 0, activeVersion: active?.id ?? null, latest, active, expiry,
      unavailable, reviewTarget: this.targetNeedsReview(key, cache) };
    return { view, selection };
  }

  private availability(result: ReturnType<ModelRules['select']>, path: string, holds: readonly AiHold[]): ModelAvailability {
    const { rows, record } = result;
    const role = record.key.coordinator ? 'coordinator' : 'owner';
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
      ? this.select({ project: null, key: taskKey(key.coordinator), requireCandidate: false })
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
      const versionReason = this.db.prepare('SELECT reason FROM model_rule_versions WHERE id=?').get(snapshot.id);
      if (typeof versionReason?.reason !== 'string') throw new Error('Missing model rule history');
      const source = snapshot.origin === 'automatic' ? 'system' as const : 'user' as const;
      return { ...snapshot, reason: { status: 'recorded' as const, source, text: versionReason.reason } };
    };
    const versions = (key: ModelRuleKey) => this.db.prepare(
      `SELECT ${versionColumns} FROM model_rule_versions WHERE ${keyWhere} ORDER BY version DESC`,
    ).all(...keyOf(key)).map(row => detail(decodeVersion(row)));
    const latest = this.find(key);
    const earlier = number === undefined ? undefined : this.find(key, number);
    if (earlier === null) throw new Problem(PROBLEM_CODE.notFound, 'Model rule version does not exist', undefined,
      { reason: { kind: 'model_rule_version_does_not_exist' } });
    const holds = aiHolds(this.db, Date.parse(this.now));
    const definition = key.kind === 'order' && key.work ? this.definition(key.work) : key.kind === 'row' ? latest : null;
    if (key.work && (!definition || !this.chain(key.project).includes(definition.key.project)))
      throw new Problem(PROBLEM_CODE.notFound, 'Work row does not exist', undefined,
        { reason: { kind: 'work_row_does_not_exist' } });
    return {
      rows: [this.inspect(this.rowView(key, latest, undefined, earlier), path, holds)],
      ...(earlier && { version: detail(earlier) }),
      ...(history && { history: versions(key) }),
      ...(definition && { definition: this.inspect(this.rowView(definition.key, definition), path, holds),
        ...(history && { definitionHistory: versions(definition.key) }) }),
    };
  }

  list({ project, work, deleted, text, available, editor }: ModelRuleListInput, canRead: (key: ModelRuleKey) => boolean,
    locale: UiLocale = defaultUiLocale, path = process.env.PATH ?? '') {
    if (project !== undefined) catalogProjects(this.db, project);
    const scopes = project ? this.chain(project) : editor ? [null] : allCatalogProjects(this.db).map(scope => scope.id);
    const cache: ViewCache = { catalogs: new Map() };
    const holds = aiHolds(this.db, Date.parse(this.now));
    const query = text?.toLowerCase();
    const selected = work === undefined ? null : this.resolveWork(project ?? null, work, { deleted })!.key.work;
    const versions = scopes.flatMap(scope => this.latestIn(scope)).filter(({ key }) => canRead(key));
    const definitions = new Map(versions.filter(row => row.key.kind === 'row').map(row => [row.key.work, row]));
    const rows = versions.filter(row => {
      const { key } = row;
      if (selected && key.work !== selected) return false;
      const definition = key.work ? definitions.get(key.work) : undefined;
      if (key.work && !definition) return false;
      if (deleted) return key.kind === 'row' && rowOf(row).deleted;
      return !definition || !rowOf(definition).deleted;
    }).map(row => this.rowView(row.key, row, cache))
      .filter(row => query === undefined || this.searchTerms(row).some(term => term.toLowerCase().includes(query)))
      .map(row => this.inspect(row, path, holds))
      .filter(row => !available || row.availability?.first);
    if (!editor) return { rows };
    const scope = project ?? null;
    const nextWork = this.nextWork();
    if (deleted && selected) {
      const live = this.editorVersions(canRead);
      const root = definitions.get(selected);
      const restoration = root && rowOf(root).deleted
        ? modelRowRestoration(root, live, (key, version) => this.find(key, version), (version, at) => this.effective(version, at))
          .map(({ after, before }) => ({ base: this.editView(after), version: before }))
        : [];
      return { rows, editor: { nextWork, targets: [], previews: [], restoration } };
    }
    const catalog = catalogView(this.db, scope ? catalogProjects(this.db, scope) : [globalScope]);
    const targets = [
      ...[...catalog.folders.keys()].map(folder => ({ target: { kind: 'folder' as const, folder }, text: folder })),
      ...catalog.checks.map(check => ({ target: { kind: 'check' as const, folder: check.path, project: check.project, check: check.id }, text: check.text })),
    ];
    const keys: OrderKey[] = [modelOrderKey(scope), scope ? modelOrderKey(null) : modelRootKey(true)];
    for (const { key } of rows) {
      if (key.kind === 'row') {
        if (!rowOf(definitions.get(key.work)!).deleted) keys.push(modelOrderKey(scope, key.work));
      } else if (key.target) keys.push({ ...key, project: scope });
    }
    const previews = [...new Map(keys.map(key => [keyId(key), key])).values()].map(key => {
      const result = this.solve({ project: key.project, key: { ...taskKey(key.coordinator), work: key.work },
        requireCandidate: false }, undefined, key.target);
      return { key, first: this.availability(result, path, holds).first };
    });
    // A deleted row's own order survives and becomes effective again when the row is restored.
    const retained = deleted ? [] : versions.filter((version): version is ModelRuleVersion & { key: OrderKey } => {
      const { key } = version;
      if (key.kind !== 'order' || !key.work || key.target) return false;
      const definition = definitions.get(key.work);
      return !!definition && rowOf(definition).deleted && definition.key.project === key.project;
    });
    const retainedPreviews = retained.map(({ key }) => {
      const result = this.solve({ project: key.project, key: { ...taskKey(), work: key.work }, requireCandidate: false },
        undefined, null, true);
      return { key, first: this.availability(result, path, holds).first };
    });
    const related = deleted ? [] : this.editorVersions(canRead)
      .filter(version => !scopes.includes(version.key.project))
      .map(version => this.editView(version));
    return { rows, editor: { nextWork, targets, previews: [...previews, ...retainedPreviews],
      related: [...related, ...retained.map(version => this.editView(version))],
      ...(scope === null && !deleted && { recommended: recommendedModelRows(this.config, locale) }) } };
  }

  private editorVersions(canRead: (key: ModelRuleKey) => boolean) {
    return allCatalogProjects(this.db, { includeInactive: true }).flatMap(({ id }) => this.latestIn(id)).filter(({ key }) => canRead(key));
  }

  private searchTerms({ view, selection }: ReturnType<ModelRules['rowView']>): string[] {
    const version = view.active ?? view.latest;
    if (!version) return [];
    const { key } = view;
    const definition = key.work ? this.definition(key.work) : null;
    const terms = definition ? [key.work!, this.path(definition), rowOf(definition).description] : [];
    if (key.kind === 'row') return terms;
    terms.push(key.target?.folder ?? '', key.target?.kind === 'check' ? key.target.check : '');
    for (const row of explicitRows(orderOf(version).prefix)) terms.push(row.agent, row.values?.model ?? '');
    for (const row of selection?.record.candidates ?? []) terms.push(row.agent, row.effective.model ?? '');
    return terms;
  }

  preview(input: SolveInput, path = process.env.PATH ?? '') {
    const result = this.select({ ...input, requireCandidate: false }), { summary: modelSummary, ...pick } = result.record;
    return { ...pick, modelSummary, availability: this.availability(result, path, aiHolds(this.db, Date.parse(this.now))) };
  }

  private assertWritable(edit: Pick<ModelRuleEdit, 'key' | 'expectedVersion' | 'expectedActiveVersion' | 'replaceTemporary'>) {
    if (!this.db.isTransaction) throw new Error('Model rule edits require the control write transaction');
    const latest = this.find(edit.key);
    const active = this.effective(latest);
    const reference = { key: edit.key, latestVersion: latest?.version ?? 0, activeVersion: active?.id ?? null };
    if (reference.latestVersion !== edit.expectedVersion || reference.activeVersion !== edit.expectedActiveVersion)
      throw new Problem(PROBLEM_CODE.conflict, 'The model rule changed; reload before saving', reference,
        { reason: { kind: 'model_rule_changed' } });
    if (active && active.state !== 'normal' && !edit.replaceTemporary)
      throw new Problem(PROBLEM_CODE.conflict, 'Confirm replacement of the active temporary version', reference,
        { reason: { kind: 'model_rule_temporary_active' } });
    return latest;
  }

  private latestNormal(latest: ModelRuleVersion | null) {
    return normalModelVersion(latest, version => this.find(latest!.key, version));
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
      if (key.kind !== 'order' || key.project === null || key.work === null || !normal)
        throw invalid('A trial requires a project work row with an existing normal version');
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
      if (!version) throw new Problem(PROBLEM_CODE.notFound, 'Model rule version does not exist', undefined,
        { reason: { kind: 'model_rule_version_does_not_exist' } });
      input = restoredModelContent(version);
    } else if ('patch' in edit) {
      input = { ...orderOf(base), ...edit.patch };
    } else input = edit.content;
    let content: ModelRuleOrder | ModelRuleRow;
    if (key.kind === 'row') {
      if (until || edit.trial) throw invalid('A row definition cannot expire or be a trial');
      const row = parse(modelRuleRowSchema, input);
      const before = this.definition(key.work);
      if (before) {
        this.rowWriteKey(before, key.project);
        if (rowOf(before).parent !== row.parent)
          throw invalid('A row keeps its parent', { kind: 'work_parent_changed' });
      }
      if ('to' in edit && row.deleted) throw invalid('Choose a live version of the row');
      if (!before && row.deleted || before && rowOf(before).deleted && !('to' in edit))
        throw invalid('Restore a deleted row before editing it');
      content = row;
    } else {
      const order = parse(modelRuleOrderSchema, input);
      const chain = this.chain(key.project);
      if (order.cleared && (until || key.project === null && !key.work || order.prefix.length || order.preferTo.length)) throw invalid('Clear only a non-root order, without other settings');
      if (!order.cleared && (key.project !== null || key.work !== null) && !order.prefix.length)
        throw invalid('A saved order needs a candidate or a stop');
      if (order.preferTo.some(project => key.work === null || key.target !== null || !chain.includes(project)))
        throw invalid('Only a work row may precede policy from its project or ancestors');
      content = order;
    }
    const state: ModelRuleState = edit.trial ? 'trial' : until ? 'temporary' : 'normal';
    if (!latest && 'cleared' in content) return null;
    if (latest && latest.state === state && latest.expiresAt === until &&
        isDeepStrictEqual(latest.trial, edit.trial ?? null) && isDeepStrictEqual(latest.content, content)) return null;
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO model_rule_versions
      (kind, project, coordinator, work, target, version, content, state, expires_at, return_version, trial, origin, change_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...keyOf(key), (latest?.version ?? 0) + 1,
      JSON.stringify(content), state, until, until ? normal?.version ?? null : null, edit.trial ? JSON.stringify(edit.trial) : null,
      edit.origin ?? 'user', changeId, this.now);
    return Number(lastInsertRowid);
  }

  private requireLive(work: string, references: Record<string, unknown[]>) {
    const row = this.definition(work);
    if ((!row || rowOf(row).deleted) && Object.values(references).some(items => items.length))
      throw invalid(`Row ${work} must be active while it is in use`, { kind: 'work_in_use', work, ...references });
    return row;
  }

  private validateDefinition(key: ModelRowKey, content: ModelRuleRow) {
    if (content.deleted) {
      const scopes = this.db.prepare('SELECT DISTINCT project FROM model_rule_versions').all();
      const rows = scopes.flatMap(({ project }) => this.latestIn(nullableText(project)));
      const children = rows.filter(row => row.key.kind === 'row' && !rowOf(row).deleted && rowOf(row).parent === key.work);
      const orders = rows.flatMap(row => {
        const active = this.effective(row);
        return active?.key.kind === 'order' && active.key.work === key.work ? [active.key] : [];
      });
      const placements = this.db.prepare(`SELECT id, task_id AS task FROM placements
        WHERE ended_at IS NULL AND json_extract(model_pick, '$.key.work')=? ORDER BY id`).all(key.work);
      this.requireLive(key.work, { children: children.map(row => row.key), checks: orders.filter(order => order.target),
        overrides: orders.filter(order => order.project !== key.project), placements });
      return;
    }
    if (content.parent) {
      const parent = this.definition(content.parent);
      if (!parent || rowOf(parent).deleted || !this.chain(key.project).includes(parent.key.project) || rowOf(parent).parent !== null)
        throw invalid('Choose a visible top-level parent row', { kind: 'invalid_work_parent' });
    }
    const peers = this.db.prepare(`SELECT DISTINCT project FROM model_rule_versions WHERE kind='row'`).all()
      .flatMap(({ project }) => this.latestIn(nullableText(project)));
    const duplicate = peers.find(peer => peer.key.kind === 'row' && peer.key.work !== key.work &&
      (this.chain(key.project).includes(peer.key.project) || this.chain(peer.key.project).includes(key.project)) &&
      !rowOf(peer).deleted && rowOf(peer).parent === content.parent && rowOf(peer).name === content.name);
    if (duplicate) throw invalid('A sibling row already has this name', { kind: 'duplicate_work_name', row: duplicate.key });
  }

  private checkSaved(edit: RuleEdit, inserted: number | null, cache: ViewCache) {
    const { key } = edit;
    const latest = this.find(key);
    if (inserted !== null && latest?.id !== inserted) throw new Error('Inserted model rule did not become the latest version');
    if (key.kind === 'row' && latest) this.validateDefinition(key, rowOf(latest));
    if (key.kind === 'order' && key.work && this.effective(latest)) {
      const definition = this.requireLive(key.work, { orders: [key] })!;
      if (!this.chain(key.project).includes(definition.key.project)) throw invalid('The work row is not visible in this scope', { key });
    }
    const { view: row, selection } = this.rowView(key, latest, cache);
    if (edit.trial) {
      try { resolveAiRow(this.config, edit.trial.reviewer, { rows: [] }); }
      catch (error) {
        if (!expectedSelectionError(error)) throw error;
        throw invalid(`The trial reviewer is unavailable: ${error.message}`);
      }
    }
    const rejected = row.unavailable.filter(({ agent }) =>
      !Object.hasOwn(this.config.agents, agent) || this.config.agents[agent]?.enabled !== false);
    if (rejected.length) throw invalid('The order includes unavailable launch candidates', { kind: 'unavailable_models', models: rejected });
    if (selection && ('to' in edit || key.kind === 'order' && key.coordinator)) {
      const availability = this.availability(selection, process.env.PATH ?? '', []);
      if (!availability.first) throw invalid('The order has no eligible launch candidates', { kind: 'no_launch_candidates', availability });
    }
    return row;
  }

  seedRecommended(locale: UiLocale) {
    // Setup can already save the root orders. Work-row edits take precedence over seeding.
    if (this.db.prepare(`SELECT 1 FROM change_history h JOIN model_rule_versions v ON v.id=h.after_model_version_id
      WHERE h.kind='model-rule' AND v.work IS NOT NULL LIMIT 1`).get()) return;
    const edits = recommendedModelEdits(recommendedModelRows(this.config, locale),
      this.editorVersions(() => true).map(version => this.editView(version)), this.nextWork());
    if (edits.length) this.set(edits, { actor: { kind: 'system' }, systemReason: systemChangeReason('seed_model_recommendations') });
  }

  set(changes: RuleEdit[], write: RuleBatchWrite) {
    return this.save(changes, write).result;
  }

  /** Puts rules back under a reason already saved for the whole restore; answers the history entries it made. */
  putBack(changes: ModelRuleEdit[], write: { actor: unknown; caller: Caller; reasonId: number | null }) {
    return this.save(changes, write).recorded;
  }

  private save(changes: RuleEdit[], write: RuleBatchWrite & { reasonId?: number | null }) {
    const { changeId = randomUUID(), actor, caller, reason, systemReason } = write;
    const shared = systemReason?.system ?? reason?.trim();
    if (shared && changes.some(edit => edit.reason?.trim()))
      throw invalid('Provide one change reason or reasons for individual rules');
    const reasons = systemReason ? changes.map(() => systemReason.system)
      : changes.map(edit => validateChangeReason(caller, shared || edit.reason));
    const unique = new Set(changes.map(edit => keyId(edit.key)));
    if (unique.size !== changes.length) throw invalid('A batch may edit each model rule only once');
    const newWork = changes.flatMap(({ key, expectedVersion }) =>
      key.kind === 'row' && expectedVersion === 0 ? [Number(key.work.slice(1))] : []).sort((a, b) => a - b);
    if (newWork.length) {
      const nextWork = this.nextWork();
      const next = Number(nextWork.slice(1));
      if (newWork.some((number, index) => number !== next + index))
        throw new Problem(PROBLEM_CODE.conflict, 'New row IDs changed; reload before saving', { kind: 'model_row_allocation', nextWork },
          { reason: { kind: 'model_rule_changed' } });
    }
    const latest = changes.map(edit => this.assertWritable(edit));
    const each = <T>(apply: (edit: RuleEdit, index: number) => T) => changes.map((edit, index) => {
      try { return apply(edit, index); }
      catch (error) {
        if (changes.length === 1 || !(error instanceof Problem)) throw error;
        throw new Problem(error.code, error.message, { key: edit.key, detail: error.detail },
          { cause: error, reason: error.reason });
      }
    });
    // Validate dependent rows against one final snapshot. Any rejection rolls back the entire write.
    const inserted = each((edit, index) => this.insert(edit, latest[index]!, changeId));
    const cache: ViewCache = { catalogs: new Map() };
    const rows = each((edit, index) => this.checkSaved(edit, inserted[index]!, cache));
    const at = Date.parse(this.now);
    const operation = startChangeOperation(this.db, { at, actor, kind: 'model-rule' });
    let sharedId = write.reasonId;
    const recorded: number[] = [];
    for (const [index, afterVersionId] of inserted.entries()) {
      if (afterVersionId === null) continue;
      const edit = changes[index]!;
      const { key, active } = rows[index]!;
      const previous = latest[index];
      const text = reasons[index] ?? null;
      const reasonId = sharedId !== undefined ? sharedId : text === null ? null : operation.addReason({ source: systemReason ? 'system' : 'user', text });
      if (shared && reasonId !== null) sharedId = reasonId;
      recorded.push(recordModelRuleHistory(this.db, {
        at, actor, project: key.project, targetId: JSON.stringify(key),
        title: modelRuleTitle(key, active, work => this.definition(work)),
        action: 'to' in edit ? 'restored' : !active || key.kind === 'row' && rowOf(active).deleted ? 'removed' : previous ? 'updated' : 'created',
        beforeVersionId: previous?.id ?? null, afterVersionId, reasonId,
      }));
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
    return { result: modelRulesResultSchema.parse({ rows: saved, hidden: [...hidden.values()], changeId }), recorded };
  }

  restore(input: ModelRuleSelector & { to: number; expectedVersion: number; expectedActiveVersion?: number | null;
    reason?: string; replaceTemporary?: boolean }, write: RuleWrite) {
    const { to, expectedVersion, expectedActiveVersion, reason, replaceTemporary } = input;
    const key = this.commandKey(input, 'restore');
    return this.set([{ key, to, ...this.stamp(key, expectedVersion, expectedActiveVersion), reason, replaceTemporary }], write);
  }

  delete(input: { work: string; project?: string; expectedVersion: number; reason?: string }, write: RuleWrite) {
    const key = this.commandKey(input, 'delete');
    const row = this.find(key)!;
    if (rowOf(row).deleted) throw invalid('The row is already deleted', { key });
    return this.set([{ key, content: { ...rowOf(row), deleted: true },
      ...this.stamp(key, input.expectedVersion), reason: input.reason }], write);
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
export function modelPickInputs({ work, item, exclude, policyCandidates }: ModelPickInputs, key?: ModelWorkKey): ModelPickInputs {
  if (work !== undefined && key?.work) work = key.work;
  return { ...(work === undefined ? {} : { work }), ...(item === undefined ? {} : { item }),
    ...(exclude === undefined ? {} : { exclude }), ...(policyCandidates === undefined ? {} : { policyCandidates }) };
}

/** Default-only consumers share the same choice as an unqualified new launch. */
export function selectDefaultModels(db: DatabaseSync, config: AgentsSettings, project: string | null = null) {
  return new ModelRules(db, config).select({ project, key: taskKey(), requireCandidate: false });
}

export function defaultAiStack(db: DatabaseSync, config: AgentsSettings): AiRow[] {
  return selectDefaultModels(db, config).rows;
}

export function defaultCoordinatorAiStack(db: DatabaseSync, config: AgentsSettings, now?: number): AiRow[] {
  return new ModelRules(db, config, now === undefined ? undefined : new Date(now).toISOString())
    .select({ ...coordinatorModelScope(), requireCandidate: false }).rows;
}
