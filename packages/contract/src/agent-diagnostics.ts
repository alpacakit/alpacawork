import { RUN_FAILURE_MESSAGE_LIMIT, type RunAvailability, type RunFailure } from './run-failure.js';
import { redactSecrets } from '@alpacawork/core';
/** Prepare an agent's error message for display. */
export function diagnosticFailure(value: unknown): Pick<RunFailure, 'message'> | undefined {
  if (typeof value !== 'string' || !value.trim()) return;
  // Redact the complete diagnostic before bounding it; truncation must not cut a credential before recognition.
  return { message: redactSecrets(value).trim().slice(0, RUN_FAILURE_MESSAGE_LIMIT) };
}

/**
 * A Run's recognized failure for the screen: what its end recorded (`availability`), with the reset its own output says
 * when the record has the same cause without one; else what its output says.
 */
export function runErrorCause(recorded: RunAvailability | undefined, read: RunAvailability | undefined): RunAvailability | undefined {
  if (!recorded) return read;
  return !recorded.resetsAt && read?.cause === recorded.cause && read.resetsAt ? { ...recorded, resetsAt: read.resetsAt } : recorded;
}

/** The recognized part of a failure: its cause and, for a limit, when it lifts; undefined when the cause is not known. */
export const failureAvailability = (failure: RunFailure | undefined): RunAvailability | undefined =>
  failure?.cause ? { cause: failure.cause, ...failure.resetsAt ? { resetsAt: failure.resetsAt } : {} } : undefined;
