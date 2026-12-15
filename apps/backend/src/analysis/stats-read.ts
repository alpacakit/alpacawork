import type { DatabaseSync } from 'node:sqlite';
import { ControlStore } from '@alpacawork/db';
import { checklistId, deliverableId, runUsageMs, runUsageTokens, totalTokenCounters } from '@alpacawork/contract';
import { addAnalysisDays, type AnalysisStatsInput } from '@alpacawork/contract/analysis';
import { authorize, type Caller } from '../control/authorize.js';
import { advanceChecklist, initialChecklistState, type ChecklistEvent } from '../control/checklist-events.js';
import { calendar, endOfDay, makeHead } from './calendar.js';
import { launchOf, modelRun, type RunEvidence } from './rules.js';
import { analysisProject, matchingProject } from './scope.js';
import { Slices } from './slices.js';
import { inPeriod, sourcePage, statsView, type Selected, type Created, type Group, type Share, type Verdict } from './stats.js';

function projectIds(db: DatabaseSync, project: string | null, own: string | null) {
  const projects = new Map<string, { uuid: string; kind: string; lifecycle: string; parent: string | null }>();
  for (const p of db.prepare(`SELECT t.id,t.external_id,t.lifecycle,p.external_id parent FROM tasks t
      LEFT JOIN tasks p ON p.id=t.parent_id WHERE t.project_task_id IS NULL`).iterate()) {
    projects.set(String(p.external_id), { uuid: String(p.id), kind: 'project', lifecycle: String(p.lifecycle), parent: p.parent as string | null });
  }
  const allows = matchingProject(id => projects.get(id), project, own);
  return JSON.stringify([...projects].filter(([id]) => allows(id)).map(([, p]) => p.uuid));
}

const scopedTasks = `FROM json_each(?) scope CROSS JOIN tasks t ON t.project_task_id=scope.value AND t.lifecycle!='deleted'`;

// Count across the entire Run, including other items, other dates and versions hidden by the current filter.
const usageSql = `SELECT r.id,r.record,
  (SELECT count(*) FROM checklist_events e WHERE e.run_id=r.id AND e.kind IN ('ok','ng')) +
  (SELECT count(*) FROM deliverable_versions v WHERE v.run_id=r.id) AS divisor
  FROM json_each(?) ids CROSS JOIN runs r ON r.id=ids.value`;

function* readShares(db: DatabaseSync, runs: Set<number>) {
  const shares = new Map<number, Share>();
  for (const row of db.prepare(usageSql).iterate(JSON.stringify([...runs]))) {
    const run = JSON.parse(String(row.record)) as RunEvidence;
    const launch = launchOf(run), { agent, model, effort } = launch ?? modelRun(run);
    const tokens = launch && !run.usage?.includesEarlier ? runUsageTokens(launch) : null;
    const divisor = Number(row.divisor);
    if (!divisor) throw new Error('No counted targets for ' + run.id);
    shares.set(Number(row.id), { agent, model, effort, run: run.id, divisor,
      runMs: launch && launch.ended !== null ? runUsageMs(launch, null) / divisor : null,
      tokens: tokens ? totalTokenCounters(tokens) / divisor : null });
    yield;
  }
  return shares;
}

const identity = { name: null, catalog: null, check: null, path: null, task: null, deliverable: null, evidence: false };
function groupOf(groups: Map<string, Group>, next: Group['identity']) {
  let group = groups.get(next.key);
  if (!group) groups.set(next.key, group = { identity: next, verdicts: [], versions: [] });
  return group;
}

// Used for the selected versions and for the subjects of verdicts. Keep sibling links on a source record.
function outputFilter(input: AnalysisStatsInput) {
  const conditions = [];
  const params: number[] = [];
  if (input.kind !== 'all') conditions.push(input.kind === 'evidence' ? 'd.for_item IS NOT NULL' : 'd.for_item IS NULL');
  if (input.key) {
    if (!deliverableId.safeParse(input.key).success) return { sql: '0', params };
    conditions.push('v.deliverable_id=?');
    params.push(Number(input.key.slice(1)));
  }
  return { sql: conditions.join(' AND ') || '1', params };
}

type Target = { key: string; ref: string; task: string; name: string; evidence: boolean; selected: boolean };
function* subjects(db: DatabaseSync, context: Context) {
  const { input, projects, bounds, noteDay } = context;
  const byEvent = new Map<number, Target[]>();
  const output = input.by === 'deliverable';
  const filter = output ? outputFilter(input) : { sql: '1', params: [] };
  // Subject and verdict may belong to different tasks. Restrict both ends independently.
  const scope = `FROM verdict_versions vv CROSS JOIN checklist_events e ON e.seq=vv.event_seq
    CROSS JOIN deliverable_versions v ON v.id=vv.version_id
    CROSS JOIN deliverables d ON d.id=v.deliverable_id CROSS JOIN tasks t ON t.id=d.task_id
    WHERE vv.role='subject' AND t.lifecycle!='deleted' AND t.project_task_id IN (SELECT value FROM json_each(?))`;
  if (output) {
    const first = db.prepare(`SELECT min(e.at) first ${scope} AND ${filter.sql} AND e.detail->>'$.via' IS NOT 'migration'
      AND EXISTS (SELECT 1 FROM tasks a WHERE a.id=e.task_id AND a.lifecycle!='deleted'
        AND a.project_task_id IN (SELECT value FROM json_each(?)))`).get(projects, ...filter.params, projects)?.first;
    if (first) noteDay(String(first));
  }
  // A deliverable's first OK depends on its earlier subject links for the same item.
  const history = output && !input.records ? `OR (e.task_id,e.item,d.id) IN (
    SELECT recent.task_id,recent.item,version.deliverable_id
    FROM verdict_versions link CROSS JOIN checklist_events recent ON recent.seq=link.event_seq
    CROSS JOIN deliverable_versions version ON version.id=link.version_id
    WHERE link.role='subject' AND unixepoch(recent.at) BETWEEN :start AND :end)` : '';
  const query = db.prepare(`SELECT vv.event_seq,d.id,v.number,d.name,d.for_item,t.external_id,${filter.sql} selected
    ${scope} AND unixepoch(e.at)<=:end AND (unixepoch(e.at)>=:start ${history})
    ORDER BY vv.event_seq,vv.version_id`);
  for (const row of query.iterate(bounds, ...filter.params, projects)) {
    const seq = Number(row.event_seq), key = 'D' + row.id;
    let list = byEvent.get(seq);
    if (!list) byEvent.set(seq, list = []);
    list.push({ key, ref: key + '@' + row.number, task: String(row.external_id), name: String(row.name),
      evidence: row.for_item !== null, selected: Boolean(row.selected) });
    yield;
  }
  return byEvent;
}

function checkGroup(by: AnalysisStatsInput['by'], row: Record<string, unknown>) {
  const path = row.path as string | null;
  if (by === 'category') return { ...identity, key: path === null ? 'none' : 'folder:' + path, name: path, path };
  const catalog = row.catalog as string | null, check = String(row.check_id);
  return { ...identity, key: (catalog ?? 'global') + '/' + check, name: String(row.text), path, catalog, check };
}

type Context = {
  input: AnalysisStatsInput; projects: string; groups: Map<string, Group>;
  bounds: { start: number; end: number }; noteDay: (at: string) => string;
};

/** Only pin fields are needed to replay transitions. Do not read verdict bodies or review requests here. */
function* readVerdicts(db: DatabaseSync, context: Context) {
  const { input, projects, groups, noteDay } = context;
  const targets = yield* subjects(db, context);
  // For deliverables replay only items that actually judged a selected version, including their unlinked transitions.
  const output = input.by === 'deliverable';
  const ids: number[] = [];
  if (output) {
    for (const [id, links] of targets) if (links.some(l => l.selected)) ids.push(id);
    if (!ids.length) return;
  }
  const catalog = input.by === 'check';
  const definitions = output ? db.prepare(`SELECT DISTINCT t.external_id task,a.seq,a.item
    FROM json_each(?) ids CROSS JOIN checklist_events e ON e.seq=ids.value
    CROSS JOIN tasks t ON t.id=e.task_id CROSS JOIN checklist_events a ON a.task_id=t.id AND a.item=e.item AND a.kind='added'
    WHERE t.lifecycle!='deleted' AND t.project_task_id IN (SELECT value FROM json_each(?))`)
    : db.prepare(`SELECT t.external_id task,a.seq,a.item,a.detail->>'$.path' path
      ${catalog ? ",a.detail->>'$.text' text,a.detail->>'$.source.project' catalog,a.detail->>'$.source.check' check_id" : ''}
    ${scopedTasks} CROSS JOIN checklist_events a ON a.task_id=t.id AND a.kind='added'
    WHERE EXISTS (SELECT 1 FROM checklist_events e WHERE e.task_id=t.id AND e.item=a.item AND e.kind IN ('ok','ng')
      AND e.detail->>'$.via'!='migration')
    ${catalog ? "AND a.detail->>'$.source.kind'='catalog'" : ''} ORDER BY a.seq`);
  const selected = new Map<number, { task: string; item: string; group: Group | null; state: ReturnType<typeof initialChecklistState> }>();
  const params = output ? [JSON.stringify(ids), projects] : [projects];
  for (const row of definitions.iterate(...params)) {
    let group = null;
    if (!output) {
      const info = checkGroup(input.by, row);
      if (input.key && input.key !== info.key) continue;
      group = groupOf(groups, info);
      group.identity = info;
    }
    selected.set(Number(row.seq), { task: String(row.task), item: checklistId(Number(row.item)), group, state: initialChecklistState() });
    yield;
  }
  const events = db.prepare(`SELECT a.seq added,e.seq,e.kind,e.at,e.run_id,e.detail->>'$.version' version,
    e.detail->>'$.generation' generation,e.detail->>'$.via' via
    FROM json_each(?) ids CROSS JOIN checklist_events a ON a.seq=ids.value
    CROSS JOIN checklist_events e ON e.task_id=a.task_id AND e.item=a.item AND e.kind!='added'
    ORDER BY e.seq`);
  for (const row of events.iterate(JSON.stringify([...selected.keys()]))) {
    const entry = selected.get(Number(row.added))!;
    const kind = row.kind as Exclude<ChecklistEvent['kind'], 'added'>;
    const valid = advanceChecklist(entry.state, kind, { version: Number(row.version), generation: Number(row.generation) }) === null;
    // Imported states affect pins. Subsequent calls on imported items are ordinary verdicts.
    if (kind !== 'ok' && kind !== 'ng' || row.via === 'migration') continue;
    const seq = Number(row.seq), at = String(row.at), links = targets.get(seq) ?? [];
    const destinations = new Set<Group>();
    if (entry.group) destinations.add(entry.group);
    else for (const { key, task, name, evidence, selected } of links) {
      if (selected)
        destinations.add(groupOf(groups, { ...identity, key, deliverable: key, task, name, evidence }));
    }
    if (!destinations.size) continue;
    const event: Verdict = { kind, seq, task: entry.task, item: entry.item, at, day: noteDay(at),
      runNo: row.run_id as number | null, valid, subjects: links.map(l => l.ref) };
    for (const group of destinations) group.verdicts.push(event);
    yield;
  }
}

// Whole parts are matched by label. A file's content address is stable across path-only edits.
type Part = { content: string; path: string | null };
type Comparisons = Map<number, { version: Created; base: number }>;
function* compareVersions(db: DatabaseSync, pending: Comparisons) {
  const ids = new Set<number>();
  for (const [id, { base }] of pending) { ids.add(id); ids.add(base); }
  if (!ids.size) return;
  const parts = new Map<number, Map<string, Part>>();
  const query = db.prepare(`SELECT b.version_id,b.label,p.kind,p.blob,p.path,p.ref,p.repo
    FROM json_each(?) ids CROSS JOIN version_parts b ON b.version_id=ids.value
    CROSS JOIN deliverable_parts p ON p.id=b.part_id WHERE b.role='whole'`);
  for (const row of query.iterate(JSON.stringify([...ids]))) {
    const id = Number(row.version_id);
    let whole = parts.get(id);
    if (!whole) parts.set(id, whole = new Map());
    whole.set(String(row.label), { content: JSON.stringify([row.kind, row.blob, row.ref, row.repo]), path: row.path as string | null });
    yield;
  }
  for (const [id, { base, version }] of pending) {
    const old = parts.get(base), next = parts.get(id);
    version.changes = 0;
    for (const label of new Set([...(old?.keys() ?? []), ...(next?.keys() ?? [])])) {
      const a = old?.get(label), b = next?.get(label);
      if (a?.content !== b?.content) version.changes++;
      else if (a?.path !== b?.path) version.pathOnly++;
    }
    yield;
  }
}

function* readVersions(db: DatabaseSync, context: Context, pending: Comparisons) {
  const { input, projects, groups, noteDay, bounds } = context;
  const filter = outputFilter(input);
  const field = input.records === 'versions' ? 'v.change' : 'NULL';
  const scope = `FROM deliverable_versions v CROSS JOIN deliverables d ON d.id=v.deliverable_id
    CROSS JOIN tasks t ON t.id=d.task_id
    WHERE v.run_id IS NOT NULL AND t.lifecycle!='deleted' AND t.project_task_id IN (SELECT value FROM json_each(?))
      AND ${filter.sql}`;
  const params = [projects, ...filter.params];
  const first = db.prepare(`SELECT min(v.created_at) first ${scope}`).get(...params)?.first;
  if (first) noteDay(String(first));
  const sql = `SELECT t.external_id,d.id,d.name,d.for_item,v.id vid,v.created_at,v.run_id,v.number,
      v.based_on,(SELECT number FROM deliverable_versions WHERE id=v.based_on) previous,${field} description
    ${scope} AND unixepoch(v.created_at) BETWEEN :start AND :end`;
  for (const row of db.prepare(sql).iterate(bounds, ...params)) {
    const key = 'D' + row.id, evidence = row.for_item !== null;
    const at = String(row.created_at), day = noteDay(at);
    const task = String(row.external_id);
    const group = groupOf(groups, { ...identity, key, deliverable: key, task, name: String(row.name), evidence });
    const version: Created = { kind: 'version', task, at, day, runNo: Number(row.run_id), version: Number(row.number),
      basedOn: row.previous as number | null, change: row.description as string | null, changes: null, pathOnly: 0 };
    group.versions.push(version);
    if (row.based_on !== null) pending.set(Number(row.vid), { version, base: Number(row.based_on) });
    yield;
  }
}

function* collect(db: DatabaseSync, input: AnalysisStatsInput, caller: Caller, defaultZone: string) {
  const { readScope } = authorize(db, caller, { name: 'task.list' }, { task: null, quote: null });
  const project = analysisProject(input.project, readScope), projects = projectIds(db, project, readScope);
  const zone = input.timeZone ?? defaultZone, date = calendar(zone), today = date(Date.now());
  const created = db.prepare('SELECT min(t.created_at) first ' + scopedTasks).get(projects)?.first;
  const head = makeHead(project, zone, today, created ? date(Date.parse(String(created))) : null, input);
  let firstDay: string | null = null;
  function noteDay(at: string) {
    const day = date(Date.parse(at));
    if (!firstDay || day < firstDay) firstDay = day;
    return day;
  }
  // SQLite normalizes both recorded UTC formats. Use the same civil-day boundaries as the other analyses.
  const bounds = {
    start: (endOfDay(addAnalysisDays(head.period.from, -1), date) + 1) / 1000,
    end: Math.floor(endOfDay(head.period.to, date) / 1000),
  };
  const groups = new Map<string, Group>(), context = { input, projects, groups, bounds, noteDay };
  if (input.records !== 'versions') yield* readVerdicts(db, context);
  const pending: Comparisons = new Map();
  if (input.by === 'deliverable' && (!input.records || input.records === 'versions'))
    yield* readVersions(db, context, pending);
  const active: Selected[] = [], runs = new Set<number>();
  for (const raw of groups.values()) {
    const group = inPeriod(raw, head.period, input.records);
    if (!group.versions.length && !group.verdicts.length) continue;
    active.push(group);
    if (input.records) {
      const window = new Set(sourcePage(input, head, group).rows);
      for (const v of window) if (v.runNo !== null) runs.add(v.runNo);
      for (const [id, { version }] of pending) if (!window.has(version)) pending.delete(id);
      continue;
    }
    for (const v of group.versions) runs.add(v.runNo);
    if (input.by !== 'deliverable')
      for (const v of group.verdicts) if (v.runNo !== null) runs.add(v.runNo);
    for (const trail of group.trails) for (const v of trail) if (v.runNo !== null) runs.add(v.runNo);
    yield;
  }
  yield* compareVersions(db, pending);
  const shares = yield* readShares(db, runs);
  return { head, firstDay, active, shares };
}

/** Authorization, historical pins, usage divisors and version comparisons share one read snapshot. */
export async function readStats(root: string, input: AnalysisStatsInput, caller: Caller, defaultZone: string) {
  const store = new ControlStore(root, { busyTimeoutMs: 10_000 }, true), slices = new Slices();
  try {
    const { head, firstDay, active, shares } = await store.readAsync(() => slices.finish(collect(store.connection, input, caller, defaultZone)));
    return await slices.finish(statsView(input, head, firstDay, active, shares));
  } finally { store.close(); }
}
