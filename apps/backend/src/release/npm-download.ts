/** Download only the confirmed tarball, without resolving the package again. */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { backendEntry } from '../app-paths.js';
import { npmArguments, npmEnvironment, runNpmProcess, type NpmProcessResult } from './npm-process.js';
import type { NpmMetadataRequest } from './npm-registry.js';

const response = z.union([z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().positive() }),
  z.object({ error: z.literal('download_limit') })]);

export async function downloadNpmTarball(request: NpmMetadataRequest, fixed: {
  tarball: string; integrity: string;
}, root: string, signal: AbortSignal, maxBytes: number): Promise<
  { ok: true; file: string; sha256: string; bytes: number } | Exclude<NpmProcessResult, {ok: true}> | { ok: false; kind: 'download_limit' }
> {
  const cwd = join(root, 'cwd'), file = join(root, 'verified.tgz');
  await mkdir(join(cwd, 'node_modules'), { recursive: true });
  const result = await runNpmProcess({ ...request, npmCli: backendEntry('release/npm-fetch'), cwd, signal,
    maxStdoutBytes: 4096, environment: npmEnvironment(request.environment, request.homeDirectory),
    args: [request.npmCli, fixed.tarball, fixed.integrity, file, String(maxBytes), ...npmArguments(request, root)] });
  if (result.ok === false) return result;
  const outcome = response.safeParse(JSON.parse(result.stdout));
  if (!outcome.success) return { ok: false, kind: 'process_failed' };
  if ('error' in outcome.data) return { ok: false, kind: outcome.data.error };
  return { ok: true, file, ...outcome.data };
}
