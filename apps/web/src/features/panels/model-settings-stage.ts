import { clearedModelOrder, emptyModelOrder, modelEditStamp, modelOrderKey, modelRowRemoval, modelRuleId, modelRuleRowSchema,
  type ModelRuleEdit, type ModelRuleKey, type ModelRuleView, type ModelRuleVersion, type ModelSample } from '@alpacawork/contract';
import { draftFromEdit, draftIdentity, draftOf, fromVersion, identifyNewWork, workAt, type Draft, type OrderDraft, type Scope } from './model-draft';

export function plannedDrafts(edits: readonly ModelRuleEdit[], views: readonly ModelRuleView[]) {
  const byKey = new Map(views.map(view => [modelRuleId(view.key), view]));
  return edits.flatMap(edit => 'content' in edit ? [draftFromEdit(edit, byKey.get(modelRuleId(edit.key)))] : []);
}

export function restorationDrafts(restoration: readonly { base: ModelRuleView; version: ModelRuleVersion }[]) {
  return restoration.map(({ base, version }): Draft => base.key.kind === 'row'
    ? { key: base.key, base, definition: modelRuleRowSchema.parse(version.content), restore: version.version }
    : fromVersion(base.key, base, version));
}

/** New rows of `scope` from the samples, numbered from `first`, each with its own order. */
export function sampleDrafts(samples: readonly ModelSample[], scope: Scope, first: string): Draft[] {
  return samples.flatMap(({ name, description, prefix }, at): Draft[] => {
    const work = workAt(first, at);
    return [{ key: { kind: 'row', project: scope, work }, definition: { name, description, parent: null, deleted: false } },
      draftOf(modelOrderKey(scope, work), undefined, { content: { ...emptyModelOrder, prefix }, state: 'normal', expiresAt: null, trial: null })];
  });
}

export type Drafts = Map<string, Draft>;
export type StagedChange = { previous: Drafts; applied: Drafts; reasons: Map<string, string>; appliedReasons: Map<string, string> };

export function stageDrafts(previous: Drafts, reasons: Map<string, string>, keep: Drafts, changes: Draft[], appliedReasons = reasons): StagedChange {
  const applied = new Map(keep);
  for (const change of changes) applied.set(modelRuleId(change.key), change);
  return { previous, reasons, applied: identifyNewWork(applied), appliedReasons };
}

export function stageModelRemoval(key: ModelRuleKey, views: readonly ModelRuleView[], drafts: Drafts, reasons: Map<string, string>) {
  const encoded = modelRuleId(key);
  const root = views.find(view => modelRuleId(view.key) === encoded);
  const affected = new Set(key.work ? [key.work] : []);
  const edits = key.kind === 'row' ? modelRowRemoval([key], views)
    : root?.latest ? [{ ...modelEditStamp(key, root), content: clearedModelOrder }] : [];
  for (const edit of edits) if (edit.key.kind === 'row') affected.add(edit.key.work);
  for (const row of drafts.values()) {
    if ('definition' in row && row.definition.parent && affected.has(row.definition.parent)) affected.add(row.key.work);
  }
  const changes = plannedDrafts(edits, views).map(change => {
    const before = drafts.get(modelRuleId(change.key));
    const alreadyRemoved = before && ('definition' in before ? before.definition.deleted : !!before.order.cleared);
    return alreadyRemoved ? before : change;
  });
  const keep = new Map([...drafts].filter(([id, row]) => key.kind === 'row'
    ? !row.key.work || !affected.has(row.key.work) : id !== encoded));
  return stageDrafts(drafts, reasons, keep, changes);
}

export function resetModelDrafts(project: string, drafts: Drafts, reasons: Map<string, string>, removals: ReadonlyMap<string, StagedChange>) {
  let current = { drafts, reasons };
  for (const [key, removal] of [...removals].reverse()) {
    const row = current.drafts.get(key);
    if (row && 'definition' in row && row.definition.deleted && row.key.project === project) {
      current = undoStage(removal, current.drafts, current.reasons);
    }
  }
  return { drafts: new Map([...current.drafts].filter(([, row]) => row.key.project !== project)), reasons: current.reasons };
}

const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
function undoFields<T extends object>(before: T, after: T, now: T): T {
  const result = { ...now };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)] as (keyof T)[])) {
    if (!equal(now[key], after[key])) continue;
    if (Object.hasOwn(before, key)) result[key] = before[key];
    else delete result[key];
  }
  return result;
}

function definitionValues(row: Extract<Draft, { definition: unknown }>) {
  return { ...row.definition, parent: row.localParent ?? row.definition.parent };
}

function orderValues(row: OrderDraft) {
  return { restore: row.restore, order: row.order, rows: row.rows, fixed: row.fixed, state: row.state,
    until: row.until, reviewer: row.reviewer };
}

const draftValues = (row: Draft) => 'definition' in row ? { restore: row.restore, definition: definitionValues(row) } : orderValues(row);

function undoDraft(before: Draft | undefined, after: Draft | undefined, now: Draft | undefined) {
  if (equal(now && draftValues(now), after && draftValues(after))) return before;
  if (!now || !after) return now;
  if ('definition' in now && 'definition' in after) {
    const baseline = before && 'definition' in before ? before.definition
      : now.base?.active && modelRuleRowSchema.parse(now.base.active.content);
    return baseline ? { ...now, definition: undoFields(baseline, after.definition, now.definition) } : now;
  }
  if (!('order' in now) || !('order' in after)) return now;
  const baseline = before && 'order' in before ? before : draftOf(now.key, now.base);
  return { ...now, ...undoFields(orderValues(baseline), orderValues(after), orderValues(now)),
    order: undoFields(baseline.order, after.order, now.order) };
}

function index(drafts: Drafts, reasons: Map<string, string>) {
  return new Map([...drafts].map(([key, row]) => [draftIdentity(row), { row, reason: reasons.get(key) }]));
}

/** Match by row identity and undo the operation's changes in fields the person has left alone. */
export function undoStage(stage: StagedChange, current: Drafts, reasons: Map<string, string>) {
  const previous = index(stage.previous, stage.reasons);
  const applied = index(stage.applied, stage.appliedReasons);
  const now = index(current, reasons);
  const drafts: Drafts = new Map();
  const nextReasons = new Map<string, string>();
  for (const key of new Set([...now.keys(), ...previous.keys()])) {
    const before = previous.get(key);
    const after = applied.get(key);
    const entry = now.get(key);
    const row = equal(before?.row && draftValues(before.row), after?.row && draftValues(after.row))
      ? entry?.row : undoDraft(before?.row, after?.row, entry?.row);
    if (!row) continue;
    drafts.set(key, row);
    const reason = entry?.reason === after?.reason ? before?.reason : entry?.reason;
    if (reason !== undefined) nextReasons.set(key, reason);
  }
  // A later child or order edit still needs a definition introduced by the operation.
  const definitions = new Map([...now].flatMap(([id, entry]) => {
    const { row } = entry;
    if (!('definition' in row) || row.definition.deleted) return [];
    const base = row.base?.active;
    return !base || modelRuleRowSchema.parse(base.content).deleted ? [[row.localWork ?? row.key.work, id] as const] : [];
  }));
  const keepDefinition = (work: string) => {
    const id = definitions.get(work);
    if (!id || drafts.has(id) || previous.has(id) || !applied.has(id)) return;
    const entry = now.get(id)!;
    drafts.set(id, entry.row);
    if (entry.reason !== undefined) nextReasons.set(id, entry.reason);
  };
  for (const row of drafts.values()) {
    const work = 'definition' in row ? row.localParent ?? row.definition.parent : row.localWork ?? row.key.work;
    if (work) keepDefinition(work);
  }
  return { drafts, reasons: nextReasons };
}
