import { Worker } from 'node:worker_threads';
import type { AnalysisFailureCause } from '@alpacawork/contract/analysis';
import type { RunAvailability, RunFailure } from '@alpacawork/contract/run-failure';
import { backendEntry } from '../app-paths.js';
import { readRunFailure } from '../runs/error-cause.js';
import type { FactLaunch, FailureRecord } from './facts.js';
import type { Slices } from './slices.js';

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
  const cause = recorded?.cause ?? diagnostic?.cause;
  switch (cause) {
    case 'model_limit': case 'weekly_limit': case 'session_limit': case 'usage_limit': return cause;
    case 'model_capacity': return 'overload';
  }
  const message = diagnostic?.message ?? '';
  for (const [code, pattern] of causePatterns) if (pattern.test(message)) return code;
  if (reason === 'timeout' || reason === 'launch') return reason;
  if (reason === 'output') return 'no_result';
  if (reason === 'stopped') return 'cancelled';
  return 'other';
}

export function readFailureCause(root: string, failure: FailureRecord): AnalysisFailureCause {
  // A recognized availability is authoritative for limits and capacity. Fall back to the adapter's diagnostic.
  const availability = failure.availability;
  const diagnostic = availability && availability.cause !== 'agent_unavailable' ? undefined : readRunFailure(root, failure);
  return failureCause(failure.reason, availability, diagnostic);
}

export async function failureCauses(root: string, runs: Iterable<FactLaunch>, slices: Slices) {
  const causes = new Map<string, AnalysisFailureCause>(), diagnostics: FailureRecord[] = [];
  for (const { failure } of runs) {
    if (slices.due) await slices.pause();
    if (!failure) continue;
    const { availability, reason } = failure;
    if ((reason === 'exit' || reason === 'output') && (!availability || availability.cause === 'agent_unavailable'))
      diagnostics.push(failure);
    else causes.set(failure.id, failureCause(reason, availability));
  }
  if (!diagnostics.length) return causes;
  // An adapter may scan a long recorded transcript. Keep this file read off the request event loop.
  const diagnosed = await new Promise<[string, AnalysisFailureCause][]>((resolve, reject) => {
    const worker = new Worker(backendEntry('analysis/tally-worker'), { workerData: { root, diagnostics } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error(`Analysis failure diagnostic worker exited before returning causes: ${code}`)));
  });
  for (const [id, cause] of diagnosed) causes.set(id, cause);
  return causes;
}
