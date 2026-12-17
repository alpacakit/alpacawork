/**
 * Single authoritative Owner for automation HTTP destination operations (`destinations.get` / `destinations.send`):
 * declared destination lookup, path confinement, HMAC signing, evidence redaction, and bounded retries.
 */
import { createHmac, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { AutomationOperationInput } from '@alpacawork/contract/automation-program';
import { withControlWrite } from '../control/task-transition.js';
import { restoreId } from '../release/journal.js';
import { wordsPrefix } from './bundle-events.js';
import { AlpacaworkError, type BundlePhase } from './bundle-ipc.js';
import {
  finishOperation, hasPreview, nextOrdinal, permit, reserveOperation, resolveOperationFault,
  type BundleOperationContext, type Evidence, type OperatorDependencies,
} from './bundle-operation-ledger.js';
import { HTTP_BODY_BYTES, HTTP_RESPONSE_BYTES, parseDestination, scrubHttpEvidence } from './http-config.js';
import { prepareHttp } from './http-transport.js';

type DestinationOperation = 'destinations.get' | 'destinations.send';
type Destination = { url: URL; host: string; signingKey: string; header: { name: string; value: string } | null; version: number };

const destinationHeaderSchema = z.strictObject({ name: z.string(), value: z.string() });

function readDeclaredDestination(
  root: string,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  name: DestinationOperation,
  to: string,
): Destination {
  if (!ctx.project) throw new AlpacaworkError('temporary', name, 'The destination is not configured', 'destination_missing');
  const row = db.prepare(`SELECT d.host,d.version,s.url,s.header,s.signing_key,s.version AS secret_version,s.restore_id
    FROM automation_destinations d JOIN automation_destination_secrets s USING(project_task_id,name)
    WHERE d.project_task_id=? AND d.name=?`).get(ctx.project.uuid, to);
  if (!row || row.version !== row.secret_version || row.restore_id !== restoreId(root)) {
    throw new AlpacaworkError('temporary', name, 'The destination is not configured', 'destination_missing');
  }
  let url: URL, header: Destination['header'];
  try {
    url = parseDestination(String(row.url));
    header = row.header === null ? null : destinationHeaderSchema.parse(JSON.parse(String(row.header)));
  } catch {
    throw new AlpacaworkError('temporary', name, 'Save the destination again before using it');
  }
  if (url.hostname !== row.host) throw new AlpacaworkError('temporary', name, 'Save the destination again before using it');
  return { url, header, version: Number(row.version), host: String(row.host), signingKey: String(row.signing_key) };
}

function destinationPath(destination: URL, path: string | undefined, name: DestinationOperation): URL {
  if (!path) return destination;
  const invalid = () => new AlpacaworkError('invalid', name, 'Use a path within the declared destination');
  const prefix = destination.pathname.endsWith('/') ? destination.pathname : destination.pathname + '/';
  const raw = path.split('?')[0]!;
  let decoded = raw;
  for (;;) {
    if (/[\\\x00-\x20\x7f#]/.test(decoded) || decoded.startsWith('//') ||
        decoded.split('/').some(part => part === '.' || part === '..')) throw invalid();
    let next: string;
    try { next = decodeURIComponent(decoded); }
    catch { if (decoded === raw) throw invalid(); break; }
    if (next === decoded) break;
    decoded = next;
  }
  if (raw !== decoded && decoded.includes('?')) throw invalid();
  if (path.includes('#') || /^[a-z][a-z0-9+.-]*:/i.test(path)) throw invalid();
  const base = new URL(destination);
  base.pathname = prefix;
  const url = new URL(path.replace(/^\//, ''), base);
  if (url.origin !== destination.origin || !url.pathname.startsWith(prefix) || url.hash) throw invalid();
  for (const [key, value] of destination.searchParams) {
    if (url.searchParams.has(key)) throw invalid();
    url.searchParams.append(key, value);
  }
  return url;
}

function scrubDestination(text: string, destination: Destination, url: URL, redactUrls = true): string {
  return scrubHttpEvidence(text, destination.url.href, destination.signingKey, {
    related: [url.href], credentials: destination.header ? [destination.header.value] : [], redactUrls,
  });
}

function destinationEvidence(value: unknown, destination: Destination, url: URL): unknown {
  if (typeof value === 'string') return scrubDestination(value, destination, url);
  if (Array.isArray(value)) return value.map(part => destinationEvidence(part, destination, url));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, part]) =>
    [scrubDestination(key, destination, url), destinationEvidence(part, destination, url)]));
}

function destinationHeaders(name: DestinationOperation, destination: Destination, id: string, body: string): Record<string, string> {
  const headers: Record<string, string> = destination.header ? { [destination.header.name]: destination.header.value } : {};
  if (name === 'destinations.send' && destination.signingKey) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', Buffer.from(destination.signingKey, 'base64'))
      .update(`${id}.${timestamp}.${body}`).digest('base64');
    Object.assign(headers, { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${signature}` });
  }
  return headers;
}

function retryDelay(retryAfter: number | undefined, attempt: number): number {
  return retryAfter === undefined ? 250 * (2 ** (attempt - 1)) : retryAfter * 1000;
}

export async function askDestination(
  root: string,
  ctx: BundleOperationContext,
  phase: BundlePhase,
  name: DestinationOperation,
  input: AutomationOperationInput<'destinations.get'> | AutomationOperationInput<'destinations.send'>,
  evidence: Evidence,
  deps: OperatorDependencies,
  signal: AbortSignal,
  failedBeforeReserve: { value: boolean },
): Promise<unknown> {
  if (!ctx.config.uses?.destinations?.includes(input.to)) {
    throw new AlpacaworkError('forbidden', name, 'Use a destination declared by this automation');
  }
  const { record, destination, url } = withControlWrite(root, (_tx, db) => {
    permit(ctx, db, phase, name, signal);
    let destination: Destination | null = null;
    try { destination = readDeclaredDestination(root, db, ctx, name, input.to); }
    catch (error) {
      if (!(error instanceof AlpacaworkError) || name !== 'destinations.send' || !hasPreview(ctx)) throw error;
    }
    const url = destinationPath(destination?.url ?? new URL('https://preview.invalid/'), input.path, name);
    const record = {
      ...evidence, name, id: randomUUID(), at: new Date(), ordinal: nextOrdinal(db, ctx),
      target: { ...evidence.target, host: destination?.host ?? null },
      input: destination ? destinationEvidence(evidence.input, destination, url) : evidence.input,
    };
    reserveOperation(db, ctx, record);
    return { record, destination, url };
  });
  failedBeforeReserve.value = false;
  let lastEvidence: unknown = null;
  try {
    if (record.replaced) {
      const result = { preview: true as const, status: null, body: null };
      withControlWrite(root, (_tx, db) => finishOperation(db, ctx, record, { value: result }));
      return result;
    }
    if (!destination) throw new Error('A real HTTP operation has no destination');
    const started = Date.now();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
    const body = 'body' in input && input.body !== undefined ? JSON.stringify(input.body) : '';
    const method = name === 'destinations.get' ? 'GET' : 'method' in input ? input.method ?? 'POST' : 'POST';
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (deadline.aborted) throw new AlpacaworkError('temporary', name, 'The destination did not answer within one minute');
      // Resolve and authorize again before every request, including after a retry delay.
      const prepared = await (deps.prepareHttp ?? prepareHttp)(url.href, deadline);
      withControlWrite(root, (_tx, db) => {
        permit(ctx, db, phase, name, signal);
        if (readDeclaredDestination(root, db, ctx, name, input.to).version !== destination.version) {
          throw new AlpacaworkError('temporary', name, 'The destination changed before the request');
        }
      });
      if (deadline.aborted) throw new AlpacaworkError('temporary', name, 'The destination did not answer within one minute');
      const outcome = 'send' in prepared
        ? await prepared.send(body, destinationHeaders(name, destination, record.id, body),
            { method, responseBytes: HTTP_BODY_BYTES + 1, signal: deadline })
        : prepared;
      if (outcome.kind === 'invalid_destination') {
        throw new AlpacaworkError('temporary', name, 'Save a reachable HTTPS destination');
      }
      if (outcome.kind === 'unknown' && name === 'destinations.send') {
        throw new AlpacaworkError('unknown_result', name, 'The delivery could not be confirmed');
      }
      if (outcome.kind === 'response') {
        lastEvidence = {
          status: outcome.status,
          body: outcome.body === null ? null
            : wordsPrefix(scrubDestination(outcome.body, destination, url), HTTP_RESPONSE_BYTES).text,
        };
        if (outcome.status !== 429 && outcome.status < 500) {
          const responseBody = outcome.body === null ? null
            : wordsPrefix(scrubDestination(outcome.body, destination, url, false), HTTP_BODY_BYTES).text;
          const value = name === 'destinations.send'
            ? { preview: false as const, status: outcome.status, body: responseBody }
            : { status: outcome.status, body: responseBody };
          withControlWrite(root, (_tx, db) => finishOperation(db, ctx, record, { value, evidence: lastEvidence }));
          return value;
        }
      }
      const pause = retryDelay(outcome.kind === 'response' ? outcome.retryAfter : undefined, attempt);
      if (attempt === 3 || Date.now() - started + pause >= 60_000) {
        throw new AlpacaworkError('temporary', name, 'The destination could not complete the request');
      }
      try { await sleep(pause, undefined, { signal: deadline }); }
      catch { throw new AlpacaworkError('temporary', name, 'The request did not finish within one minute'); }
    }
    throw new Error('A finished destination request has no result');
  } catch (error) {
    const fault = resolveOperationFault(name, error, signal);
    withControlWrite(root, (_tx, db) => finishOperation(db, ctx, record, { value: null, evidence: lastEvidence }, fault.recordCode));
    throw fault;
  }
}
