/** Resolve and project the failure of a Run. */
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_FILES, runFolder, type ReadRunRecord } from '@alpacawork/contract/run';
import type { RunAvailability, RunFailure } from '@alpacawork/contract/run-failure';
import { runtimeAdapter } from '../agents/registry.js';

const observed = new Map<string, { file: string; failure: RunFailure | undefined }>();
const OBSERVED_LIMIT = 1024;

/** A Run's recorded cause takes precedence. Its output can supply a missing reset for the same cause. */
export function runErrorCause(recorded: RunAvailability | undefined, read: RunAvailability | undefined): RunAvailability | undefined {
  if (!recorded) return read;
  return !recorded.resetsAt && read?.cause === recorded.cause && read.resetsAt ? { ...recorded, resetsAt: read.resetsAt } : recorded;
}

/** The recognized part of a failure, without its diagnostic message. */
export const failureAvailability = (failure: RunFailure | undefined): RunAvailability | undefined =>
  failure?.cause ? { cause: failure.cause, ...failure.resetsAt ? { resetsAt: failure.resetsAt } : {},
    ...failure.signIn ? { signIn: failure.signIn } : {} } : undefined;

/** Optional display enrichment only; never changes the stored Run or its outcome. */
export function readRunFailure(root: string, run: Pick<ReadRunRecord, 'id' | 'state' | 'reason' | 'session' | 'launch' | 'resumes'>): RunFailure | undefined {
  if (run.state !== 'failed' || (run.reason !== 'exit' && run.reason !== 'output')) return;
  const session = run.session?.id ?? null;
  const folder = runFolder(root, run.id), key = JSON.stringify([root, run.id, run.launch.adapter, session, run.resumes !== null]);
  let file: string;
  try {
    const stat = statSync(join(folder, RUN_FILES.stdout), { bigint: true });
    file = `${stat.dev}:${stat.ino}:${stat.nlink}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  } catch { return; }
  const known = observed.get(key);
  if (known?.file === file) return known.failure;
  const adapter = runtimeAdapter(run.launch.adapter);
  if (!adapter) return;
  const read = adapter.read({ mode: run.resumes === null ? 'start' : 'resume', session, compaction: null }, folder,
    { code: null, signal: null });
  // A conversation's diagnostic is the explanation when it owns one. Without a conversation, only the Run's own cut-off
  // or refusal may explain it: another conversation's diagnostic is not this Run's.
  const failure = session === null ? read.runFailure : read.failure ?? read.runFailure;
  observed.delete(key);
  observed.set(key, { file, failure });
  if (observed.size > OBSERVED_LIMIT) observed.delete(observed.keys().next().value!);
  return failure;
}
