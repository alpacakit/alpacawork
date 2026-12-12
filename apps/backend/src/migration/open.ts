/**
 * End verification mode and begin normal writable operation (`alpacawork migrate open`).
 * Uses the exact same transition as the Web UI "Start using" button (`POST /api/migration/open`).
 * Human-only: strictly refused inside an alpacawork Run (both live-server and offline paths).
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { RESTORE_HEADER } from '@alpacawork/contract/recovery';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { restoreId } from '../release/journal.js';
import { assertNotInsideRun, probeLocalServer, resolveMigrationTarget } from './resolve.js';
import { commitMigrationOpen } from './state.js';

export type MigrateOpenResult = {
  opened: true;
  workspace: string;
  openedAt: string;
  placedPriorDocs: string[];
  mode: 'live_server' | 'offline';
};

export async function runMigrateOpen(options: {
  workspace?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
} = {}): Promise<MigrateOpenResult> {
  const env = options.env ?? process.env;
  assertNotInsideRun(env, 'open');

  const resolved = resolveMigrationTarget(options);
  const workspace = resolve(resolved.workspace);

  const live = await probeLocalServer(workspace);
  if (live) {
    const response = await fetch(new URL('/api/migration/open', live.url), {
      method: 'POST',
      headers: {
        [RESTORE_HEADER]: restoreId(workspace),
        'X-Alpacawork-Op-Id': randomUUID(),
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const body = await response.json() as { error?: { message?: string } };
        if (body?.error?.message) detail = body.error.message;
      } catch { /* keep HTTP status */ }
      throw new Problem(
        response.status === 409 ? PROBLEM_CODE.conflict : PROBLEM_CODE.unavailable,
        `Failed to open workspace from verification mode: ${detail}`,
      );
    }
    const payload = await response.json() as { openedAt?: string; placedPriorDocs?: string[] };
    return {
      opened: true,
      workspace,
      openedAt: payload.openedAt ?? new Date().toISOString(),
      placedPriorDocs: Array.isArray(payload.placedPriorDocs) ? payload.placedPriorDocs : [],
      mode: 'live_server',
    };
  }

  const result = commitMigrationOpen(workspace);
  return {
    opened: true,
    workspace,
    openedAt: result.openedAt,
    placedPriorDocs: result.placedPriorDocs,
    mode: 'offline',
  };
}
