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
import { activeStackRows, launched, readStack, stackIssues, syncAiStacks, writeStack, type StackRowDraft } from './ai-stack-draft';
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

type ListingView = ModelRuleView & { availability?: ModelAvailability | null };
type Common = { base?: ListingView; restore?: number; localWork?: string };
export type OrderDraft = Common & {
  key: ModelOrderKey;
  order: ModelRuleOrder;
  rows: StackRowDraft[];
  fixed: boolean;
  state: ModelRuleState;
  until: string;
  reviewer: StackRowDraft[];
  exclude: string;
};
export type RowDraft = Common & { key: ModelRowKey; definition: ModelRuleRow; localParent?: string };
export type Draft = OrderDraft | RowDraft;

export function draftOf(key: ModelOrderKey, base?: ModelRuleView, version: Pick<ModelRuleVersion, 'content' | 'state' | 'expiresAt' | 'trial'> | null | undefined = base?.active): OrderDraft {
  const order = modelRuleOrderSchema.parse(version?.content ?? { prefix: [] });
  return {
    key, base, order, rows: readStack(order.prefix), fixed: order.prefix.includes('stop'),
    state: version?.state ?? 'normal', until: version?.expiresAt ?? '',
    reviewer: readStack(version?.trial ? [version.trial.reviewer] : []), exclude: JSON.stringify(order.exclude),
  };
}

export function modelTable(rows: ListingView[], drafts: Map<string, Draft>, scopes: Scope[], agents: AgentDraft[]) {
  const table = new Map<string, Draft>();
  for (const row of rows) {
    const { key } = row;
    if (key.kind === 'order') table.set(modelRuleId(key), draftOf(key, row));
    else if (row.active) table.set(modelRuleId(key), { key, base: row, definition: modelRuleRowSchema.parse(row.active.content) });
  }
  for (const [key, draft] of drafts) table.set(key, draft);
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
  const sources = (key: ModelOrderKey, skipSelf = false) => (key.coordinator ? [key] : stages(key))
    .flatMap(stage => find(stage, skipSelf ? key : undefined) ?? []);
  const resolve = (key: ModelOrderKey, skipSelf = false) => sources(key, skipSelf)[0];
  const affectsPreview = (key: ModelOrderKey) => !!(key.work && drafts.has(modelRuleId(definition(key.work)?.key ?? key))) ||
    (key.coordinator ? [key] : stages(key)).some(stage => scopes.some(project => drafts.has(modelRuleId({ ...stage, project }))));
  const continuation = (key: ModelOrderKey, active?: OrderDraft) => {
    const next: ModelOrderKey[] = [];
    if (active?.fixed) return next;
    const sequence = stages(key);
    const current = active && sequence.findIndex(stage => modelRuleId({ ...stage, project: active.key.project }) === modelRuleId(active.key));
    for (const stage of sequence.slice((current ?? 0) + 1)) {
      const found = find(stage);
      if (found) next.push(found.key);
      if (found?.fixed) break;
    }
    return next;
  };
  return { read, resolve, sources, affectsPreview, continuation, definition, siblingNamed, path, works, orders,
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
    if (table.isDraft(source.key)) {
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

export function fromVersion(key: ModelOrderKey, base: ModelRuleView | undefined, version: ModelRuleVersion): OrderDraft {
  return { ...draftOf(key, base, { ...version, content: restoredModelContent(version) }), restore: version.version, state: 'normal', until: '', reviewer: [] };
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
    content: { ...row.order, prefix: writeStack(row.rows, agents, row.fixed), exclude: JSON.parse(row.exclude) },
    ...(row.state !== 'normal' && { until: row.until }),
    ...(row.state === 'trial' && { trial: { reviewer } }),
  });
}

export function issue(row: Draft, agents: AgentDraft[]) {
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
