import { z } from 'zod';
import {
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
} from '@alpacawork/contract';
import { readStack, stackIssues, syncAiStacks, writeStack, type StackRowDraft } from './ai-stack-draft';
import type { AgentDraft } from './agent-settings-draft';

const saveRefusalDetail = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('work_in_use'), work: z.string(), children: z.array(modelRuleKeySchema).optional(),
    checks: z.array(modelRuleKeySchema).optional(), overrides: z.array(modelRuleKeySchema).optional(),
    placements: z.array(z.object({ id: z.string(), task: z.string() })).optional(),
    orders: z.array(modelRuleKeySchema).optional() }),
  z.object({ kind: z.literal('duplicate_work_name') }),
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
export const id = (key: ModelRuleKey) => JSON.stringify(modelRuleKeySchema.parse(key));
export const rootOrder = (key: ModelOrderKey) => !key.project && !key.work;
export const clearedOrder: ModelRuleOrder = { cleared: true, prefix: [], exclude: [], preferTo: [] };

type Common = { base?: ModelRuleView; restore?: number };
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
export type RowDraft = Common & { key: ModelRowKey; definition: ModelRuleRow };
export type Draft = OrderDraft | RowDraft;

export function draftOf(key: ModelOrderKey, base?: ModelRuleView, version = base?.active): OrderDraft {
  const order = modelRuleOrderSchema.parse(version?.content ?? { prefix: [] });
  return {
    key, base, order, rows: readStack(order.prefix), fixed: order.prefix.includes('stop'),
    state: version?.state ?? 'normal', until: version?.expiresAt ?? '',
    reviewer: readStack(version?.trial ? [version.trial.reviewer] : []), exclude: JSON.stringify(order.exclude),
  };
}

export function modelTable(rows: ModelRuleView[], drafts: Map<string, Draft>, scopes: Scope[], agents: AgentDraft[]) {
  const table = new Map<string, Draft>();
  for (const row of rows) {
    const { key } = row;
    if (key.kind === 'order') table.set(id(key), draftOf(key, row));
    else if (row.active) table.set(id(key), { key, base: row, definition: modelRuleRowSchema.parse(row.active.content) });
  }
  for (const [key, draft] of drafts) table.set(key, draft);
  const orders = [...table.values()].filter((row): row is OrderDraft =>
    'order' in row && scopes.includes(row.key.project) && !row.order.cleared && (!!row.base?.active || drafts.has(id(row.key))));
  const works = [...table.values()].filter((row): row is RowDraft =>
    'definition' in row && scopes.includes(row.key.project));
  const definition = (work: string) => works.find(row => row.key.work === work);
  const hasSiblingName = (parent: string | null, name: string, except?: string) =>
    works.some(row => row.key.work !== except && !row.definition.deleted && row.definition.parent === parent &&
      row.definition.name.trim() === name.trim());
  const path = (work: string) => {
    const row = definition(work);
    const parent = row?.definition.parent && definition(row.definition.parent);
    return [parent ? parent.definition.name : '', row?.definition.name ?? work].filter(Boolean).join(' › ');
  };
  const read = (key: ModelOrderKey) => {
    const row = table.get(id(key));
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
      if (skip && id(match) === id(skip)) continue;
      const found = orders.find(row => id(row.key) === id(match));
      if (found) return rootOrder(match) && !match.coordinator && !found.fixed && !found.rows.length
        ? { ...found, rows: automaticRows } : found;
      if (id(match) === id(defaultKey)) return { ...draftOf(defaultKey), rows: automaticRows };
    }
  };
  const resolve = (key: ModelOrderKey, skipSelf = false) => {
    for (const stage of key.coordinator ? [key] : stages(key)) {
      const found = find(stage, skipSelf ? key : undefined);
      if (found) return found;
    }
  };
  const continuation = (key: ModelOrderKey, active?: OrderDraft) => {
    const next: ModelOrderKey[] = [];
    if (active?.fixed) return next;
    const sequence = stages(key);
    const current = active && sequence.findIndex(stage => id({ ...stage, project: active.key.project }) === id(active.key));
    for (const stage of sequence.slice((current ?? 0) + 1)) {
      const found = find(stage);
      if (found) next.push(found.key);
      if (found?.fixed) break;
    }
    return next;
  };
  return { read, resolve, continuation, definition, hasSiblingName, path, works, orders, isDraft: (key: ModelRuleKey) => drafts.has(id(key)) };
}

export function fromVersion(key: ModelOrderKey, base: ModelRuleView | undefined, version: ModelRuleVersion): OrderDraft {
  return { ...draftOf(key, base, { ...version, content: restoredModelContent(version) }), restore: version.version, state: 'normal', until: '', reviewer: [] };
}

/** New row IDs are consecutive at save time, including after canceling a draft branch. */
export function removeNewWork(
  drafts: Map<string, Draft>, reasons: Map<string, string>, work: string, nextWork: string,
) {
  const removed = new Set([work]);
  for (const row of drafts.values()) {
    if ('definition' in row && row.definition.parent === work) removed.add(row.key.work);
  }
  const kept = new Map([...drafts].filter(([, row]) => !row.key.work || !removed.has(row.key.work)));
  return renumberNewWork(kept, reasons, nextWork);
}

export function renumberNewWork(drafts: Map<string, Draft>, reasons: Map<string, string>, nextWork: string) {
  const newIds = new Map<string, string>();
  for (const row of drafts.values()) {
    if ('definition' in row && !row.base)
      newIds.set(row.key.work, `W${Number(nextWork.slice(1)) + newIds.size}`);
  }
  const renamed = new Map<string, Draft>();
  const keptReasons = new Map<string, string>();
  for (const [old, row] of drafts) {
    const work = row.key.work;
    const next = { ...row };
    if (work && newIds.has(work)) next.key = { ...next.key, work: newIds.get(work)! };
    if ('definition' in next && next.definition.parent && newIds.has(next.definition.parent)) {
      next.definition = { ...next.definition, parent: newIds.get(next.definition.parent)! };
    }
    const key = id(next.key);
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
  if ('order' in row) {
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
