import type { AnalysisFailureCause } from '@alpacawork/contract/analysis';
import type { RunAvailability, RunFailure } from '@alpacawork/contract/run-failure';
import type { FailureRecord } from './facts.js';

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
  const cause = recorded && recorded.cause !== 'agent_unavailable' ? recorded.cause : diagnostic?.cause;
  switch (cause) {
    case 'model_limit': case 'weekly_limit': case 'session_limit': case 'usage_limit': return cause;
    case 'model_capacity': return 'overload';
    case 'signed_out': return 'authentication';
  }
  const message = diagnostic?.message ?? '';
  for (const [code, pattern] of causePatterns) if (pattern.test(message)) return code;
  if (reason === 'timeout' || reason === 'launch') return reason;
  if (reason === 'output') return 'no_result';
  if (reason === 'stopped') return 'cancelled';
  return 'other';
}
