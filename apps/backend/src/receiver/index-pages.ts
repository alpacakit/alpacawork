/** Closed pages and scoped search from a published frame. */
import { valuesText, type TaskValues } from '@alpacawork/contract';
import { closedPageScope, type ProjectionVersion, type TaskPageRowDTO,
  type TaskProjectedPageDTO, type TaskProjectedSearchDTO, type TaskRowDTO } from '@alpacawork/contract/control';
import { byMoved } from '@alpacawork/contract/moved';
import { PROBLEM_CODE, Problem } from '@alpacawork/core';
import { lineWithText, matchesTaskText } from '../control/task-views.js';
import { pageRow } from './task-reads.js';
import type { PublishedFrame } from './projection-contract.js';
import { aggregateRowFacts } from './row-facts.js';

/** An opaque page cursor's encoding. What it must hold, and the reason each reader refuses it, stay with that reader. */
const writeCursor = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

function readCursor(after: string, invalid: () => Problem): Record<string, unknown> {
  let cursor: unknown;
  try { cursor = JSON.parse(Buffer.from(after, 'base64url').toString('utf8')); }
  catch { throw invalid(); }
  if (!cursor || typeof cursor !== 'object') throw invalid();
  return cursor as Record<string, unknown>;
}

const invalidPageCursor = () => new Problem(PROBLEM_CODE.invalidInput, 'Invalid page cursor', undefined, { reason: { kind: 'invalid_page_cursor' } });

const invalidSearchCursor = () => new Problem(PROBLEM_CODE.invalidInput, 'Invalid search cursor', undefined, { reason: { kind: 'invalid_search_cursor' } });

/** The aggregate is the sole owner of descendant facts; closed pages and search rows add them here. */
function projectedRow(frame: PublishedFrame, id: string): TaskRowDTO {
  const derived = frame.derived(id);
  if (!derived) throw new Error(`Published Task has no derived row: ${id}`);
  return { ...derived.row,
    movedAt: frame.aggregate.movedAt(id), usageBelow: frame.aggregate.usageBelow(id), runsBelow: frame.aggregate.runsBelow(id).map(([run, at]) => [run, at]),
    rowFacts: aggregateRowFacts(derived, frame.aggregate) };
}
function projectedPageRow(frame: PublishedFrame, id: string): TaskPageRowDTO {
  const children = frame.aggregate.children(id);
  return pageRow({ children: children ? { [id]: children } : {} }, projectedRow(frame, id), new Map([[id, frame.aggregate.movedAt(id)]]));
}

/** Opaque pagination positions carry the resource's required version, never a digest of the whole result. */
const resourceVersion = (frame: PublishedFrame, kind: 'page' | 'search', scope: string) =>
  `${frame.generation}:${frame.requiredPv[kind][scope] ?? 0}`;

export class ProjectedPages {
  private generation: string | undefined;
  private readonly searches = new Map<string, { scope: string; version: string; sourcePv: ProjectionVersion; ids: string[] }>();

  private invalidate(frame: PublishedFrame): void {
    if (this.generation !== frame.generation) {
      this.searches.clear();
      this.generation = frame.generation;
    }
    for (const [key, cached] of this.searches)
      if (cached.version !== resourceVersion(frame, 'search', cached.scope)) this.searches.delete(key);
  }

  private scope(frame: PublishedFrame, scope: string | null): void {
    if (scope !== null && !frame.records.shelf().listed.has(scope))
      throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist', { task: scope }, { reason: { kind: 'project_does_not_exist' } });
  }

  /** No page-wide rebuilding: the aggregate already holds the order; make only the requested rows. */
  page(frame: PublishedFrame, kind: 'finished' | 'shelved', parent: string | null, scope: string | null, after?: string, limit = 20): TaskProjectedPageDTO {
    this.scope(frame, scope);
    if (parent !== null && !frame.records.bundle(parent))
      throw new Problem(PROBLEM_CODE.notFound, 'Parent Task does not exist', { task: parent }, { reason: { kind: 'parent_task_does_not_exist' } });
    const name = closedPageScope(kind, parent, parent === null ? scope : null);
    const order = frame.aggregate.page(name), version = resourceVersion(frame, 'page', name);
    let start = 0;
    if (after) {
      const cursor = readCursor(after, invalidPageCursor);
      if (typeof cursor.id !== 'string' || cursor.scope !== name || typeof cursor.version !== 'string') throw invalidPageCursor();
      if (cursor.version !== version) throw new Problem(PROBLEM_CODE.conflict, 'Page changed; read from the first page', undefined,
        { reason: { kind: 'page_changed_read_from_first_page' } });
      const position = order.indexOf(cursor.id);
      if (position < 0) throw invalidPageCursor();
      start = position + 1;
    }
    const page = order.slice(start, start + limit);
    return { generation: frame.generation, sourcePv: frame.pv, rows: page.map(id => projectedPageRow(frame, id)),
      total: order.length, nextAfter: page.length && start + page.length < order.length
        ? writeCursor({ scope: name, version, id: page.at(-1)! }) : null };
  }

  finished(frame: PublishedFrame, parent: string | null, scope: string | null, after?: string, limit = 20): TaskProjectedPageDTO {
    return this.page(frame, 'finished', parent, scope, after, limit);
  }

  shelved(frame: PublishedFrame, scope: string | null, after?: string, limit = 20): TaskProjectedPageDTO {
    return this.page(frame, 'shelved', null, scope, after, limit);
  }

  /** Search only indexes matching IDs and their order; rows and ancestor facts are made for the returned page. */
  search(frame: PublishedFrame, text: string, scope: string | null, after?: string, limit = 40): TaskProjectedSearchDTO {
    this.scope(frame, scope); this.invalidate(frame);
    const name = scope ?? 'root', key = JSON.stringify([name, text]), records = frame.records;
    let prepared = this.searches.get(key);
    if (!prepared) {
      const moved = new Map<string, number>(), shelf = records.shelf();
      const found: { id: string }[] = [];
      for (const id of scope === null ? records.taskIds() : records.subtree(scope)) {
        const task = records.bundle(id)?.task;
        if (!task || !shelf.listed.has(records.projectOf(id)) ||
          !matchesTaskText(text, [id, task.meta.title, valuesText(task.values as TaskValues)])) continue;
        found.push({ id }); moved.set(id, frame.aggregate.movedAt(id));
      }
      prepared = { scope: name, version: resourceVersion(frame, 'search', name), sourcePv: frame.pv,
        ids: found.sort(byMoved(moved)).map(task => task.id) };
      this.searches.set(key, prepared);
      if (this.searches.size > 16) this.searches.delete(this.searches.keys().next().value!);
    }
    const version = JSON.stringify([prepared.version, text, scope]);
    let start = 0;
    if (after) {
      const cursor = readCursor(after, invalidSearchCursor);
      if (typeof cursor.id !== 'string' || typeof cursor.version !== 'string' || typeof cursor.generation !== 'string') throw invalidSearchCursor();
      if (cursor.generation !== frame.generation || cursor.version !== version)
        throw new Problem(PROBLEM_CODE.conflict, 'Search changed; read from the first page', undefined,
          { reason: { kind: 'search_changed_read_from_first_page' } });
      const position = prepared.ids.indexOf(cursor.id);
      if (position < 0) throw invalidSearchCursor();
      start = position + 1;
    }
    const ids = prepared.ids.slice(start, start + limit), ancestors = new Set(ids.flatMap(id => records.ancestors(id)));
    const lines: Record<string, string> = {};
    for (const id of ids) {
      const task = records.bundle(id)!.task;
      if (!matchesTaskText(text, [id, task.meta.title])) lines[id] = lineWithText(text, task.values as TaskValues);
    }
    return { generation: frame.generation, sourcePv: prepared.sourcePv, rows: ids.map(id => projectedPageRow(frame, id)),
      ancestors: [...ancestors].map(id => projectedPageRow(frame, id)), lines, total: prepared.ids.length,
      nextAfter: ids.length && start + ids.length < prepared.ids.length
        ? writeCursor({ generation: frame.generation, version, id: ids.at(-1)! }) : null };
  }
}
