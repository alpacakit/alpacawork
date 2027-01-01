import type { AnalysisFailureCause } from '@alpacawork/contract/analysis';
import type { RunAvailability, RunFailure } from '@alpacawork/contract/run-failure';
import type { FailureRecord } from './facts.js';

/** What the analysis counts a recognized cause as; null for one that does not say why, so the agent's own words are read. */
const countedAs = {
  model_limit: 'model_limit',
  weekly_limit: 'weekly_limit',
  session_limit: 'session_limit',
  usage_limit: 'usage_limit',
  model_capacity: 'overload',
  signed_out: 'authentication',
  agent_unavailable: null,
} as const satisfies Record<RunAvailability['cause'], AnalysisFailureCause | null>;

/** What a recognized cause is counted as, when it says enough by itself. */
export const recognizedCause = (failure: Pick<RunFailure, 'cause'> | undefined) => failure?.cause ? countedAs[failure.cause] : null;

const causePatterns: readonly [AnalysisFailureCause, RegExp][] = [
  ['authentication', /\b(?:401|403|unauthenticated|unauthorized|invalid_api_key|authentication required|invalid credentials|login required)\b/i],
  ['not_found', /\b(?:404|not_found|model_not_found|model not found)\b/i],
  ['safety', /\b(?:safety|content.filter|recitation|prohibited)\b/i],
  ['overload', /\b(?:429 overloaded|503|529|overload(?:ed)?|high demand|service unavailable)\b/i],
  ['cancelled', /\b(?:cancelled|canceled|aborted|sigint|sigterm)\b/i],
  ['timeout', /\b(?:timeout|timed out|deadline exceeded)\b/i],
  ['no_result', /\b(?:no result|empty output|missing result)\b/i],
];

export function failureCause(reason: FailureRecord['reason'], recorded?: RunAvailability, diagnostic?: RunFailure): AnalysisFailureCause {
  const recognized = recognizedCause(recorded) ?? recognizedCause(diagnostic);
  if (recognized) return recognized;
  const message = diagnostic?.message ?? '';
  for (const [code, pattern] of causePatterns) if (pattern.test(message)) return code;
  if (reason === 'timeout' || reason === 'launch') return reason;
  if (reason === 'output') return 'no_result';
  if (reason === 'stopped') return 'cancelled';
  return 'other';
}
