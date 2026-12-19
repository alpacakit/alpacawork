import { z } from 'zod';
import {
  modelExpirySchema,
  restoredModelContent,
  matchingModelKeys,
  modelRuleKeySchema,
  modelRuleOrderSchema,
  modelRulePolicySchema,
  modelRuleEditSchema,
  type ModelOrderKey,
  type ModelRuleEdit,
  type ModelRuleKey,
  type ModelRulePolicy,
  type ModelRuleState,
  type ModelRuleView,
  type ModelRuleVersion,
  type ModelRuleOrder,
} from '@alpacawork/contract';
import { readStack, stackIssues, writeStack, type StackRowDraft } from './ai-stack-draft';
import type { AgentDraft } from './agent-settings-draft';

const workInUseDetailSchema = z.object({
  kind: z.literal('work_in_use'),
  work: z.string().min(1),
  reference: modelRuleKeySchema,
});
const noLaunchCandidatesDetailSchema = z.object({
  kind: z.literal('no_launch_candidates'),
});
const saveRefusalDetailSchema = z.union([workInUseDetailSchema, noLaunchCandidatesDetailSchema]);

export type ModelSaveRefusal =
  | { kind: 'work_in_use'; key?: ModelRuleKey; work: string; reference: ModelRuleKey }
  | { kind: 'no_launch_candidates'; key?: ModelRuleKey };

/** Parse server refusal details for both single-change and multi-change ModelRules.set responses. */
export function parseModelSaveRefusal(detail: unknown): ModelSaveRefusal | undefined {
  if (detail && typeof detail === 'object' && 'detail' in detail) {
    const wrapped = detail as { key?: unknown; detail?: unknown };
    const inner = saveRefusalDetailSchema.safeParse(wrapped.detail);
    if (inner.success) {
      const key = modelRuleKeySchema.safeParse(wrapped.key);
      return key.success ? { ...inner.data, key: key.data } : inner.data;
    }
  }
  const direct = saveRefusalDetailSchema.safeParse(detail);
  return direct.success ? direct.data : undefined;
}

export type Scope = string | null;
export const policyKey = (project: Scope): ModelRuleKey => ({ kind: 'policy', project });
export const orderKey = (
  project: Scope,
  role: ModelOrderKey['role'],
  work: Scope = null,
  target: ModelOrderKey['target'] = null,
): ModelOrderKey => ({ kind: 'order', project, role, work, target });
export const id = (key: ModelRuleKey) =>
  JSON.stringify(key.kind === 'policy' ? policyKey(key.project) : orderKey(key.project, key.role, key.work, key.target));
export const rootOrder = (key: ModelRuleKey) => key.kind === 'order' && !key.project && !key.work;
export const clearedOrder: ModelRuleOrder = { cleared: true, prefix: [], exclude: [], preferTo: [] };

type Common = {
  key: ModelRuleKey;
  base?: ModelRuleView;
  state: ModelRuleState;
  until: string;
  reviewer: StackRowDraft[];
  exclude: string;
  restore?: number;
};
export type OrderDraft = Common & { order: ModelRuleOrder; rows: StackRowDraft[]; fixed: boolean };
export type PolicyDraft = Common & { policy: ModelRulePolicy };
export type Draft = OrderDraft | PolicyDraft;

export function draftOf(key: ModelRuleKey, base?: ModelRuleView, version = base?.active): Draft {
  const content = version?.content;
  const common = {
    key,
    base,
    state: version?.state ?? 'normal',
    until: version?.expiresAt ?? '',
    reviewer: readStack(version?.trial ? [version.trial.reviewer] : []),
    exclude: JSON.stringify(content?.exclude ?? []),
  };
  if (key.kind === 'policy') {
    const policy = modelRulePolicySchema.parse(content ?? {});
    return { ...common, policy };
  }
  const order = modelRuleOrderSchema.parse(content ?? { prefix: [] });
  return { ...common, order, rows: readStack(order.prefix), fixed: order.prefix.includes('stop') };
}

export function modelTable(rows: ModelRuleView[], drafts: Map<string, Draft>, scopes: Scope[]) {
  const table = new Map(rows.map((row) => [id(row.key), draftOf(row.key, row)]));
  for (const [name, draft] of drafts) table.set(name, draft);
  const read = (key: ModelRuleKey) => table.get(id(key)) ?? draftOf(key);
  const policies = scopes.map((project) => read(policyKey(project)) as PolicyDraft);
  const orders = [...table.values()].filter(
    (row): row is OrderDraft =>
      'order' in row && scopes.includes(row.key.project) && !row.order.cleared && (!!row.base?.active || drafts.has(id(row.key))),
  );
  // Keep works referenced by active orders or descriptions in the current scope visible so drafts deleting a parent work can still clear them.
  const works = [
    ...new Set([
      ...[...policies].reverse().flatMap((row) => row.policy.works),
      ...orders.flatMap((row) => (row.key.kind === 'order' && row.key.project === scopes[0] && row.key.work ? [row.key.work] : [])),
      ...(policies[0]?.policy.descriptions?.map((entry) => entry.work) ?? []),
    ]),
  ];
  const resolve = (key: ModelOrderKey, chain = scopes, skipSelf = false) => {
    for (const match of rootOrder(key) ? [key] : matchingModelKeys(chain, key)) {
      if (skipSelf && id(match) === id(key)) continue;
      const found = table.get(id(match));
      if (found && 'order' in found && !found.order.cleared && (found.base?.active || drafts.has(id(match)))) return found;
    }
  };
  // A work section groups several orders and its entry in the scope's shared policy.
  const draftWorks = new Set<string>();
  for (const draft of drafts.values()) {
    if (draft.key.project !== scopes[0]) continue;
    if (draft.key.kind === 'order' && draft.key.work) draftWorks.add(draft.key.work);
    if ('policy' in draft) {
      const active = draft.base?.active?.content;
      const before = active && 'works' in active ? active : undefined;
      const descriptions = new Map(before?.descriptions?.map(({ work, text }) => [work, text]));
      for (const work of draft.policy.works) if (!before?.works.includes(work)) draftWorks.add(work);
      for (const { work, text } of draft.policy.descriptions ?? []) {
        if (descriptions.get(work) !== text) draftWorks.add(work);
        descriptions.delete(work);
      }
      for (const work of descriptions.keys()) draftWorks.add(work);
    }
  }
  return { read, resolve, policies, works, orders, draftWorks, isDraft: (key: ModelRuleKey) => drafts.has(id(key)) };
}

export function fromVersion(key: ModelRuleKey, base: ModelRuleView | undefined, version: ModelRuleVersion): Draft {
  return { ...draftOf(key, base, { ...version, content: restoredModelContent(version) }), restore: version.version, state: 'normal', until: '', reviewer: [] };
}

export function serialize(row: Draft, reason: string, agents: AgentDraft[]): ModelRuleEdit {
  const stamp = {
    key: row.key,
    reason,
    expectedVersion: row.base?.latestVersion ?? 0,
    expectedActiveVersion: row.base?.activeVersion ?? null,
    replaceTemporary: !!row.base?.active && row.base.active.state !== 'normal',
  };
  if (row.restore) return { ...stamp, to: row.restore };
  const exclude = JSON.parse(row.exclude);
  const content = 'order' in row ? { ...row.order, prefix: writeStack(row.rows, agents, row.fixed), exclude } : { ...row.policy, exclude };
  const reviewer = writeStack(row.reviewer, agents)[0];
  return modelRuleEditSchema.parse({
    ...stamp,
    content,
    ...(row.state !== 'normal' && { until: row.until }),
    ...(row.state === 'trial' && { trial: { reviewer } }),
  });
}

export function issue(row: Draft, agents: AgentDraft[]) {
  if (row.state !== 'normal' && (!modelExpirySchema.safeParse(row.until).success || !(Date.parse(row.until) > Date.now())))
    return 'expiryError';
  if (
    row.state === 'trial' &&
    (!row.reviewer.length ||
      stackIssues(row.reviewer, agents).length ||
      !agents.some((agent) => agent.enabled !== false && agent.name === row.reviewer[0]?.agent))
  )
    return 'reviewerError';
  if ('order' in row && !row.order.cleared && ((!rootOrder(row.key) && !row.rows.length) || stackIssues(row.rows, agents).length))
    return 'rowError';
  try {
    modelRuleOrderSchema.shape.exclude.parse(JSON.parse(row.exclude));
  } catch {
    return 'formatError';
  }
  if ('policy' in row) {
    try {
      modelRulePolicySchema.shape.efforts.parse(row.policy.efforts);
    } catch {
      return 'effortError';
    }
  }
  if ('policy' in row && row.state === 'temporary') {
    const baseline = row.base?.active?.content;
    if (
      JSON.stringify(row.policy.works) !== JSON.stringify(baseline && 'works' in baseline ? baseline.works : []) ||
      JSON.stringify(row.policy.descriptions) !== JSON.stringify(baseline && 'works' in baseline ? baseline.descriptions : undefined) ||
      JSON.stringify(row.policy.efforts) !== JSON.stringify(baseline && 'works' in baseline ? baseline.efforts : [])
    )
      return 'policyError';
  }
  try {
    serialize(row, 'validate', agents);
  } catch {
    return 'formatError';
  }
}
