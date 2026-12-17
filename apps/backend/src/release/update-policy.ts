import { z } from 'zod';
import { newerNpmVersion } from './npm-registry.js';
import type { NpmCandidate } from './npm-records.js';

export const QUIET_MS = 60_000;
const HOUR = 3_600_000;

export function allowsAutomaticOperation(origin: 'auto' | 'manual', automatic: () => boolean): boolean {
  return origin === 'manual' || automatic();
}

/** A receiver remembers its one restart even when the failure record cannot be written. */
export function controllerRecovery() {
  let retriedOpId: string | null = null;
  return (opId: string, interrupted: boolean) => {
    if (!interrupted) return 'start';
    if (retriedOpId === opId) return 'fail';
    retriedOpId = opId;
    return 'retry';
  };
}

export function canAutoApply(input: { away: boolean; requiresNoRuns: boolean; runs: number; quietForMs: number }): boolean {
  return input.away && (!input.requiresNoRuns || input.runs === 0 && input.quietForMs >= QUIET_MS);
}

function elapsedSince(since: string | null, now: number, threshold: number): boolean {
  return since !== null && now - Date.parse(since) >= threshold;
}

export const waitingOver24h = (since: string | null, now: number) => elapsedSince(since, now, 24 * HOUR);
export const checkOverdue = (since: string | null, now: number) => elapsedSince(since, now, 48 * HOUR);

export type QuietPeriod = { sequence: number; since: number } | null;
export function observeQuiet(previous: QuietPeriod, sequence: number, runs: number, now: number): QuietPeriod {
  return runs > 0 ? null : previous?.sequence === sequence ? previous : { sequence, since: now };
}

export const updateFailureCategorySchema = z.enum(['network', 'disk', 'other']);
export const versionKeySchema = z.object({
  source: z.string(), packageName: z.string(), exactVersion: z.string(), edition: z.enum(['production', 'diagnostic']),
}).strict();
export const suppressedFailureSchema = z.object({
  key: versionKeySchema,
  category: updateFailureCategorySchema,
  at: z.iso.datetime(),
}).strict();
export type VersionKey = z.infer<typeof versionKeySchema>;
export type SuppressedFailure = z.infer<typeof suppressedFailureSchema>;

export function versionKey(candidate: NpmCandidate): VersionKey {
  return { source: candidate.facts.source, packageName: candidate.packageName,
    exactVersion: candidate.exactVersion, edition: candidate.edition };
}

export function sameVersion(a: VersionKey, b: VersionKey): boolean {
  return a.source === b.source && a.packageName === b.packageName && a.exactVersion === b.exactVersion && a.edition === b.edition;
}

export function clearsSuppressedFailure(failure: SuppressedFailure, candidate: VersionKey, origin: 'auto' | 'manual'): boolean {
  return origin === 'manual' || newerNpmVersion(candidate.exactVersion, failure.key.exactVersion);
}

export function acquisitionCategory(cause?: string, status?: number): z.infer<typeof updateFailureCategorySchema> {
  if (cause === 'ENOSPC') return 'disk';
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'deadline'].includes(cause ?? '') ||
      status !== undefined && (status >= 500 || status === 429)) return 'network';
  return 'other';
}
