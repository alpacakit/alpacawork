import type { DatabaseSync } from 'node:sqlite';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  historyListInputSchema, historyRestoreApplySchema, historyRestoreInputSchema, historySummaryInputSchema,
} from '@alpacawork/contract';
import { ControlStore } from '@alpacawork/db';
import { parseInput } from '@alpacawork/core';
import { SCREEN } from '../entries.js';
import { authorize, canReadHistoryScope, type Caller } from '../control/authorize.js';
import {
  applyChangeRestore, listChangeHistory, planChangeRestore, readChangeHistory, summarizeChangeHistory,
} from '../control/change-history.js';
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
  before: sequence.optional(),
  limit: sequence.optional(),
}).pipe(historyListInputSchema);
const summaryQuerySchema = z.strictObject({
  ...historySummaryInputSchema.shape,
  madeByRun: sequence.optional(),
}).pipe(historySummaryInputSchema);
const headers = { ...jsonHeaders, 'Cache-Control': 'no-store' };
const prefix = '/api/change-history';

export function installChangeHistoryRoutes(api: Hono, options: {
  root: string;
  read: <T>(work: (db: DatabaseSync) => T) => T;
  caller: (request: Request) => Caller;
  callerIn: (db: DatabaseSync, request: Request) => Caller;
  readJson: (request: Request) => Promise<unknown>;
  mutate: Mutate;
}) {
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
    const result = readForScreen(c.req.raw, db => listChangeHistory(db, parseInput(querySchema, c.req.query())));
    return c.json(result, 200, headers);
  });
  api.get(`${prefix}/summary`, c => {
    const result = readForScreen(c.req.raw, db => summarizeChangeHistory(db, parseInput(summaryQuerySchema, c.req.query())));
    return c.json(result, 200, headers);
  });
  api.get(`${prefix}/:seq`, c => {
    const result = readForScreen(c.req.raw, (db, caller) => readChangeHistory(db,
      parseInput(sequence, c.req.param('seq')), scope => canReadHistoryScope(db, caller, scope)));
    return c.json(result, 200, headers);
  });
  api.post(`${prefix}/restore-plan`, async c => {
    readForScreen(c.req.raw, () => undefined);
    const input = parseInput(historyRestoreInputSchema, await options.readJson(c.req.raw));
    const result = readForScreen(c.req.raw, db => planChangeRestore(db, input));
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
          status: 200, body: applyChangeRestore(tx, input, options.callerIn(store.connection, c.req.raw)),
        })), () => {
          authorizeScreen(store.connection, options.callerIn(store.connection, c.req.raw));
        });
        return receipt.body;
      } finally {
        store.close();
      }
    });
    return c.json(result, 200, headers);
  });
}
