import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { countedRunTokens, fileKind, type DeliverableOverviewTurn, isDeliverableItem, type RunWorkSummary } from '@alpacawork/contract';
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { acceptsDiffInput, DIFF_LIMITS, REPORT_DIFF_COMMANDS, REPORT_DIFF_SECONDS } from '@alpacawork/contract/report-diff';
import { conversationChangesByRun, isTaskRun, recordedConversationChanges, runtimeRunRecordSchema, runRecordSchema, summarizeRunConversation } from '@alpacawork/contract/run';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { ControlStore } from '@alpacawork/db';
import { authorize, type Caller } from './authorize.js';
import { checklistVersionResults, eventsOf, foldChecklist, type ChecklistVersionResult } from './checklist-events.js';
import { readDeliverableFile } from './deliverable-blobs.js';
import { deliverableCheckCount, partBoundVersionReader, partBoundVersions } from './deliverable-checks-read.js';
import { classifyPair, comparedRole, earlierOf, effectiveStatus } from './deliverable-compare.js';
import { commitDiffInRegisteredRepositories } from './deliverable-git-diff.js';
import { filePartFromRow, filePartPullRequest, filePartReportDiff, type FilePartPullRequestCache, type FilePartReportDiffCache } from './deliverable-git-history.js';
import { isThumbnailPart, taskDeliverableSummaries, type DeliverableFilter } from './deliverable-summaries.js';
import { partsOf, type Part } from './deliverable-versions.js';
import { githubPullRequestReference } from '../git-references.js';

export function owner(db: DatabaseSync, id: number) {
  const row = db.prepare('SELECT t.external_id FROM deliverables d JOIN tasks t ON t.id=d.task_id WHERE d.id=?').get(id);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Deliverable does not exist');
  return String(row.external_id);
}

function checkRead(db: DatabaseSync, caller: Caller, id: number) {
  authorize(db, caller, { name: 'task.read' }, { task: owner(db, id), quote: null });
}

export function listDeliverables(store: ControlStore, caller: Caller, task: string, filter: DeliverableFilter = {}) {
  return store.read(db => {
    authorize(db, caller, { name: 'task.read' }, { task, quote: null });
    return taskDeliverableSummaries(db, task, filter);
  });
}

function positive(value: number) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Problem(PROBLEM_CODE.invalidInput, 'Expected a positive integer');
  return value;
}

function versionOf(db: DatabaseSync, id: number, number?: number) {
  const row = number === undefined
    ? db.prepare('SELECT * FROM deliverable_versions WHERE deliverable_id=? ORDER BY number DESC LIMIT 1').get(id)
    : db.prepare('SELECT * FROM deliverable_versions WHERE deliverable_id=? AND number=?').get(id, positive(number));
  if (!row && number !== undefined) throw new Problem(PROBLEM_CODE.notFound, 'Version does not exist');
  return row ?? null;
}

const eventFields = 'e.seq,t.external_id AS task,e.item,e.kind,e.at,e.run_id,e.because,e.detail';
/**
 * One read's checklist folds, one per item it asks about: whether a verdict counted, and which one decides the item,
 * depends only on that item's events.
 */
function itemFolds(db: DatabaseSync) {
  const folds = new Map<string, { events: ReturnType<typeof eventsOf>; folded: ReturnType<typeof foldChecklist> }>();
  return (task: string, item: number) => {
    const key = `${task}:${item}`;
    const known = folds.get(key);
    if (known) return known;
    const events = eventsOf(db, task, item);
    const fold = { events, folded: foldChecklist(events) };
    folds.set(key, fold);
    return fold;
  };
}

type VerdictLink = { task: string; item: number; seq: number; role: string; versionId: number };

/**
 * Each item's final counted verdict on the versions it checked (subject links; evidence links carry no result), keyed
 * `task:item:versionId`, as `checklistVersionResults` decides it. Only the items that checked a version are folded.
 */
function linkResults(links: readonly VerdictLink[], foldOf: ReturnType<typeof itemFolds>) {
  const byItem = new Map<string, VerdictLink[]>();
  for (const link of links) {
    if (link.role !== 'subject') continue;
    const key = `${link.task}:${link.item}`;
    const itemLinks = byItem.get(key);
    if (itemLinks) itemLinks.push(link);
    else byItem.set(key, [link]);
  }
  const results = new Map<string, ChecklistVersionResult>();
  for (const itemLinks of byItem.values()) {
    const { task, item } = itemLinks[0]!;
    const { events, folded } = foldOf(task, item);
    for (const [version, result] of checklistVersionResults(events, itemLinks, folded)) results.set(`${task}:${version}`, result);
  }
  return results;
}

const linkOf = (row: Record<string, SQLOutputValue>): VerdictLink => ({ task: String(row.task_uuid), item: Number(row.item),
  seq: Number(row.seq), role: String(row.role), versionId: Number(row.version_id) });

function verdicts(db: DatabaseSync, versions: number[], foldOf = itemFolds(db)) {
  const byVersion = new Map<number, Record<string, unknown>[]>();
  if (!versions.length) return byVersion;
  const rows = db.prepare(`SELECT v.version_id,v.role,e.task_id AS task_uuid,${eventFields} FROM verdict_versions v
    JOIN checklist_events e ON e.seq=v.event_seq JOIN tasks t ON t.id=e.task_id
    WHERE v.version_id IN (SELECT value FROM json_each(?)) ORDER BY v.version_id,v.event_seq`).all(JSON.stringify(versions));
  const results = linkResults(rows.map(linkOf), foldOf);
  for (const row of rows) {
    const id = Number(row.version_id);
    const group = byVersion.get(id) ?? [];
    const { version_id, task_uuid, ...event } = row;
    const seq = Number(event.seq);
    const result = results.get(`${String(task_uuid)}:${Number(event.item)}:${id}`);
    const final = result?.seq === seq;
    group.push({ ...event, final, inEffect: final && result!.inEffect });
    byVersion.set(id, group);
  }
  return byVersion;
}

/**
 * The versions of a deliverable, older than `before` when given, that carry a verdict mark: a final counted result of
 * some checklist item, the same rule the marks in `verdicts` are drawn by. Only the items that checked those versions are read.
 */
function verdictMarkedVersions(db: DatabaseSync, id: number, before: number | undefined, foldOf: ReturnType<typeof itemFolds>): number[] {
  const links = db.prepare(`SELECT vv.version_id,vv.role,vv.event_seq AS seq,e.task_id AS task_uuid,e.item FROM verdict_versions vv
    JOIN deliverable_versions dv ON dv.id=vv.version_id JOIN checklist_events e ON e.seq=vv.event_seq
    WHERE dv.deliverable_id=? AND dv.number<? AND vv.role='subject'`).all(id, before ?? Number.MAX_SAFE_INTEGER).map(linkOf);
  return [...new Set([...linkResults(links, foldOf).keys()].map(key => Number(key.split(':').at(-1))))];
}

/** Counts of each version's final counted verdicts, reading only the link columns and kind. */
function verdictCounts(db: DatabaseSync, versions: number[], foldOf = itemFolds(db)) {
  const counts = new Map<number, { ok: number; ng: number }>();
  if (!versions.length) return counts;
  const rows = db.prepare(`SELECT v.version_id,v.role,e.task_id AS task_uuid,e.item,e.seq,e.kind FROM verdict_versions v
    JOIN checklist_events e ON e.seq=v.event_seq
    WHERE v.version_id IN (SELECT value FROM json_each(?)) ORDER BY v.version_id,v.event_seq`).all(JSON.stringify(versions));
  const results = linkResults(rows.map(linkOf), foldOf);
  for (const row of rows) {
    if (row.role !== 'subject') continue;
    const id = Number(row.version_id);
    const result = results.get(`${String(row.task_uuid)}:${Number(row.item)}:${id}`);
    if (result?.seq !== Number(row.seq)) continue;
    const count = counts.get(id) ?? { ok: 0, ng: 0 };
    if (row.kind === 'ok') count.ok++;
    else if (row.kind === 'ng') count.ng++;
    counts.set(id, count);
  }
  return counts;
}

/** Work facts belong to the Run that produced the version. */
export function deliverableRunMetadata(db: DatabaseSync, runId: number): RunWorkSummary | null {
  const row = db.prepare('SELECT record FROM runs WHERE id=?').get(runId);
  if (!row) return null;
  const run = runtimeRunRecordSchema.parse(JSON.parse(String(row.record)));
  let conversation: RunWorkSummary['conversation'] = null;
  if (isTaskRun(run)) {
    const placementRuns = db.prepare('SELECT id, record FROM runs WHERE placement_id=? ORDER BY id').all(run.placementId)
      .map(row => Number(row.id) === runId ? run : runRecordSchema.parse(JSON.parse(String(row.record))));
    const changes = recordedConversationChanges(placementRuns);
    conversation = summarizeRunConversation(conversationChangesByRun(changes), run.id);
  }
  return { id: run.id, agent: run.agent, ...launchModelAndEffort(run.launch),
    startedAt: run.started_at, endedAt: run.ended_at, tokens: countedRunTokens(run), conversation };
}

/** A whole file part that holds a prepared report diff names the pull request observed from its header. */
function withObservedPullRequests(root: string, parts: readonly Record<string, unknown>[]) {
  const cache: FilePartPullRequestCache = new Map();
  return parts.map(part => {
    if (part.kind !== 'file' || part.role !== 'whole' || typeof part.blob !== 'string') return part;
    const reference = filePartPullRequest(root, filePartFromRow(part), cache);
    return reference ? { ...part, observedPr: { ref: reference.ref, url: reference.url } } : part;
  });
}

export function readDeliverable(store: ControlStore, caller: Caller, id: number, number?: number) {
  const frame = store.read(db => {
    checkRead(db, caller, id);
    const deliverable = db.prepare(`SELECT d.id,t.external_id AS task_id,d.name,d.note,e.item AS for_item,
      d.created_at,d.created_run,d.dropped_at,d.drop_reason FROM deliverables d JOIN tasks t ON t.id=d.task_id
      LEFT JOIN checklist_events e ON e.seq=d.for_item WHERE d.id=?`).get(id)!;
    const version = versionOf(db, id, number);
    const checkCount = deliverableCheckCount(db, id);
    if (!version) return { deliverable, latest: null, version, parts: [], preceding: null, following: null,
      verdicts: [], addresses: [], checkCount, run: null };
    const key = Number(version.id), n = Number(version.number);
    const neighbor = (direction: 'preceding' | 'following') => {
      const order = direction === 'preceding' ? '<? ORDER BY number DESC' : '>? ORDER BY number ASC';
      const row = db.prepare(`SELECT number FROM deliverable_versions WHERE deliverable_id=? AND number${order} LIMIT 1`).get(id, n);
      return row ? Number(row.number) : null;
    };
    const latest = number === undefined ? n : Number(db.prepare(
      'SELECT max(number) AS n FROM deliverable_versions WHERE deliverable_id=?').get(id)!.n);
    const base = version.based_on === null ? null : db.prepare(
      'SELECT number FROM deliverable_versions WHERE id=?').get(version.based_on!)!.number;
    const rawParts = partsOf(db, key);
    const bound = partBoundVersions(db, id, rawParts);
    const parts: Record<string, unknown>[] = rawParts.map(part => ({ ...part, bound_version: bound.get(String(part.label)) ?? n }));
    return { deliverable, latest, version: { number: n, based_on: base, created_at: version.created_at,
      source: version.source, change: version.change, run_id: version.run_id }, parts, preceding: neighbor('preceding'), following: neighbor('following'),
      verdicts: verdicts(db, [key]).get(key) ?? [], addresses: db.prepare(`SELECT ${eventFields} FROM version_addresses a
        JOIN checklist_events e ON e.seq=a.event_seq JOIN tasks t ON t.id=e.task_id WHERE a.version_id=? ORDER BY a.event_seq`).all(key),
      checkCount,
      run: version.run_id === null ? null : deliverableRunMetadata(db, Number(version.run_id)) };
  });
  return { ...frame, parts: withObservedPullRequests(store.root, frame.parts) };
}

/**
 * The Git diff a stored commit or pull-request part names. The part is resolved and authorized like readDeliverable;
 * a PR reference reuses a saved report-diff file of the same PR in that version, and a commit is resolved to its fixed
 * OID in the Task's registered Git checkouts. Reading blobs and Git runs happen after the database read is released.
 */
export async function readDeliverableGitDiff(store: ControlStore, caller: Caller, id: number, number: number,
  label: string): Promise<string | null> {
  const target = store.read(db => {
    checkRead(db, caller, id);
    const version = versionOf(db, id, positive(number))!;
    const rows = partsOf(db, Number(version.id));
    const part = rows.find(row => String(row.label) === label);
    if (!part) throw new Problem(PROBLEM_CODE.notFound, 'Part does not exist');
    if (part.kind === 'pr') {
      const reference = githubPullRequestReference(String(part.ref ?? ''));
      return reference === null ? { kind: 'none' as const }
        : { kind: 'pr' as const, reference, files: rows.filter(row => row.kind === 'file' && row.role === 'whole').map(filePartFromRow) };
    }
    if (part.kind === 'commit') {
      return { kind: 'commit' as const, task: owner(db, id), ref: String(part.ref ?? ''),
        repo: part.repo === null ? null : String(part.repo) };
    }
    return { kind: 'none' as const };
  });
  if (target.kind === 'pr') {
    const cache: FilePartReportDiffCache = new Map();
    for (const candidate of target.files) {
      const found = filePartReportDiff(store.root, candidate, cache);
      if (found && found.reference.ref === target.reference.ref) return found.text;
    }
    return null;
  }
  if (target.kind === 'commit')
    return commitDiffInRegisteredRepositories(store.root, target.task, target.ref, target.repo);
  return null;
}

type VersionPage = { before?: number; limit?: number; only?: 'marked' | 'verdict'; selected?: number };

export function listDeliverableVersions(store: ControlStore, caller: Caller, id: number, options: VersionPage = {}) {
  return store.read(db => {
    checkRead(db, caller, id);
    const { before, only, selected, limit = 50 } = options;
    if (only !== undefined && only !== 'marked' && only !== 'verdict') throw new Problem(PROBLEM_CODE.invalidInput, 'Unknown version filter');
    const args: (number | string)[] = [id];
    const foldOf = itemFolds(db);
    let filter = '';
    if (before !== undefined) {
      filter += ' AND v.number<?';
      args.push(positive(before));
    }
    if (only === 'marked') {
      filter += ' AND (v.change IS NOT NULL OR EXISTS (SELECT 1 FROM verdict_versions WHERE version_id=v.id))';
    } else if (only === 'verdict') {
      filter += ' AND v.id IN (SELECT value FROM json_each(?))';
      args.push(JSON.stringify(verdictMarkedVersions(db, id, before, foldOf)));
    }
    const rows = db.prepare(`SELECT v.* FROM deliverable_versions v WHERE v.deliverable_id=?${filter}
      ORDER BY v.number DESC LIMIT ?`).all(...args, Math.min(positive(limit), 200));
    if (only === 'marked') {
      const pins = db.prepare(`SELECT * FROM deliverable_versions WHERE deliverable_id=?
        AND number IN (1,?,(SELECT max(number) FROM deliverable_versions WHERE deliverable_id=?))`)
        .all(id, selected === undefined ? 0 : positive(selected), id);
      const present = new Set(rows.map(row => row.number));
      rows.push(...pins.filter(row => !present.has(row.number)));
      rows.sort((a, b) => Number(b.number) - Number(a.number));
    }
    if (!rows.length) return [];
    const previews = versionPreviews(db, rows.map(row => Number(row.id)), foldOf);
    return rows.map(row => ({ key: Number(row.id), number: Number(row.number), created_at: String(row.created_at),
      source: String(row.source), run_id: row.run_id === null ? null : Number(row.run_id),
      change: row.change === null ? null : String(row.change), ...previews.get(Number(row.id))! }));
  });
}

function versionPreviews(db: DatabaseSync, ids: number[], foldOf = itemFolds(db)) {
  const counts = verdictCounts(db, ids, foldOf);
  const thumbnails = new Map<number, { thumbnail: string; thumbnail_version?: number }>();
  const previewVersions = new Map<string, number>();
  const firstBinding = partBoundVersionReader(db);
  const parts = db.prepare(`SELECT vp.version_id,v.number,v.deliverable_id,vp.part_id,vp.label,p.path,p.kind FROM version_parts vp
    JOIN deliverable_versions v ON v.id=vp.version_id
    JOIN deliverable_parts p ON p.id=vp.part_id
    WHERE vp.version_id IN (SELECT value FROM json_each(?)) AND vp.role='whole' AND p.kind='file'
    ORDER BY vp.version_id,vp.ordinal`).all(JSON.stringify(ids));
  for (const part of parts) {
    const key = Number(part.version_id);
    if (thumbnails.has(key) || !isThumbnailPart(part)) continue;
    const label = String(part.label), number = Number(part.number), id = Number(part.deliverable_id);
    // Carried parts share their first binding's URL with the image viewer.
    const group = `${part.deliverable_id}:${part.part_id}:${label}`;
    const origin = previewVersions.get(group) ?? firstBinding(id, label, part.part_id!) ?? number;
    previewVersions.set(group, origin);
    thumbnails.set(key, { thumbnail: label, ...(origin !== number && { thumbnail_version: origin }) });
  }
  return new Map(ids.map(id => [id, { ...(thumbnails.get(id) ?? { thumbnail: null }),
    verdict_counts: counts.get(id) ?? { ok: 0, ng: 0 } }]));
}

/** Version identities for an already authorized task list or selected deliverable. */
export function deliverableVersionSources(db: DatabaseSync, ids: number[]) {
  return db.prepare(`SELECT id,deliverable_id,number,created_at,run_id,change FROM deliverable_versions
    WHERE deliverable_id IN (SELECT value FROM json_each(?))
    ORDER BY deliverable_id,number DESC`).all(JSON.stringify(ids)).map(row => ({
      key: Number(row.id), id: Number(row.deliverable_id), number: Number(row.number),
      created_at: String(row.created_at), run_id: row.run_id === null ? null : Number(row.run_id),
      change: row.change === null ? null : String(row.change),
    }));
}

/** Only versions with a writer can carry projected turn metadata. */
export function taskVersionTurnSources(db: DatabaseSync, tasks: readonly string[] | null) {
  const owners = new Map<string, { key: number; created_at: string; run_id: number }[]>();
  if (tasks?.length === 0) return owners;
  const rows = db.prepare(`SELECT t.external_id AS task, v.id, v.run_id, v.created_at
    FROM deliverable_versions v JOIN deliverables d ON d.id=v.deliverable_id JOIN tasks t ON t.id=d.task_id
    WHERE v.run_id IS NOT NULL ${tasks ? 'AND t.external_id IN (SELECT value FROM json_each(?))' : ''}`);
  for (const row of rows.iterate(...(tasks ? [JSON.stringify(tasks)] : []))) {
    const task = String(row.task), versions = owners.get(task) ?? [];
    versions.push({ key: Number(row.id), created_at: String(row.created_at), run_id: Number(row.run_id) });
    owners.set(task, versions);
  }
  return owners;
}

export function taskTurnVersions(db: DatabaseSync, rows: ReturnType<typeof deliverableVersionSources>,
  turns: ReadonlyMap<number, DeliverableOverviewTurn>) {
  const seen = new Map<number, Set<number | null>>();
  const versions = rows.flatMap(({ key, id, number, created_at, change }) => {
    const turn = turns.get(key);
    if (!turn) return [];
    const used = seen.get(id) ?? new Set();
    if (used.has(turn.number)) return [];
    used.add(turn.number);
    seen.set(id, used);
    return [{ key, id, number, created_at, change, turn: turn.number }];
  });
  if (!versions.length) return new Map<number, never[]>();
  const previews = versionPreviews(db, versions.map(row => row.key));
  type Summary = Omit<(typeof versions)[number], 'key' | 'id'> & { thumbnail: string | null; thumbnail_version?: number; ng?: number };
  const byDeliverable = new Map<number, Summary[]>();
  for (const { key, id, ...version } of versions) {
    const list = byDeliverable.get(id) ?? [];
    const { verdict_counts: { ng }, ...preview } = previews.get(key)!;
    list.push({ ...version, ...preview, ...(ng > 0 && { ng }) });
    byDeliverable.set(id, list);
  }
  return byDeliverable;
}

/** Compare stored part identities against the latest version in the nearest earlier turn with this deliverable. */
export function itemChangesSincePreviousTurn(db: DatabaseSync, parts: readonly Record<string, unknown>[], current: number,
  turn: DeliverableOverviewTurn, versions: ReturnType<typeof deliverableVersionSources>,
  turns: ReadonlyMap<number, DeliverableOverviewTurn>) {
  let base: { key: number; number: number; turn: number } | undefined;
  for (const version of versions) {
    if (version.number >= current) continue;
    const previous = turns.get(version.key)?.number;
    if (previous != null && (turn.number === null || previous < turn.number) && previous > (base?.turn ?? 0))
      base = { key: version.key, number: version.number, turn: previous };
  }
  if (!base) return undefined;
  const before = new Map(db.prepare(`SELECT v.label,v.part_id,p.kind FROM version_parts v
    JOIN deliverable_parts p ON p.id=v.part_id WHERE v.version_id=? AND v.role='whole'`).all(base.key)
    .filter(row => isDeliverableItem(String(row.kind))).map(row => [String(row.label), row]));
  const changed: string[] = [], added: string[] = [];
  for (const part of parts) {
    if (part.role !== 'whole' || !isDeliverableItem(String(part.kind))) continue;
    const label = String(part.label);
    const previous = before.get(label);
    if (!previous) added.push(label);
    else if (previous.part_id !== part.part_id) changed.push(label);
  }
  return { base: base.number, turn: base.turn, changed, added };
}

function textCandidate(part: Part) {
  if (part.kind !== 'file') return false;
  const kind = fileKind(String(part.path));
  return kind === null || kind === 'diff';
}

function unifiedDiff(left: Buffer, right: Buffer) {
  for (const bytes of [left, right]) {
    if (bytes.includes(0) || !isUtf8(bytes)) return null;
    const text = bytes.toString();
    if (text.length > DIFF_LIMITS.sourceUnits || !acceptsDiffInput(text)) return null;
  }
  // Only fixed names reach the tool. Keep the temporary input private and outside the workspace.
  const cwd = mkdtempSync(join(tmpdir(), 'deliverable-diff-'));
  try {
    writeFileSync(join(cwd, 'before'), left, { mode: 0o600 });
    const result = spawnSync('diff', ['-u', '-L', 'before', '-L', 'after', 'before', '-'], {
      cwd, input: right, encoding: 'utf8', maxBuffer: DIFF_LIMITS.inputBytes,
      timeout: REPORT_DIFF_SECONDS * 1000 / REPORT_DIFF_COMMANDS,
    });
    return !result.error && result.status === 1 && acceptsDiffInput(result.stdout) ? result.stdout : null;
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

export function compareDeliverableVersions(store: ControlStore, caller: Caller, id: number, from: number, to: number,
  options: { only?: 'changed' } = {}) {
  if (options.only !== undefined && options.only !== 'changed') throw new Problem(PROBLEM_CODE.invalidInput, 'Unknown comparison filter');
  const compared = store.read(db => {
    checkRead(db, caller, id);
    const parts = (n: number) => {
      const version = versionOf(db, id, positive(n))!;
      return new Map(partsOf(db, Number(version.id)).map(part => [String(part.label), part]));
    };
    const leftAll = parts(from), rightAll = parts(to);
    const role = comparedRole([...leftAll.values()], [...rightAll.values()]);
    const left = new Map([...leftAll].filter(([, part]) => part.role === role));
    const right = new Map([...rightAll].filter(([, part]) => part.role === role));
    const fits = (part: Part) => Number(part.bytes) <= DIFF_LIMITS.inputBytes;
    // Keep to-version ordinal order; removed parts follow in from-version order.
    const labels = [...right.keys(), ...[...left.keys()].filter(label => !right.has(label))];
    const basePairs = labels.map(label => {
      const a = left.get(label) ?? null, b = right.get(label) ?? null;
      const status = classifyPair(a, b);
      const compare = status === 'changed' && !!a && !!b && textCandidate(a) && textCandidate(b) && fits(a) && fits(b);
      return { label, status, from: a, to: b, compare };
    });
    const added = basePairs.filter(pair => pair.status === 'added').map(pair => pair.label);
    const earlier = earlierOf(db, id, from, to, role, added, right);
    const summary = { changed: 0, added: 0, removed: 0, unchanged: 0 };
    const pairs = basePairs.map(pair => {
      if (pair.status !== 'added') {
        summary[pair.status]++;
        return pair;
      }
      const previous = earlier.get(pair.label) ?? null;
      summary[effectiveStatus(pair.status, previous)]++;
      return { ...pair, earlier: previous };
    });
    return { summary, pairs };
  });
  // Versions are immutable. Release the read transaction before verifying bytes and running diff.
  let remaining = REPORT_DIFF_COMMANDS;
  const parts = compared.pairs
    .filter(pair => options.only !== 'changed'
      || effectiveStatus(pair.status, 'earlier' in pair ? pair.earlier : null) !== 'unchanged')
    .map(({ compare, ...pair }) => {
      const diff = compare && remaining-- > 0 ? unifiedDiff(
        readDeliverableFile(store, caller, id, from, pair.label),
        readDeliverableFile(store, caller, id, to, pair.label)) : null;
      return { ...pair, diff };
    });
  return { id, from, to, summary: compared.summary, parts };
}
