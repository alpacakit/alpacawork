import { RUN_FAILURE_MESSAGE_LIMIT } from './run-failure.js';
import { redactSecrets } from '@alpacawork/core';
/** Prepare an agent's error message for display. */
export function diagnosticMessage(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return;
  // Redact the complete diagnostic before bounding it; truncation must not cut a credential before recognition.
  return redactSecrets(value).trim().slice(0, RUN_FAILURE_MESSAGE_LIMIT);
}
