import { z } from 'zod';
import {
  modelRuleId,
  modelExclusionMatches,
  modelExpirySchema,
  modelOrderKey,
  modelWorkOrderStages,
  modelRuleEditSchema,
  modelRuleKeySchema,
  modelRuleOrderSchema,
  modelRuleRowSchema,
  restoredModelContent,
  type ModelExclusion,
  type ModelOrderKey,
  type ModelRowKey,
  type ModelRuleEdit,
  type ModelRuleKey,
  type ModelRuleState,
  type ModelRuleView,
  type ModelRuleVersion,
  type ModelRuleOrder,
  type ModelRuleRow,
  type ModelAvailability,
} from '@alpacawork/contract';
import { activeStackRows, launched, readStack, repeatedRow, savedStackRows, sharedRows, stackIssues, syncAiStacks, withGiven, writeStack, type StackRowDraft } from './ai-stack-draft';
import type { AgentDraft } from './agent-settings-draft';

const saveRefusalDetail = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('work_in_use'), work: z.string(), children: z.array(modelRuleKeySchema).optional(),
    checks: z.array(modelRuleKeySchema).optional(), overrides: z.array(modelRuleKeySchema).optional(),
    placements: z.array(z.object({ id: z.string(), task: z.string() })).optional(),
    orders: z.array(modelRuleKeySchema).optional() }),
  z.object({ kind: z.literal('duplicate_work_name'), row: modelRuleKeySchema.optional() }),
  z.object({ kind: z.literal('invalid_work_parent') }),
  z.object({ kind: z.literal('work_parent_changed') }),
  z.object({ kind: z.literal('no_launch_candidates') }),
]);
export type ModelSaveRefusal = z.infer<typeof saveRefusalDetail> & { key?: ModelRuleKey };

export function parseModelSaveRefusal(detail: unknown): ModelSaveRefusal | undefined {
  if (detail && typeof detail === 'object' && 'detail' in detail) {
    const wrapped = detail as { key?: unknown; detail?: unknown };
    const inner = saveRefusalDetail.safeParse(wrapped.detail);
    const key = modelRuleKeySchema.safeParse(wrapped.key);
    return inner.success ? { ...inner.data, ...(key.success && { key: key.data }) } : undefined;
  }
  const direct = saveRefusalDetail.safeParse(detail);
  return direct.success ? direct.data : undefined;
}

export type Scope = string | null;
export const rootOrder = (key: ModelOrderKey) => !key.project && !key.work;

/** Whether an order's exclusions keep one of its AIs from being used, given the values it would run with. */
export function excludes(rules: ModelExclusion[], row: StackRowDraft, agents: AgentDraft[]) {
  const effective = launched(agents, row);
  return !!effective && rules.some(rule => modelExclusionMatches(rule, row.agent, effective));
}

type ListingView = ModelRuleView & { availability?: ModelAvailability | null };
type Common = { base?: ListingView; restore?: number; localWork?: string };
export type OrderDraft = Common & {
  /** The version being gone back to had an expiry, which going back drops. */
  dropsExpiry?: boolean;
  key: ModelOrderKey;
  order: ModelRuleOrder;
  rows: StackRowDraft[];
  fixed: boolean;
  state: ModelRuleState;
  until: string;
  reviewer: StackRowDraft[];
};
export type RowDraft = Common & { key: ModelRowKey; definition: ModelRuleRow; localParent?: string };
export type Draft = OrderDraft | RowDraft;

/** `shown`: this order as it stands on screen, whose rows the ones read now take over. */
export function draftOf(key: ModelOrderKey, base?: ModelRuleView, version: Pick<ModelRuleVersion, 'content' | 'state' | 'expiresAt' | 'trial'> | null | undefined = base?.active, shown?: OrderDraft): OrderDraft {
  const order = modelRuleOrderSchema.parse(version?.content ?? { prefix: [] });
  return {
    key, base, order, rows: readStack(order.prefix, shown?.rows), fixed: order.prefix.includes('stop'),
    state: version?.state ?? 'normal', until: version?.expiresAt ?? '',
    reviewer: readStack(version?.trial ? [version.trial.reviewer] : [], shown?.reviewer),
  };
}

/** `previous`: the table on screen until now. */
export function modelTable(rows: ListingView[], drafts: Map<string, Draft>, scopes: Scope[], agents: AgentDraft[],
  previous?: { read: (key: ModelOrderKey) => OrderDraft }) {
  const table = new Map<string, Draft>();
  for (const row of rows) {
    const { key } = row;
    if (key.kind === 'order') table.set(modelRuleId(key), draftOf(key, row, row.active, previous?.read(key)));
    else if (row.active) table.set(modelRuleId(key), { key, base: row, definition: modelRuleRowSchema.parse(row.active.content) });
  }
  for (const [key, draft] of drafts) table.set(key, draft);
  /** An order as the screen shows it: its rows read as a launch reads them. */
  const shown = (order: OrderDraft): OrderDraft => ({ ...order, rows: withGiven(order.rows, agents, order.key.coordinator) });
  for (const [key, row] of table) if ('order' in row) table.set(key, shown(row));
  const orders = [...table.values()].filter((row): row is OrderDraft =>
    'order' in row && scopes.includes(row.key.project) && !row.order.cleared && (!!row.base?.active || drafts.has(modelRuleId(row.key))));
  const works = [...table.values()].filter((row): row is RowDraft =>
    'definition' in row && scopes.includes(row.key.project));
  const definition = (work: string) => works.find(row => row.key.work === work);
  const siblingNamed = (parent: string | null, name: string, except?: string) =>
    works.find(row => row.key.work !== except && !row.definition.deleted && row.definition.parent === parent &&
      row.definition.name.trim() === name.trim());
  const path = (work: string) => {
    const row = definition(work);
    const parent = row?.definition.parent && definition(row.definition.parent);
    return [parent ? parent.definition.name : '', row?.definition.name ?? work].filter(Boolean).join(' › ');
  };
  const read = (key: ModelOrderKey) => {
    const row = table.get(modelRuleId(key));
    return row && 'order' in row ? row : draftOf(key);
  };
  const defaultKey = modelOrderKey(null);
  const automaticRows = syncAiStacks({ aiStack: [], coordinatorAiStack: [] }, agents).aiStack;
  const stages = (key: ModelOrderKey) => {
    const parent = key.work ? definition(key.work)?.definition.parent : null;
    const workStages = modelWorkOrderStages(key.project, key.work, key.target, parent ?? null).map(stage => stage.key);
    return key.coordinator ? [key, ...workStages] : workStages;
  };
  const find = (stage: ModelOrderKey, skip?: ModelOrderKey) => {
    for (const project of stage.coordinator ? [null] : scopes) {
      const match = { ...stage, project };
      if (skip && modelRuleId(match) === modelRuleId(skip)) continue;
      const found = orders.find(row => modelRuleId(row.key) === modelRuleId(match));
      if (found) return rootOrder(match) && !match.coordinator && !found.fixed && !found.rows.length
        ? { ...found, rows: automaticRows } : found;
      if (modelRuleId(match) === modelRuleId(defaultKey)) return { ...draftOf(defaultKey), rows: automaticRows };
    }
  };
  /** An order as `reader` takes it: the coordinator shares the Default order, apart from its effort. */
  const takenBy = (reader: ModelOrderKey, order: OrderDraft) => reader.coordinator && !order.key.coordinator
    ? { ...order, rows: sharedRows(order.rows, agents) } : order;
  /** The orders a launch reads, first to last. A coordinator order that names no AI leaves the choice to the default. */
  const sources = (key: ModelOrderKey, skipSelf = false) => stages(key)
    .flatMap(stage => find(stage, skipSelf ? key : undefined) ?? [])
    .map(order => takenBy(key, order))
    .filter(order => !order.key.coordinator || !!order.rows.length || order.fixed);
  const resolve = (key: ModelOrderKey, skipSelf = false) => sources(key, skipSelf)[0];
  /** The AIs of `order` as a followed list names them: enabled, not excluded, and each once. */
  const listed = (order: OrderDraft) => activeStackRows(order.rows, agents).filter(row => !excludes(order.order.exclude, row, agents))
    .filter((_, index, rows) => repeatedRow(rows, index, agents) === null);
  const affectsPreview = (key: ModelOrderKey) => !!(key.work && drafts.has(modelRuleId(definition(key.work)?.key ?? key))) ||
    (key.coordinator && resolve(key)?.key.coordinator ? [key] : stages(key)).some(stage => scopes.some(project => drafts.has(modelRuleId({ ...stage, project }))));
  /** The orders tried after `active`, up to one that lets nothing follow it. */
  const continuation = (key: ModelOrderKey, active: OrderDraft) => {
    const next: OrderDraft[] = [];
    if (active.fixed) return next;
    const sequence = stages(key);
    const current = sequence.findIndex(stage => modelRuleId({ ...stage, project: active.key.project }) === modelRuleId(active.key));
    for (const stage of sequence.slice(Math.max(current, 0) + 1)) {
      const found = find(stage);
      if (found) next.push(takenBy(key, found));
      if (found?.fixed) break;
    }
    return next;
  };
  /**
   * The AIs that take over once every AI of `active` has failed: those of the orders that follow, then the enabled
   * agents no default order names. A work order's exclusions reach everything after it; a default's reach its own AIs
   * and those last agents. An AI already tried is left out.
   */
  const followers = (key: ModelOrderKey, active: OrderDraft): StackRowDraft[] => {
    const chain = [active, ...continuation(key, active)];
    const allowed = (rows: StackRowDraft[], rules: ModelExclusion[]) => rows.filter(row => launched(agents, row) && !excludes(rules, row, agents));
    const following: StackRowDraft[] = [];
    let inherited: ModelExclusion[] = [], rules: ModelExclusion[] = [];
    for (const order of chain) {
      rules = [...inherited, ...order.order.exclude];
      if (order.key.work) inherited = rules;
      if (order !== active) following.push(...allowed(savedStackRows(order.rows), rules));
    }
    if (!chain.at(-1)!.fixed) {
      const named = chain.flatMap(order => order.key.work ? [] : savedStackRows(order.rows));
      const filled = syncAiStacks({ aiStack: named, coordinatorAiStack: named }, agents);
      following.push(...allowed((key.coordinator ? filled.coordinatorAiStack : filled.aiStack).filter(row => row.automatic), rules));
    }
    const own = activeStackRows(active.rows, agents);
    const tried = [...own, ...activeStackRows(following, agents)];
    return tried.filter((_, index) => index >= own.length && repeatedRow(tried, index, agents) === null);
  };
  return { shown, read, resolve, sources, listed, affectsPreview, continuation, followers, definition, siblingNamed, path, works, orders,
    isDraft: (key: ModelRuleKey) => drafts.has(modelRuleId(key)) };
}

export function draftFromEdit(edit: Extract<ModelRuleEdit, { content: unknown }>, base?: ModelRuleView): Draft {
  if (edit.key.kind === 'row') return { key: edit.key, base, definition: modelRuleRowSchema.parse(edit.content) };
  return draftOf(edit.key, base, { content: edit.content, state: 'normal', expiresAt: null, trial: null });
}

type Preview = { agent: string; effective: { model?: string; effort?: string } } | null;
export function modelOrderPreview(table: ReturnType<typeof modelTable>, key: ModelOrderKey,
  saved: ReadonlyMap<string, Preview>, agents: AgentDraft[]): Preview {
  const savedPreview = saved.get(modelRuleId(key));
  if (!table.affectsPreview(key) && savedPreview !== undefined) return savedPreview;
  // A work order's exclusions reach the orders after it, so what those had saved no longer answers for them.
  let inherited: ModelExclusion[] = [];
  for (const source of table.sources(key)) {
    const rules = [...inherited, ...source.order.exclude];
    // What was saved for the Default order tells its own effort, not the one the coordinator starts it on.
    if (table.isDraft(source.key) || inherited.length || source.key.coordinator !== key.coordinator) {
      for (const row of activeStackRows(source.rows, agents)) {
        if (excludes(rules, row, agents)) continue;
        const effective = launched(agents, row);
        if (effective) return { agent: row.agent, effective: {
          ...(effective.model && { model: effective.model }), ...(effective.effort && { effort: effective.effort }),
        } };
      }
    } else {
      const first = source.base?.availability ? source.base.availability.first : saved.get(modelRuleId(source.key));
      if (first) return first;
    }
    if (source.fixed) break;
    if (source.key.work) inherited = rules;
  }
  return null;
}

export function fromVersion(key: ModelOrderKey, base: ModelRuleView | undefined, version: ModelRuleVersion, shown?: OrderDraft): OrderDraft {
  return { ...draftOf(key, base, { ...version, content: restoredModelContent(version) }, shown), restore: version.version, dropsExpiry: version.state !== 'normal', state: 'normal', until: '', reviewer: [] };
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type Setting = { key: string; from: string | null; to: string | null };
type RowChanges = { added: StackRowDraft[]; removed: StackRowDraft[]; reordered: boolean;
  changed: { from: StackRowDraft; to: StackRowDraft; settings: Setting[] }[] };
/** What an AI launches with, as far as the settings now know it, without the choices left at none. */
export const launchSettings = (row: StackRowDraft, agents: AgentDraft[]) => Object.fromEntries(
  Object.entries({ ...row.values, ...launched(agents, row) }).filter((entry): entry is [string, string] => entry[1] !== null)
    .sort(([a], [b]) => a < b ? -1 : 1));

/**
 * How one list of AIs became another, pairing each row with at most one other. Rows are told apart by all they launch
 * with, and the same AI may stand twice. Rows that keep their places are paired first, then those that moved. The same
 * model run another way is one change of that AI, not one removed and another added.
 */
function rowChanges(before: StackRowDraft[], after: StackRowDraft[], agents: AgentDraft[]): RowChanges {
  const read = (rows: StackRowDraft[]) => rows.map(row => {
    const settings = launchSettings(row, agents);
    return { row, settings, id: JSON.stringify([row.agent, settings]) };
  });
  const [was, now] = [read(before), read(after)];
  type Row = (typeof was)[number];
  const count = (rows: Row[], id: string) => rows.filter(each => each.id === id).length;
  const lost = (each: Row) => count(was, each.id) > count(now, each.id), gained = (each: Row) => count(now, each.id) > count(was, each.id);
  const same = (from: Row, to: Row) => from.id === to.id;
  const edited = (from: Row, to: Row) => from.row.agent === to.row.agent && from.settings.model === to.settings.model && lost(from) && gained(to);
  // The fewest edits that turn the rows from `i` on into those from `j` on.
  const edits = Array.from({ length: was.length + 1 }, () => Array<number>(now.length + 1).fill(0));
  const paired = (i: number, j: number) => same(was[i]!, now[j]!) ? edits[i + 1]![j + 1]! : edited(was[i]!, now[j]!) ? edits[i + 1]![j + 1]! + 1 : Infinity;
  for (let i = was.length; i >= 0; i--) for (let j = now.length; j >= 0; j--) {
    if (i === was.length || j === now.length) edits[i]![j] = was.length - i + now.length - j;
    else edits[i]![j] = Math.min(paired(i, j), edits[i + 1]![j]! + 1, edits[i]![j + 1]! + 1);
  }
  const pairs: [Row, Row][] = [], removed: Row[] = [], added: Row[] = [];
  let i = 0, j = 0;
  while (i < was.length && j < now.length) {
    if (paired(i, j) === edits[i]![j]) pairs.push([was[i++]!, now[j++]!]);
    else if (edits[i + 1]![j]! + 1 === edits[i]![j]) removed.push(was[i++]!);
    else added.push(now[j++]!);
  }
  removed.push(...was.slice(i));
  added.push(...now.slice(j));
  const inPlace = pairs.length;
  for (const alike of [same, edited]) for (const from of [...removed]) {
    const to = added.find(each => alike(from, each));
    if (!to) continue;
    pairs.push([from, to]);
    removed.splice(removed.indexOf(from), 1);
    added.splice(added.indexOf(to), 1);
  }
  return {
    added: added.map(each => each.row), removed: removed.map(each => each.row), reordered: pairs.length > inPlace,
    changed: pairs.filter(([from, to]) => !same(from, to)).map(([from, to]) => ({ from: from.row, to: to.row,
      settings: [...new Set([...Object.keys(from.settings), ...Object.keys(to.settings)])]
        .map(key => ({ key, from: from.settings[key] ?? null, to: to.settings[key] ?? null })).filter(each => each.from !== each.to) })),
  };
}

/** What an order changed against the version before it. A cleared or missing version before makes it the first. */
export function orderChanges(before: OrderDraft | undefined, after: OrderDraft, agents: AgentDraft[]) {
  const first = !before || !!before.order.cleared;
  const was = first ? { rows: after.rows, fixed: false, state: 'normal', order: { exclude: [], preferTo: [] } as Pick<ModelRuleOrder, 'exclude' | 'preferTo'> } : before;
  const differing = <T>(now: T[], then: T[]) => now.filter(each => !then.some(other => equal(each, other)));
  return {
    first, ...rowChanges(was.rows, after.rows, agents),
    fixed: was.fixed !== after.fixed,
    ended: after.state === 'normal' && was.state !== 'normal' ? was.state : undefined,
    excluded: differing(after.order.exclude, was.order.exclude), allowed: differing(was.order.exclude, after.order.exclude),
    preferred: differing(after.order.preferTo, was.order.preferTo), yielded: differing(was.order.preferTo, after.order.preferTo),
  };
}

/** Whether two orders launch the same AIs under the same rules and for as long, whoever's they are. */
export function sameOrder(one: OrderDraft, other: OrderDraft, agents: AgentDraft[]) {
  const { first, ...changes } = orderChanges(one, other, agents);
  const terms = (order: OrderDraft) => [order.state, order.until, order.reviewer.map(row => [row.agent, launchSettings(row, agents)])];
  return !first && equal(terms(one), terms(other)) && Object.values(changes).every(change => Array.isArray(change) ? !change.length : !change);
}

const workAt = (first: string, offset: number) => `W${Number(first.slice(1)) + offset}`;
const newDefinitions = (drafts: ReadonlyMap<string, Draft>) => [...drafts.values()].filter((row): row is RowDraft => 'definition' in row && !row.base);
export const nextDraftWork = (first: string, drafts: ReadonlyMap<string, Draft>) =>
  `W${Math.max(Number(first.slice(1)), ...newDefinitions(drafts).map(row => Number(row.key.work.slice(1)) + 1))}`;

/** Keep each new row and its dependents identifiable as their save addresses change. */
export function identifyNewWork(drafts: Map<string, Draft>) {
  const ids = new Map(newDefinitions(drafts).map(row => [row.key.work, row.localWork ?? crypto.randomUUID()]));
  return new Map([...drafts].map(([key, row]): [string, Draft] => {
    const localWork = row.localWork ?? (!row.base && row.key.work ? ids.get(row.key.work) : undefined);
    const localParent = 'definition' in row ? row.localParent ?? (row.definition.parent ? ids.get(row.definition.parent) : undefined) : undefined;
    if ('definition' in row && localParent !== row.localParent) return [key, { ...row, localWork, localParent }];
    return [key, localWork !== row.localWork ? { ...row, localWork } : row];
  }));
}

export function draftIdentity(row: Draft) {
  if (!row.localWork) return modelRuleId(row.key);
  const { work: _number, ...key } = modelRuleKeySchema.parse(row.key);
  return JSON.stringify({ ...key, localWork: row.localWork });
}

export function renumberNewWork(drafts: Map<string, Draft>, reasons: Map<string, string>, nextWork: string) {
  const newIds = new Map(newDefinitions(drafts).map((row, index) => [row.localWork!, workAt(nextWork, index)]));
  const renamed = new Map<string, Draft>();
  const keptReasons = new Map<string, string>();
  for (const [old, row] of drafts) {
    const assigned = row.localWork && newIds.get(row.localWork);
    const withKey = { ...row };
    if (assigned && assigned !== row.key.work) withKey.key = { ...row.key, work: assigned };
    const parent = 'definition' in withKey && withKey.localParent && newIds.get(withKey.localParent);
    const next = 'definition' in withKey && parent && parent !== withKey.definition.parent
      ? { ...withKey, definition: { ...withKey.definition, parent } } : withKey;
    const key = modelRuleId(next.key);
    renamed.set(key, next);
    const reason = reasons.get(old);
    if (reason !== undefined) keptReasons.set(key, reason);
  }
  return { drafts: renamed, reasons: keptReasons, newIds };
}

export function serialize(row: Draft, agents: AgentDraft[]): ModelRuleEdit {
  const stamp = {
    key: row.key, expectedVersion: row.base?.latestVersion ?? 0, expectedActiveVersion: row.base?.activeVersion ?? null,
  };
  if ('definition' in row) return modelRuleEditSchema.parse(
    row.restore ? { ...stamp, to: row.restore } : { ...stamp, content: row.definition },
  );
  const orderStamp = { ...stamp, replaceTemporary: !!row.base?.active && row.base.active.state !== 'normal' };
  if (row.restore) return { ...orderStamp, to: row.restore };
  const reviewer = writeStack(row.reviewer, agents)[0];
  return modelRuleEditSchema.parse({
    ...orderStamp,
    content: { ...row.order, prefix: writeStack(row.rows, agents, row.fixed) },
    ...(row.state !== 'normal' && { until: row.until }),
    ...(row.state === 'trial' && { trial: { reviewer } }),
  });
}

export function issue(row: Draft, agents: AgentDraft[]) {
  if (!row.restore && 'definition' in row && !row.definition.deleted && !row.definition.name.trim()) return 'nameError';
  if (!row.restore && 'order' in row) {
    if (row.state !== 'normal' && (!modelExpirySchema.safeParse(row.until).success || !(Date.parse(row.until) > Date.now())))
      return 'expiryError';
    if (row.state === 'trial' && (!row.reviewer.length || stackIssues(row.reviewer, agents).length ||
      !agents.some((agent) => agent.enabled !== false && agent.name === row.reviewer[0]?.agent))) return 'reviewerError';
    if (!row.order.cleared && ((!rootOrder(row.key) && !row.rows.length && !row.fixed) || stackIssues(row.rows, agents).length))
      return 'rowError';
  }
  try { serialize(row, agents); }
  catch { return 'formatError'; }
}
