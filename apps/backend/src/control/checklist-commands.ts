import type { CommandInput } from '@alpacawork/contract/commands';
import { checklistDeliverableReferences, linkDeliverable, recordVerdictVersions, type Evidence } from './deliverable-checks.js';
import type { DatabaseSync } from 'node:sqlite';
import { type CatalogCheck, type CheckPin, type ChecklistDefinition, type ChecklistItem, checklistNumber,
  type checklistAddInput, type checklistExcludeInput, type checklistReopenInput, type checklistOkInput,
  type checklistTestInput, type ChecklistWarning, foldSnippet, isSeatContinuation, type RequestPurpose } from '@alpacawork/contract';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import { serverText } from '@alpacawork/i18n/server';
import { now, type TaskActor } from '@alpacawork/raw';
import { runNumber } from '@alpacawork/contract/run';
import { TAKEN_REQUEST_INPUTS_SQL } from '@alpacawork/runs';
import type { z } from 'zod';
import { savedHistoryLocale } from '../receiver/person-state.js';
import type { Caller } from './authorize.js';
import { checkBegan, checkedSince, later } from './checks-under-way.js';
import { findChecks, requireCatalogFolder, similarCatalogChecks, validateCheckMethod } from './check-catalog.js';
import { appendChecklistEvent, checklistGroups, checklistItems, checklistSummary, eventsOf, foldChecklist,
  subjectVersionsOfEvent, type NewChecklistEvent } from './checklist-events.js';
import { TaskTransition, withControlWrite } from './task-transition.js';

type Input<T extends z.ZodType> = Omit<z.output<T>, 'task'>;
type Change =
  | { kind: 'add'; input: Input<typeof checklistAddInput> }
  | { kind: 'exclude'; input: Input<typeof checklistExcludeInput> }
  | { kind: 'reopen'; input: Input<typeof checklistReopenInput> }
  | { kind: 'ok' | 'ng'; input: Omit<Input<typeof checklistOkInput>, 'evidence'> & { evidence?: Evidence[] } }
  | { kind: 'test'; input: Input<typeof checklistTestInput> };

function checklistTask(db: DatabaseSync, task: string, write = false) {
  const row = db.prepare(`SELECT t.id, t.lifecycle, t.project_task_id, p.external_id AS project
    FROM tasks t JOIN tasks p ON p.id=t.project_task_id WHERE t.external_id=? AND t.kind='task'`).get(task);
  if (!row || write && row.lifecycle !== 'active')
    throw new Problem(PROBLEM_CODE.notFound, 'Checklist task does not exist or is unavailable', { task });
  return { uuid: String(row.id), projectUuid: String(row.project_task_id), project: String(row.project) };
}

function requireItem(items: readonly ChecklistItem[], id: string): ChecklistItem {
  const item = items.find(each => each.id === id);
  if (!item) throw new Problem(PROBLEM_CODE.notFound, 'Checklist item does not exist', { item: id });
  return item;
}

const reviewPins = (db: DatabaseSync, request: string) => db.prepare(
  'SELECT item,version,generation FROM checklist_reviews WHERE request_id=? ORDER BY item').all(request);

export function requestReviewItems(db: DatabaseSync, request: string): string[] {
  return reviewPins(db, request).map(row => 'C' + row.item);
}

const versionRefParts = (ref: string) => {
  const [deliverable, version] = ref.slice(1).split('@').map(Number);
  return { deliverable: deliverable!, version: version! };
};

function newerVersionWarning(deliverable: number, version: number, trigger: 'ok' | 'review'): ChecklistWarning {
  const ref = 'D' + deliverable + '@' + version;
  return {
    kind: 'newer_version_after_ng',
    deliverable: 'D' + deliverable,
    version,
    message: trigger === 'ok'
      ? `The last NG saw ${ref}, and --saw has no newer version of D${deliverable}. If it was fixed, add a new version with deliverable add --addresses ... before sending OK again.`
      : `The current NG saw ${ref}, and D${deliverable} has no newer version. If it was fixed, add a new version with deliverable add --addresses ... before requesting review again.`,
  };
}

function okVersionWarnings(db: DatabaseSync, folded: ReturnType<typeof foldChecklist>, item: number,
  saw: readonly string[]): ChecklistWarning[] {
  const ngSeq = folded.lastNgSeq.get(item);
  if (ngSeq === undefined) return [];
  const sawVersions = saw.map(versionRefParts);
  return subjectVersionsOfEvent(db, ngSeq)
    .filter(seen => !sawVersions.some(version => version.deliverable === seen.deliverable && version.version > seen.version))
    .map(seen => newerVersionWarning(seen.deliverable, seen.version, 'ok'));
}

/** Warnings for review requests on NG items whose NG saw a deliverable version with no newer version since. */
export function checklistReviewWarnings(db: DatabaseSync, task: string, ids: readonly string[]): ChecklistWarning[] {
  const { uuid } = checklistTask(db, task, true);
  const folded = foldChecklist(eventsOf(db, uuid));
  const newest = db.prepare('SELECT max(number) AS n FROM deliverable_versions WHERE deliverable_id=?');
  const warnings: ChecklistWarning[] = [];
  for (const id of new Set(ids)) {
    const item = folded.items.find(each => each.id === id);
    if (!item || item.status !== 'ng') continue;
    const ngSeq = folded.currentVerdictSeq.get(checklistNumber(id));
    if (ngSeq === undefined) continue;
    for (const seen of subjectVersionsOfEvent(db, ngSeq)) {
      const latest = Number(newest.get(seen.deliverable)?.n ?? 0);
      if (latest <= seen.version) warnings.push(newerVersionWarning(seen.deliverable, seen.version, 'review'));
    }
  }
  return warnings;
}

export function recordChecklistReview(db: DatabaseSync, request: string, task: string, ids: readonly string[]) {
  const { uuid } = checklistTask(db, task, true);
  const items = checklistItems(eventsOf(db, uuid));
  const insert = db.prepare('INSERT INTO checklist_reviews(request_id,item,version,generation) VALUES (?,?,?,?)');
  const reviewed: string[] = [];
  for (const id of new Set(ids)) {
    const item = requireItem(items, id);
    if (item.status === 'excluded' || item.how !== 'review')
      throw new Problem(PROBLEM_CODE.invalidInput, 'A review request names active independent review items', { item: id });
    insert.run(request, checklistNumber(id), item.version, item.generation);
    reviewed.push(id);
  }
  touchStarts(db, task);
  return checklistReviewWarnings(db, task, reviewed);
}

function touchItemSubjectDeliverables(db: DatabaseSync, taskUuid: string, item: number) {
  const rows = db.prepare(`SELECT DISTINCT dv.deliverable_id AS id
    FROM verdict_versions vv
    JOIN deliverable_versions dv ON dv.id=vv.version_id
    JOIN checklist_events e ON e.seq=vv.event_seq
    WHERE e.task_id=? AND e.item=? AND vv.role='subject'`).all(taskUuid, item);
  for (const row of rows) touch(db, { kind: 'deliverable', id: String(row.id) });
}

function receivedRequests(db: DatabaseSync, run: string) {
  const number = runNumber(run);
  return db.prepare(`SELECT q.id,q.purpose FROM runs delivered JOIN requests q ON q.id=delivered.request_id
    WHERE delivered.id=? OR delivered.id IN (${TAKEN_REQUEST_INPUTS_SQL})
    ORDER BY (delivered.id<>?) DESC,json_extract(delivered.record,'$.ended_at') DESC,delivered.id DESC`)
    .all(number, number, number);
}

function reviewPinsForRun(db: DatabaseSync, run: string, item: string): CheckPin[] {
  const select = db.prepare('SELECT version,generation FROM checklist_reviews WHERE request_id=? AND item=?');
  return receivedRequests(db, run).flatMap(request => {
    const row = select.get(request.id!, checklistNumber(item));
    return row ? [{ version: Number(row.version), generation: Number(row.generation) }] : [];
  });
}

/** The screen shows which checks are under way: their starts are part of what it reads of the list. */
const touchStarts = (db: DatabaseSync, task: string) => touch(db, { kind: 'checklist', id: task });

/** Records that the Run begins checking the items now. A start sent again before a result replaces the earlier one. */
export function startChecks(root: string, taskId: string, ids: readonly string[], caller: Extract<Caller, { kind: 'run' }>) {
  return withControlWrite(root, (_tx, db) => {
    const { uuid } = checklistTask(db, taskId, true);
    const items = checklistItems(eventsOf(db, uuid)), startedAt = now(), chosen = [...new Set(ids)];
    for (const id of chosen) {
      const item = requireItem(items, id);
      if (item.status === 'excluded') throw new Problem(PROBLEM_CODE.conflict, 'An excluded item cannot be checked', { item: id });
      db.prepare(`INSERT INTO checklist_starts(task_id,item,run_id,at) VALUES (?,?,?,?)
        ON CONFLICT(task_id,item,run_id) DO UPDATE SET at=excluded.at`).run(uuid, checklistNumber(id), runNumber(caller.runId), startedAt);
    }
    touchStarts(db, taskId);
    return { task: taskId, items: chosen, startedAt };
  });
}

/**
 * When the check behind a result began: the test's own start, or as `checkBegan` says. A check never reaches back past
 * what ended the one before (`checkedSince`), so a start sent is used once and a reviewer's second result on an item counts only the
 * time since the first.
 */
function checkStart(db: DatabaseSync, uuid: string, run: string, item: number, trial: { startedAt: string } | undefined,
  previousAt: string): string | undefined {
  if (trial) return trial.startedAt;
  const sent = db.prepare('SELECT at FROM checklist_starts WHERE task_id=? AND item=? AND run_id=?').get(uuid, item, runNumber(run));
  const review = db.prepare('SELECT q.submitted_at AS at FROM checklist_reviews r JOIN requests q ON q.id=r.request_id WHERE r.request_id=? AND r.item=?');
  const request = receivedRequests(db, run).map(each => review.get(each.id!, item)).find(row => row !== undefined);
  const launched = db.prepare("SELECT json_extract(record,'$.started_at') AS at FROM runs WHERE id=?").get(runNumber(run))?.at;
  const began = checkBegan({ ...(sent && { sent: String(sent.at) }),
    ...(request && launched && { review: { at: String(request.at), launchedAt: String(launched) } }) }, previousAt);
  return began && later(began, previousAt);
}

export function readChecklist(db: DatabaseSync, task: string, item?: string, caller?: Caller) {
  const { uuid } = checklistTask(db, task);
  const events = eventsOf(db, uuid, item === undefined ? undefined : checklistNumber(item));
  const items = checklistItems(events);
  if (item !== undefined) {
    const selected = requireItem(items, item);
    return { task, item: selected, events, ...checklistDeliverableReferences(db, uuid, checklistNumber(item)),
      review: caller?.kind === 'run' && caller.taskId === task ? reviewPinsForRun(db, caller.runId, item)[0] ?? null : null };
  }
  return { task, summary: checklistSummary(items), groups: checklistGroups(items) };
}

/** Only related Requests, decisions and answers can be cited. The admission supplies the original Request for all attempts. */
function cause(db: DatabaseSync, task: string, run: string, explicit: string | undefined): string | null {
  if (explicit === undefined) {
    const requests = receivedRequests(db, run);
    if (requests.length !== 1) return null;
    const request = requests[0]!;
    if (!isSeatContinuation(request.purpose as RequestPurpose)) return String(request.id);
    const rows = db.prepare(`SELECT DISTINCT CASE WHEN r.outcome='answer' THEN r.cause_log_id
        WHEN EXISTS (SELECT 1 FROM result_decisions x WHERE x.source_id=r.cause_log_id) THEN r.cause_log_id
        ELSE r.request_id END AS cause
      FROM return_deliveries d JOIN returns r ON r.id=d.return_id
      WHERE d.wake_request_id=? AND d.released_at IS NULL`).all(request.id!);
    return rows.length === 1 && rows[0]?.cause ? String(rows[0].cause) : null;
  }
  const related = db.prepare(`WITH RECURSIVE ancestry(id,parent_id) AS (
      SELECT id,parent_id FROM tasks WHERE id=?
      UNION ALL SELECT t.id,t.parent_id FROM tasks t JOIN ancestry a ON a.parent_id=t.id
    ), branch(id) AS (
      SELECT ? UNION ALL SELECT t.id FROM tasks t JOIN branch b ON b.id=t.parent_id
    ), scope(id) AS (SELECT id FROM ancestry UNION SELECT id FROM branch)
    SELECT 1 FROM task_log l WHERE l.id=? AND l.task_id IN (SELECT id FROM scope)
      AND (l.request_id IS NOT NULL OR l.kind IN ('answered','review_approved'))
    UNION ALL
    SELECT 1 FROM result_decisions d JOIN tasks t ON t.external_id=d.task_id
      WHERE (d.id=? OR d.source_id=?) AND t.id IN (SELECT id FROM scope)`)
    .get(task, task, explicit, explicit, explicit);
  if (!related) throw new Problem(PROBLEM_CODE.invalidInput, 'Cause must be a related decision, request or answer', { because: explicit });
  return explicit;
}

function instructionSource(db: DatabaseSync, because: string | null) {
  if (!because) return;
  const row = db.prepare(`SELECT l.id,l.task_id,l.kind,q.purpose,coalesce(q.submitted_at,l.at) AS at,
      CASE WHEN q.id IS NOT NULL OR json_extract(asked.entry,'$.askedTo') IS NULL
        THEN coalesce(q.author,json_extract(l.entry,'$.actor')) END AS actor
    FROM task_log l LEFT JOIN requests q ON q.id=l.request_id
    LEFT JOIN task_log_question link ON link.log_id=l.id
    LEFT JOIN task_log asked ON asked.id=link.question_log_id
    WHERE l.id=coalesce((SELECT source_id FROM result_decisions WHERE id=?),?)`).get(because, because);
  if (!row || row.kind !== 'answered' && (row.purpose === null || isSeatContinuation(row.purpose as RequestPurpose))) return;
  const actor: TaskActor | null = row.actor ? JSON.parse(String(row.actor)) : null;
  return { id: String(row.id), task: String(row.task_id), at: String(row.at),
    user: actor?.kind === 'human' || actor?.kind === 'main' && !!actor.quote };
}

function fromUser(db: DatabaseSync, source: ChecklistDefinition['source']): boolean {
  const authority = source.kind === 'catalog' ? source.authority : source;
  return authority?.kind === 'instruction' && instructionSource(db, authority.id)?.user === true;
}

const words = (value: string): Set<string> =>
  new Set([...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(foldSnippet(value))]
    .flatMap(part => part.isWordLike ? [part.segment] : []));
function similarItems(db: DatabaseSync, task: string, project: string, definition: ChecklistDefinition) {
  const wanted = words(definition.text);
  return db.prepare(`SELECT t.external_id AS task, e.item,e.detail FROM checklist_events e JOIN tasks t ON t.id=e.task_id
    WHERE t.project_task_id=? AND t.id!=? AND t.lifecycle='active' AND e.kind='added'
      AND json_extract(e.detail,'$.source.kind') IN ('policy','instruction','none')`).all(project, task)
    .flatMap(row => {
      const other: ChecklistDefinition = JSON.parse(String(row.detail));
      const score = definition.how === 'test'
        ? Number(other.how === 'test' && other.command === definition.command)
        : [...words(other.text)].filter(word => wanted.has(word)).length;
      return score ? [{ task: String(row.task), item: 'C' + row.item, text: other.text, score }] : [];
    }).sort((a, b) => b.score - a.score).slice(0, 5)
    .map(({ score: _score, ...suggestion }) => suggestion);
}

function definitions(db: DatabaseSync, project: string, input: Input<typeof checklistAddInput>, because: string | null,
  selected: readonly CatalogCheck[]): ChecklistDefinition[] {
  if (input.checks && !selected.length) return [];
  const origin = input.source === 'instruction' ? instructionSource(db, because) : undefined;
  if (input.source === 'instruction' && !origin)
    throw new Problem(PROBLEM_CODE.invalidInput, 'For an instruction source, cite its request or answer with --because');
  const authority = input.source && { kind: input.source, id: origin?.id ?? project };
  if (input.checks) return selected.map(check => {
    const { id, revision, catalogRevision, project, global, path, text, pass, how, howText, command } = check;
    if (how === 'test' && command === undefined && global)
      throw new Problem(PROBLEM_CODE.invalidInput, `Set this project's test command with checklist follow --to ${global.check} --command before adding the check`,
        { check: global.check });
    return { text, pass, how, ...(command === undefined ? {} : { command }), ...(howText && { howText }), path,
      source: { kind: 'catalog', check: id, project, revision, catalogRevision, ...(global && { global }), ...(authority && { authority }) } };
  });
  if (input.path) requireCatalogFolder(db, project, input.path);
  const definition: ChecklistDefinition = { text: input.text!, pass: input.pass!, how: input.how!,
    ...(input.command !== undefined && { command: input.command }), path: input.path ?? null,
    source: authority ?? { kind: 'none' } };
  validateCheckMethod(definition);
  return [definition];
}

function resultFor(db: DatabaseSync, caller: Extract<Caller, { kind: 'run' }>, item: ChecklistItem, change: Extract<Change,
  { kind: 'ok' | 'ng' | 'test' }>, api: boolean) {
  const { kind, input } = change;
  const exitCode = kind === 'test' ? change.input.exitCode : undefined;
  const passed = kind === 'ok' || exitCode === 0;
  const pins = item.how === 'review' ? reviewPinsForRun(db, caller.runId, item.id) : [];
  if (passed && item.how === 'review' && (caller.role !== 'worker' || !pins.length))
    throw new Problem(PROBLEM_CODE.forbidden, 'Only a member assigned this item in a review request can send OK');
  if (exitCode !== undefined && item.how !== 'test' || exitCode === undefined && passed && item.how === 'test')
    throw new Problem(PROBLEM_CODE.invalidInput, 'Send test results with task checklist test');
  if (api && (input.version === undefined || input.generation === undefined))
    throw new Problem(PROBLEM_CODE.invalidInput, 'Send the item version and generation at the start of the check');
  if ((input.version === undefined) !== (input.generation === undefined))
    throw new Problem(PROBLEM_CODE.invalidInput, 'Supply both the version and generation');
  const received = { version: input.version ?? item.version, generation: input.generation ?? item.generation };
  const pin = input.version === undefined ? pins[0] : pins.find(fixed =>
    fixed.version === received.version && fixed.generation === received.generation);
  if (pins.length && !pin)
    throw new Problem(PROBLEM_CODE.invalidInput, 'Use the version and generation fixed by the review request');
  const fixed = pin ?? received;
  if (fixed.version > item.version || fixed.generation > item.generation)
    throw new Problem(PROBLEM_CODE.invalidInput, 'Checklist result refers to a future version or generation');
  return { kind: passed ? 'ok' as const : 'ng' as const, detail: { ...fixed,
    receivedVersion: item.version, receivedGeneration: item.generation, how: item.how,
    via: api ? 'api' as const : kind, ...(input.note && { note: input.note }),
    ...(exitCode !== undefined && { exitCode }), ...(kind === 'test' && { trial: change.input.trial }) } };
}

export function writeChecklistLink(root: string, taskId: string,
  { item, deliverable, remove }: Omit<CommandInput<'task/checklist/link'>, 'task'>, caller: Extract<Caller, { kind: 'run' }>) {
  return withControlWrite(root, (_tx, db) => {
    const task = checklistTask(db, taskId, true);
    const added = db.prepare("SELECT seq FROM checklist_events WHERE task_id=? AND item=? AND kind='added'")
      .get(task.uuid, checklistNumber(item));
    if (!added) throw new Problem(PROBLEM_CODE.notFound, 'Checklist item does not exist');
    linkDeliverable(db, caller, Number(added.seq), Number(deliverable.slice(1)), !!remove, now(), runNumber(caller.runId));
    return readChecklist(db, taskId, item, caller);
  });
}

export function writeChecklist(root: string, taskId: string, change: Change, actor: TaskActor,
  caller: Extract<Caller, { kind: 'run' }>, opId: string, api = false) {
  return withControlWrite(root, (tx, db) => {
    const task = checklistTask(db, taskId, true);
    const at = now(), run = caller.runId;
    const { input } = change;
    const because = change.kind === 'exclude' && input.because === undefined ? null : cause(db, task.uuid, run, input.because);
    const events = eventsOf(db, task.uuid);
    const folded = foldChecklist(events);
    const items = folded.items;
    if (change.kind === 'add') {
      const activeFromCatalog = new Map<string, string>();
      for (const item of items) if (item.source.kind === 'catalog' && item.status !== 'excluded') {
        activeFromCatalog.set(item.source.check, item.id);
        if (item.source.global) activeFromCatalog.set(item.source.global.check, item.id);
      }
      const requested = [...new Set(change.input.checks ?? [])];
      const unresolved = requested.filter(check => !activeFromCatalog.has(check));
      const resolved = new Map((unresolved.length ? findChecks(db, task.project, unresolved) : []).map((check, index) => [unresolved[index]!, check]));
      const selected: CatalogCheck[] = [], alreadyAdded: { check: string; item: string }[] = [];
      let next = items.length + 1;
      for (const check of requested) {
        const definition = resolved.get(check);
        const existing = activeFromCatalog.get(check) ?? (definition && activeFromCatalog.get(definition.id)) ??
          (definition?.global && activeFromCatalog.get(definition.global.check));
        if (existing) {
          alreadyAdded.push({ check, item: existing });
          continue;
        }
        selected.push(definition!);
        const item = 'C' + (next + selected.length - 1);
        activeFromCatalog.set(definition!.id, item);
        if (definition!.global) activeFromCatalog.set(definition!.global.check, item);
      }
      const added = definitions(db, task.project, change.input, because, selected);
      for (const detail of added) appendChecklistEvent(db, task.uuid, { kind: 'added', item: next++, at, run, because, detail });
      return { ...readChecklist(db, taskId), ...(alreadyAdded.length > 0 && { alreadyAdded }), ...(change.input.new && added[0] &&
        { similar: similarItems(db, task.uuid, task.projectUuid, added[0]), similarChecks: similarCatalogChecks(db, task.project, added[0]) }) };
    }
    const item = requireItem(items, change.input.item);
    const identity = { item: checklistNumber(item.id), at, run, because };
    const current = { version: item.version, generation: item.generation };
    let event: NewChecklistEvent;
    if (change.kind === 'exclude') {
      if (item.status === 'excluded') throw new Problem(PROBLEM_CODE.conflict, 'Checklist item is already excluded');
      const added = events.find(event => event.kind === 'added' && event.item === identity.item)!;
      const approval = instructionSource(db, because);
      const approved = approval?.user && approval.task === task.uuid && approval.at > added.at;
      if (fromUser(db, item.source) && !approved)
        throw new Problem(PROBLEM_CODE.forbidden, 'Cite the user’s approval with --because before excluding a required instruction');
      const trigger = change.input.trigger ?? (approved ? 'instruction' : 'found');
      event = { ...identity, kind: 'excluded', detail: { ...current, reason: change.input.reason, trigger } };
      const t = serverText(savedHistoryLocale(root));
      new TaskTransition().appendRecord(tx, taskId, { id: opId, at, runId: run, actor, kind: 'reported',
        title: t('server:checklistHistory.itemExcluded', { item: item.id }),
        description: change.input.reason, fromState: null, toState: null,
        reason: { trigger: { code: trigger, fields: [item.id] } } });
    } else if (change.kind === 'reopen') {
      if (item.status === 'excluded') throw new Problem(PROBLEM_CODE.conflict, 'An excluded item cannot be reopened');
      event = { ...identity, kind: 'reopened', detail: current };
    } else {
      const { kind, detail } = resultFor(db, caller, item, change, api);
      const startedAt = checkStart(db, task.uuid, run, identity.item, detail.trial,
        checkedSince(events, folded.uncounted, identity.item, run));
      event = { ...identity, kind, detail: { ...detail, ...(startedAt !== undefined && { startedAt }) } };
    }
    const warnings = change.kind === 'ok' ? okVersionWarnings(db, folded, identity.item, change.input.saw ?? []) : [];
    const seq = appendChecklistEvent(db, task.uuid, event);
    if ((change.kind === 'ok' || change.kind === 'ng') && (change.input.saw?.length || change.input.evidence?.length)) {
      const added = events.find(entry => entry.kind === 'added' && entry.item === identity.item)!;
      recordVerdictVersions(db, caller, taskId, added.seq, seq, at, runNumber(run), change.input.saw ?? [], change.input.evidence ?? []);
    }
    touchItemSubjectDeliverables(db, task.uuid, identity.item);
    const detail = readChecklist(db, taskId, item.id, caller);
    return warnings.length ? { ...detail, warnings } : detail;
  });
}
