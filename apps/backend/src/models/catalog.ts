import { AsyncResource } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ControlStore } from '@alpacawork/db';
import { z } from 'zod';

const URL = 'https://models.dev/api.json';
const FRESH_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 15 * 60 * 1000;
const price = z.number().nonnegative().optional();
const costs = z.object({ input: price, output: price, cache_read: price, cache_write: price });
const id = z.string().min(1);
const entry = z.object({
  id,
  cost: costs.optional(),
  limit: z.object({ input: price, context: price, output: price }).optional(),
  reasoning_options: z.array(z.object({ type: id, values: z.array(id).optional() })).optional(),
});
const provider = z.object({ id, models: z.record(id, entry).refine(models => Object.keys(models).length > 0) });
const catalogModel = z.strictObject({
  id, cost: costs.optional(), maxInput: price, maxOutput: price, efforts: z.array(id).optional(),
});
const catalogModels = z.array(catalogModel);
export type CatalogModel = z.infer<typeof catalogModel>;
export type CatalogVersion = ReturnType<typeof catalogVersion>;

function catalogVersion(row: Record<string, unknown>) {
  return {
    version: Number(row.version), fetchedAt: String(row.fetched_at), etag: row.etag as string | null,
    coverage: String(row.coverage), digest: String(row.digest), models: catalogModels.parse(JSON.parse(String(row.models))),
  };
}

export function latestCatalog(db: DatabaseSync) {
  const row = db.prepare('SELECT * FROM model_catalog_versions ORDER BY version DESC LIMIT 1').get();
  return row ? catalogVersion(row) : null;
}

export function catalogVersions(db: DatabaseSync) {
  return db.prepare('SELECT * FROM model_catalog_versions ORDER BY version').all().map(catalogVersion);
}

export function catalogChanges(versions: readonly CatalogVersion[]) {
  return versions.slice(1).flatMap((current, index) => {
    const before = new Map(versions[index]!.models.map(model => [model.id, model]));
    const after = new Map(current.models.map(model => [model.id, model]));
    return [...new Set([...before.keys(), ...after.keys()])].flatMap(id => {
      const old = before.get(id) ?? null, next = after.get(id) ?? null;
      return JSON.stringify(old) === JSON.stringify(next) ? [] :
        [{ version: current.version, at: current.fetchedAt, id, before: old, after: next }];
    });
  });
}

/** Keep only settings' candidates. A known provider with an empty or malformed models object is a failed refresh. */
function projectCatalog(raw: unknown, ids: readonly string[]): CatalogModel[] {
  const body = z.record(id, z.unknown()).parse(raw);
  const providers = new Map(['anthropic', 'openai'].map(key => [key, provider.parse(body[key])]));
  return ids.flatMap(key => {
    const split = key.indexOf('/');
    const name = key.slice(0, split), modelId = key.slice(split + 1);
    if (!providers.has(name) && Object.hasOwn(body, name)) providers.set(name, provider.parse(body[name]));
    const models = providers.get(name)?.models;
    if (!models || !Object.hasOwn(models, modelId)) return [];
    const model = models[modelId]!;
    if (model.id !== modelId) throw new Error('Catalog model ID does not match its key');
    return [{ id: key, cost: model.cost, maxInput: model.limit?.input ?? model.limit?.context,
      maxOutput: model.limit?.output, efforts: model.reasoning_options?.find(option => option.type === 'effort')?.values }];
  });
}

/** One fetch at a time per workspace. The cached version is usable while checking or after a failure. */
export class ModelCatalog {
  private checkedAt: number | null = null;
  private failure: string | null = null;
  private pending: Promise<void> | null = null;
  private checkedCoverage: string | null = null;

  constructor(private readonly write: <T>(action: (db: DatabaseSync) => T) => T,
    private readonly fetchCatalog = fetch, private readonly now = Date.now) {}

  check(enabled: boolean, previous: CatalogVersion | null, candidateIds: readonly string[]) {
    const ids = [...new Set(candidateIds)].sort();
    const coverage = JSON.stringify(ids);
    const now = this.now();
    const fresh = this.checkedAt !== null && now - this.checkedAt < (this.failure ? RETRY_MS : FRESH_MS) &&
      (this.failure !== null || this.checkedCoverage === coverage);
    if (!enabled || this.pending || fresh) return;
    this.pending = this.refresh(previous, ids, coverage).finally(() => { this.pending = null; });
  }

  status() {
    return { checkedAt: this.checkedAt === null ? null : new Date(this.checkedAt).toISOString(),
      failure: this.failure, checking: this.pending !== null };
  }

  settled() { return this.pending; }

  private async refresh(previous: CatalogVersion | null, ids: readonly string[], coverage: string) {
    try {
      const headers = { 'User-Agent': 'alpacawork-models', 'Accept-Encoding': 'gzip',
        ...(previous?.coverage === coverage && previous.etag ? { 'If-None-Match': previous.etag } : {}) };
      // Fetch decodes Content-Encoding before parsing JSON.
      const response = await this.fetchCatalog(URL, { headers, signal: AbortSignal.timeout(20_000), redirect: 'error' });
      if (response.status !== 304 || !('If-None-Match' in headers)) {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const models = JSON.stringify(projectCatalog(await response.json(), ids));
        const digest = createHash('sha256').update(models).digest('hex'), etag = response.headers.get('etag');
        this.write(db => {
          const current = latestCatalog(db);
          if (current?.digest === digest) {
            db.prepare('UPDATE model_catalog_versions SET etag=?,coverage=? WHERE version=?')
              .run(etag, coverage, current.version);
          } else {
            db.prepare('INSERT INTO model_catalog_versions(fetched_at,etag,coverage,digest,models) VALUES (?,?,?,?,?)')
              .run(new Date(this.now()).toISOString(), etag, coverage, digest, models);
          }
        });
      }
      this.failure = null;
    } catch (error) {
      this.failure = error instanceof z.ZodError ? 'Invalid models.dev catalog' :
        error instanceof Error ? error.message : String(error);
    } finally {
      this.checkedAt = this.now();
      this.checkedCoverage = coverage;
    }
  }
}

// A refresh can finish after the triggering admission's transaction has closed.
const background = new AsyncResource('ModelCatalog');
const monitors = new Map<string, ModelCatalog>();
export function modelCatalog(root: string) {
  let monitor = monitors.get(root);
  if (!monitor) {
    monitor = new ModelCatalog(action => {
      const store = new ControlStore(root, { busyTimeoutMs: 5000 });
      try { return store.write(action); } finally { store.close(); }
    });
    monitors.set(root, monitor);
  }
  return monitor;
}

export function checkCatalog(root: string, enabled: boolean, current: CatalogVersion | null, ids: readonly string[]) {
  const monitor = modelCatalog(root);
  background.runInAsyncScope(() => monitor.check(enabled, current, ids));
  return monitor.status();
}
