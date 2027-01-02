import { z } from 'zod';
import {
  modelRuleId,
  modelExpirySchema,
  modelOrderKey,
  modelWorkOrderStages,
  modelRuleEditSchema,
  modelRuleKeySchema,
  modelRuleOrderSchema,
  modelRuleRowSchema,
  restoredModelContent,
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
import { activeStackRows, launched, pinRows, readStack, repeatedRow, sharedRows, stackIssues, syncAiStacks, withGiven, writeStack, type StackRowDraft } from './ai-stack-draft';
import type { AgentDraft } from './agent-settings-draft';

const saveRefusalDetail = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('work_in_use'), work: z.string(), children: z.array(modelRuleKeySchema).optional(),
    checks: z.array(modelRuleKeySchema).optional(), overrides: z.array(modelRuleKeySchema).optional(),
    placements: z.array(z.object({ id: z.string(), task: z.string() })).optional(),
    orders: z.array(modelRuleKeySchema).optional() }),
  z.object({ kind: z.literal('duplicate_work_name'), row: modelRuleKeySchema.optional() }),
  z.object({ kind: z.literal('invalid_work_parent') }),
  z.object({ kind: z.literal('work_parent_changed') }),
  z.object({ kind: z.literal('unavailable_models'), models: z.array(z.object({ agent: z.string() })) }),
  z.object({ kind: z.literal('no_launch_candidates'), availability: z.object({
    invalid: z.array(z.object({ agent: z.string() })), candidates: z.array(z.object({ agent: z.string() })) }) }),
]);
export type ModelSaveRefusal = z.infer<typeof saveRefusalDetail> & { key?: ModelRuleKey };

/** `only`: the one rule sent, which a refusal of a lone rule does not name. */
export function parseModelSaveRefusal(detail: unknown, only?: ModelRuleKey): ModelSaveRefusal | undefined {
  const wrapped = z.object({ key: modelRuleKeySchema, detail: z.unknown() }).safeParse(detail);
  const refusal = saveRefusalDetail.safeParse(wrapped.success ? wrapped.data.detail : detail);
  const key = wrapped.success ? wrapped.data.key : only;
  return refusal.success ? { ...refusal.data, ...(key && { key }) } : undefined;
}

export type Scope = string | null;
export const rootOrder = (key: ModelOrderKey) => !key.project && !key.work;
/** The order owners and members start from. Nothing follows it: it runs only on the AIs it lists. */
export const defaultOrder = (key: ModelOrderKey) => !key.work && !key.coordinator;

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
  const ordersById = new Map([...table].filter((entry): entry is [string, OrderDraft] => {
    const [id, row] = entry;
    return 'order' in row && scopes.includes(row.key.project) && !row.order.cleared && (!!row.base?.active || drafts.has(id));
  }));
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
  const defaultKey = modelOrderKey(null), defaultId = modelRuleId(defaultKey);
  const enabledRows = pinRows(syncAiStacks({ aiStack: [], coordinatorAiStack: [] }, agents).aiStack);
  const stages = (key: ModelOrderKey) => {
    const parent = key.work ? definition(key.work)?.definition.parent : null;
    const workStages = modelWorkOrderStages(key.project, key.work, key.target, parent ?? null).map(stage => stage.key);
    return key.coordinator ? [key, ...workStages] : workStages;
  };
  const find = (stage: ModelOrderKey, skip?: ModelOrderKey) => {
    const skipId = skip && modelRuleId(skip);
    for (const project of stage.coordinator ? [null] : scopes) {
      const match = { ...stage, project }, id = modelRuleId(match);
      if (id === skipId) continue;
      const found = ordersById.get(id);
      if (found) return rootOrder(match) && !match.coordinator && !found.fixed && !found.rows.length
        ? { ...found, rows: enabledRows } : found;
      if (id === defaultId) return { ...draftOf(defaultKey), rows: enabledRows };
    }
  };
  /** An order as the screen shows it: its rows read as a launch reads them, a work row's with the orders after it. */
  const shown = (order: OrderDraft): OrderDraft => {
    const sequence = stages(order.key), own = modelRuleId({ ...order.key, project: null });
    const after = order.key.work ? sequence.slice(sequence.findIndex(stage => modelRuleId({ ...stage, project: null }) === own) + 1)
      .flatMap(stage => find(stage)?.rows ?? []) : [];
    return { ...order, rows: withGiven(order.rows, agents, order.key.coordinator, after) };
  };
  for (const [id, row] of table) if ('order' in row) {
    const order = shown(row);
    table.set(id, order);
    if (ordersById.has(id)) ordersById.set(id, order);
  }
  const orders = [...ordersById.values()];
  /** An order as `reader` takes it: the coordinator shares the Default order, apart from its effort. */
  const takenBy = (reader: ModelOrderKey, order: OrderDraft) => reader.coordinator && !order.key.coordinator
    ? { ...order, rows: sharedRows(order.rows, agents) } : order;
  /** The orders a launch reads, first to last. A coordinator order that names no AI leaves the choice to the default. */
  const sources = (key: ModelOrderKey, skipSelf = false) => stages(key)
    .flatMap(stage => find(stage, skipSelf ? key : undefined) ?? [])
    .map(order => takenBy(key, order))
    .filter(order => !order.key.coordinator || !!order.rows.length || order.fixed);
  const resolve = (key: ModelOrderKey, skipSelf = false) => sources(key, skipSelf)[0];
  /** The AIs of `order` as a followed list names them: enabled, and each once. */
  const listed = (order: OrderDraft) => activeStackRows(order.rows, agents)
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
  /** The AIs that take over once every AI of `active` has failed: those of the orders that follow, less those already tried. */
  const followers = (key: ModelOrderKey, active: OrderDraft): StackRowDraft[] => {
    const own = activeStackRows(active.rows, agents);
    const tried = [...own, ...activeStackRows(continuation(key, active).flatMap(order => order.rows), agents).filter(row => launched(agents, row))];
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
  for (const source of table.sources(key)) {
    // What was saved for the Default order tells its own effort, not the one the coordinator starts it on.
    if (table.isDraft(source.key) || source.key.coordinator !== key.coordinator) {
      for (const row of activeStackRows(source.rows, agents)) {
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
  }
  return null;
}

export function fromVersion(key: ModelOrderKey, base: ModelRuleView | undefined, version: ModelRuleVersion, shown?: OrderDraft): OrderDraft {
  return { ...draftOf(key, base, { ...version, content: restoredModelContent(version) }, shown), restore: version.version, dropsExpiry: version.state !== 'normal', state: 'normal', until: '', reviewer: [] };
}

/** Whether two orders launch the same AIs under the same rules and for as long, whoever's they are. */
export function sameOrder(one: OrderDraft, other: OrderDraft, agents: AgentDraft[]) {
  // What an AI launches with, as far as the settings now know it, without the choices left at none.
  const launches = (rows: StackRowDraft[]) => rows.map(row => [row.agent, Object.entries({ ...row.values, ...launched(agents, row) })
    .filter(([, value]) => value !== null).sort(([a], [b]) => a < b ? -1 : 1)]);
  const terms = (order: OrderDraft) => JSON.stringify([launches(order.rows), order.fixed, [...order.order.preferTo].sort(),
    order.state, order.until, launches(order.reviewer)]);
  return terms(one) === terms(other);
}

export const workAt = (first: string, offset: number) => `W${Number(first.slice(1)) + offset}`;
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
