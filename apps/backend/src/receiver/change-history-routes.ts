import type { DatabaseSync } from 'node:sqlite';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  changeGroupInputSchema, historyListInputSchema, historyReadInputSchema, historyRestoreApplySchema, historyRestoreInputSchema, historySummaryInputSchema, historyUnreadInputSchema,
} from '@alpacawork/contract';
import { ControlStore } from '@alpacawork/db';
import { parseInput, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { SCREEN } from '../entries.js';
import { authorize, canReadHistoryScope, type Caller } from '../control/authorize.js';
import {
  applyChangeRestore, hasUnreadBefore, listChangeHistory, planChangeRestore, readChangeHistory, readChanges, readHistoryEntry, summarizeChangeHistory, withAutomationChanges,
} from '../control/change-history.js';
import { createGroup, deleteGroup, readGroup, readGroups, updateGroup, type StoredGroup } from '../control/change-groups.js';
import { entryFiles, readEntryFiles } from '../changes/entry-files.js';
import { describePath, groupPlaces, isLargePlace, isUnwatchable } from '../changes/places.js';
import { publishedProjectLocations } from '../control/project-settings.js';
import { operationFingerprint, withControlTransaction } from '../control/task-transition.js';
import type { Mutate } from './lifecycle.js';
import { jsonHeaders, requireOperationId } from './request-scope.js';

const wholeNumber = z.string().regex(/^-?\d+$/).transform(Number).pipe(z.number().int());
const sequence = wholeNumber.pipe(z.number().positive());
const querySchema = z.strictObject({
  ...historyListInputSchema.shape,
  madeByRun: sequence.optional(),
  from: wholeNumber.optional(),
  to: wholeNumber.optional(),
  group: sequence.optional(),
  limit: sequence.optional(),
}).pipe(historyListInputSchema);
const unreadQuerySchema = z.strictObject({
  ...historyUnreadInputSchema.shape,
  madeByRun: sequence.optional(),
  group: sequence.optional(),
  to: wholeNumber,
}).pipe(historyUnreadInputSchema);
const summaryQuerySchema = z.strictObject({
  ...historySummaryInputSchema.shape,
  madeByRun: sequence.optional(),
}).pipe(historySummaryInputSchema);
const headers = { ...jsonHeaders, 'Cache-Control': 'no-store' };
const prefix = '/api/change-history';
const SIZE_STANDS_MS = 10 * 60_000;
/** One opened line can stand for a busy day's changes, each naming its mark. */
const READ_LIMIT_BYTES = 1024 * 1024;

export function installChangeHistoryRoutes(api: Hono, options: {
  root: string;
  read: <T>(work: (db: DatabaseSync) => T) => T;
  caller: (request: Request) => Caller;
  callerIn: (db: DatabaseSync, request: Request) => Caller;
  readJson: (request: Request, limit?: number) => Promise<unknown>;
  mutate: Mutate;
  /** Whose files a group's skills and instructions are. */ home: string;
  /** A list was opened: files that changed unnoticed are looked for behind it. */ opened: () => void;
  /** What the groups show changed. */ regrouped: () => void;
  /** Changes were put back, each an entry of its own. */ restored: () => void;
  /** Entries were read, which every screen shows. */ readSome: () => void;
}) {
  const placesOf = (group: StoredGroup) => groupPlaces(group,
    { home: options.home, projects: Object.values(publishedProjectLocations(options.root)).filter(Boolean) }).map(place => place.path);
  const authorizeScreen = (db: DatabaseSync, caller: Caller) =>
    authorize(db, caller, SCREEN, { task: null, quote: null });
  const readForScreen = <T,>(request: Request, work: (db: DatabaseSync, caller: Caller) => T) => {
    const caller = options.caller(request);
    return options.read(db => {
      authorizeScreen(db, caller);
      return work(db, caller);
    });
  };

  api.get(prefix, c => {
    const input = parseInput(querySchema, c.req.query());
    const result = readForScreen(c.req.raw, (db, caller) => {
      const canRead = (scope: Parameters<typeof canReadHistoryScope>[2]) => canReadHistoryScope(db, caller, scope);
      const list = listChangeHistory(db, input, placesOf, canRead), { kind, target } = input;
      return kind === 'automation' && target !== undefined && list.entries.every(({ project }) => canRead({ kind, targetId: target, project }))
        ? withAutomationChanges(db, options.root, target, list) : list;
    });
    if (input.before === undefined) options.opened();
    return c.json(result, 200, headers);
  });
  api.get(`${prefix}/summary`, c => {
    const result = readForScreen(c.req.raw, db => summarizeChangeHistory(db, parseInput(summaryQuerySchema, c.req.query())));
    return c.json(result, 200, headers);
  });
  api.get(`${prefix}/unread`, c => {
    const input = parseInput(unreadQuerySchema, c.req.query());
    return c.json({ unread: readForScreen(c.req.raw, db => hasUnreadBefore(db, input, placesOf)) }, 200, headers);
  });
  api.get(`${prefix}/:seq`, c => {
    const result = readForScreen(c.req.raw, (db, caller) => readChangeHistory(db, options.root,
      parseInput(sequence, c.req.param('seq')), scope => canReadHistoryScope(db, caller, scope)));
    return c.json(result, 200, headers);
  });
  api.get(`${prefix}/:seq/files`, async c => {
    const group = parseInput(sequence.optional(), c.req.query('group'));
    const found = readForScreen(c.req.raw, (db, caller) => entryFiles(db,
      readHistoryEntry(db, parseInput(sequence, c.req.param('seq')), scope => canReadHistoryScope(db, caller, scope)),
      group === undefined ? null : placesOf(readGroup(db, group))));
    return c.json(await readEntryFiles(found), 200, headers);
  });
  api.post(`${prefix}/restore-plan`, async c => {
    readForScreen(c.req.raw, () => undefined);
    const input = parseInput(historyRestoreInputSchema, await options.readJson(c.req.raw));
    const result = readForScreen(c.req.raw, db => planChangeRestore(db, options.root, input));
    return c.json(result, 200, headers);
  });
  api.post(`${prefix}/restore`, async c => {
    readForScreen(c.req.raw, () => undefined);
    const input = parseInput(historyRestoreApplySchema, await options.readJson(c.req.raw));
    const opId = requireOperationId(c.req.header('x-alpacawork-op-id'));
    const result = await options.mutate(async () => {
      const store = new ControlStore(options.root);
      try {
        const receipt = await store.writeOperationAsync({
          opId, operation: 'change-history.restore', fingerprint: operationFingerprint(input),
        }, () => withControlTransaction(options.root, store.connection, tx => ({
          status: 200, body: applyChangeRestore(tx, options.root, input, options.callerIn(store.connection, c.req.raw)),
        })), () => {
          authorizeScreen(store.connection, options.callerIn(store.connection, c.req.raw));
        });
        return receipt.body;
      } finally {
        store.close();
      }
    });
    options.restored();
    return c.json(result, 200, headers);
  });

  const write = async (request: Request, operation: string, input: object, work: (db: DatabaseSync) => object | void) => {
    const opId = requireOperationId(request.headers.get('x-alpacawork-op-id') ?? undefined);
    return await options.mutate(() => {
      const store = new ControlStore(options.root);
      try {
        return store.writeOperation({ opId, operation, fingerprint: operationFingerprint(input) }, db => {
          authorizeScreen(db, options.callerIn(db, request));
          return { status: 200, body: work(db) ?? {} };
        }).body;
      } finally { store.close(); }
    });
  };
  api.post(`${prefix}/read`, async c => {
    const input = parseInput(historyReadInputSchema, await options.readJson(c.req.raw, READ_LIMIT_BYTES));
    const read = await write(c.req.raw, 'change-history.read', input, db => readChanges(db, input, placesOf));
    options.readSome();
    return c.json(read, 200, headers);
  });

  const groups = '/api/change-groups';
  /** Counting a folder's folders takes a walk through them, so an answer stands for a while. */
  const sizes = new Map<string, { until: number; large: Promise<boolean> }>();
  const large = (folder: string) => {
    const now = Date.now(), known = sizes.get(folder);
    if (known && now < known.until) return known.large;
    const counted = { until: now + SIZE_STANDS_MS, large: isLargePlace(folder) };
    for (const [path, { until }] of sizes) if (until <= now) sizes.delete(path);
    sizes.set(folder, counted);
    return counted.large;
  };
  const listGroups = async (request: Request) => ({ groups: await Promise.all(readForScreen(request, readGroups).map(async group =>
    ({ ...group, paths: await Promise.all(group.paths.map(path => describePath(path, options.home, large))) }))) });
  const readInput = async (request: Request) => {
    const input = parseInput(changeGroupInputSchema, await options.readJson(request)), path = input.paths?.find(each => isUnwatchable(each, options.home));
    if (path !== undefined) throw new Problem(PROBLEM_CODE.invalidInput, 'This place cannot be watched', { path }, { reason: { kind: 'change_group_place_not_watched' } });
    return input;
  };
  /** Every change to the groups answers with the groups as it left them. */
  const change = async (request: Request, input: object, work: (db: DatabaseSync) => void) => {
    await write(request, 'change-groups', input, work);
    options.regrouped();
    return listGroups(request);
  };
  api.get(groups, async c => c.json(await listGroups(c.req.raw), 200, headers));
  api.post(groups, async c => {
    const input = await readInput(c.req.raw);
    return c.json(await change(c.req.raw, input, db => { createGroup(db, input); }), 200, headers);
  });
  api.post(`${groups}/:id`, async c => {
    const id = parseInput(sequence, c.req.param('id')), input = await readInput(c.req.raw);
    return c.json(await change(c.req.raw, { id, input }, db => updateGroup(db, id, input)), 200, headers);
  });
  api.post(`${groups}/:id/delete`, async c => {
    const id = parseInput(sequence, c.req.param('id'));
    return c.json(await change(c.req.raw, { id }, db => deleteGroup(db, id)), 200, headers);
  });
}
