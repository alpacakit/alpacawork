import {
  modelOrderKey, modelRuleKeySchema, modelRuleOrderSchema, modelRuleRowSchema,
  type ModelRuleView, type ModelRuleVersion, type ModelRuleKey, type ModelRuleEdit, type ModelRowKey,
  type ModelRuleOrder, type RecommendedModelRow,
} from './model-rules.js';

export const modelRuleId = (key: ModelRuleKey) => JSON.stringify(modelRuleKeySchema.parse(key));
export const emptyModelOrder: ModelRuleOrder = { prefix: [], exclude: [], preferTo: [] };
export const clearedModelOrder: ModelRuleOrder = { ...emptyModelOrder, cleared: true };

export function modelEditStamp(key: ModelRuleKey, view?: ModelRuleView) {
  return {
    key, expectedVersion: view?.latestVersion ?? 0, expectedActiveVersion: view?.activeVersion ?? null,
    ...(view?.active && view.active.state !== 'normal' && { replaceTemporary: true }),
  };
}

export function modelRowRemoval(roots: readonly ModelRowKey[], views: readonly ModelRuleView[]) {
  const work = new Set(roots.map(key => key.work));
  // Row parents are always top-level rows.
  for (const { key, active } of views) {
    if (key.kind !== 'row' || !active) continue;
    const row = modelRuleRowSchema.parse(active.content);
    if (!row.deleted && row.parent && work.has(row.parent)) work.add(key.work);
  }
  const owners = new Map(views.filter(view => view.key.kind === 'row').map(({ key }) => [key.work, key.project]));
  return views.flatMap((view): ModelRuleEdit[] => {
    const { key, active } = view;
    if (!key.work || !work.has(key.work) || !active) return [];
    const stamp = modelEditStamp(key, view);
    if (key.kind === 'row') {
      const row = modelRuleRowSchema.parse(active.content);
      return row.deleted ? [] : [{ ...stamp, content: { ...row, deleted: true } }];
    }
    // The row's own order stays in history and takes effect again when the row returns.
    return key.target || key.project !== owners.get(key.work) ? [{ ...stamp, content: clearedModelOrder }] : [];
  });
}

function sameContent(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) &&
    sameContent(Reflect.get(left, key), Reflect.get(right, key)));
}

export function recommendedModelEdits(recommended: readonly RecommendedModelRow[], views: readonly ModelRuleView[], nextWork: string) {
  const byKey = new Map(views.map(view => [modelRuleId(view.key), view]));
  const definitions = views.flatMap(view => {
    if (view.key.kind !== 'row' || view.key.project !== null || !view.active) return [];
    const row = modelRuleRowSchema.parse(view.active.content);
    return row.deleted ? [] : [{ key: view.key, row }];
  });
  const edits: ModelRuleEdit[] = [];
  const workByPath = new Map<string, string>();
  let next = Number(nextWork.slice(1));
  const keep = new Set<string>();
  const matchingOrders = new Map<string, ModelRuleOrder>();
  for (const entry of recommended) {
    const path = entry.path.join('/');
    const parent = entry.path.length === 2 ? workByPath.get(entry.path[0])! : null;
    const name = entry.path.at(-1)!;
    const names = entry.names ?? [name];
    const found = definitions.find(item => item.row.parent === parent && names.includes(item.row.name));
    const key = found?.key ?? { kind: 'row', project: null, work: `W${next++}` } as const;
    workByPath.set(path, key.work);
    keep.add(key.work);
    if (found?.row.name !== name || found.row.description !== entry.description) {
      edits.push({ ...modelEditStamp(key, byKey.get(modelRuleId(key))),
        content: { name, description: entry.description, parent, deleted: false } });
    }
    if (entry.prefix.length) matchingOrders.set(modelRuleId(modelOrderKey(null, key.work)), { ...emptyModelOrder, prefix: entry.prefix });
  }

  const remove = modelRowRemoval(definitions.filter(({ key }) => !keep.has(key.work)).map(({ key }) => key), views);
  edits.push(...remove);
  for (const view of views) {
    const { key, active, latest } = view;
    if (key.kind !== 'order' || key.project !== null || key.coordinator || !key.work || !keep.has(key.work) ||
        (!active && (!latest || modelRuleOrderSchema.parse(latest.content).cleared))) continue;
    if (!matchingOrders.has(modelRuleId(key))) matchingOrders.set(modelRuleId(key), clearedModelOrder);
  }
  for (const [encoded, content] of matchingOrders) {
    const view = byKey.get(encoded);
    const current = view?.active ?? view?.latest;
    if ((!current && !content.prefix.length) ||
        (current?.state === 'normal' && !view?.latest?.expiresAt && sameContent(modelRuleOrderSchema.parse(current.content), content))) continue;
    edits.push({ ...modelEditStamp(modelRuleKeySchema.parse(JSON.parse(encoded)), view), content });
  }
  return edits;
}

export function projectModelReset(project: string, views: readonly ModelRuleView[]) {
  const remove = modelRowRemoval(views.flatMap(({ key }) => key.kind === 'row' && key.project === project ? [key] : []), views);
  const removed = new Set(remove.map(edit => modelRuleId(edit.key)));
  const owned = new Set(remove.flatMap(edit => edit.key.kind === 'row' ? [edit.key.work] : []));
  return [...remove, ...views.flatMap((view): ModelRuleEdit[] => {
    const { key, active, latest } = view;
    if (key.kind !== 'order' || key.project !== project || (key.work && owned.has(key.work)) ||
        (!active && (!latest || modelRuleOrderSchema.parse(latest.content).cleared)) || removed.has(modelRuleId(key))) return [];
    return [{ ...modelEditStamp(key, view), content: clearedModelOrder }];
  })];
}

type VersionLookup = (key: ModelRuleKey, version: number) => ModelRuleVersion | null;
export function modelRowRestoration(
  root: ModelRuleVersion, current: readonly ModelRuleVersion[], previous: VersionLookup,
  effectiveAt: (version: ModelRuleVersion, at: string) => ModelRuleVersion | null,
) {
  const definitions = new Map(current.flatMap(version => version.key.kind === 'row' &&
    modelRuleRowSchema.parse(version.content).deleted ? [[version.key.work, version] as const] : []));
  const rows = new Map<string, ModelRuleVersion>();
  const include = (version: ModelRuleVersion) => {
    const work = version.key.work!;
    if (rows.has(work)) return;
    rows.set(work, version);
    const { parent } = modelRuleRowSchema.parse(version.content);
    const ancestor = parent && definitions.get(parent);
    if (ancestor) include(ancestor);
    for (const child of definitions.values()) {
      if (child.changeId === version.changeId && modelRuleRowSchema.parse(child.content).parent === work) include(child);
    }
  };
  include(root);
  const restored: { after: ModelRuleVersion; before: ModelRuleVersion }[] = [];
  for (const version of current) {
    const row = version.key.work && rows.get(version.key.work);
    if (!row || version.changeId !== row.changeId) continue;
    if (version.key.kind === 'order' && !modelRuleOrderSchema.parse(version.content).cleared) continue;
    const before = previous(version.key, version.version - 1);
    const normal = before && effectiveAt(before, version.createdAt);
    const source = normal?.state === 'normal' ? normal :
      normal?.returnVersion ? previous(version.key, normal.returnVersion) : null;
    if (source) restored.push({ after: version, before: source });
  }
  return restored;
}
