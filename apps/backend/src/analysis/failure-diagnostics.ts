import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type { AnalysisFailureCause } from '@alpacawork/contract/analysis';
import type { RunAvailability, RunFailure } from '@alpacawork/contract/run-failure';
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
  const cause = recorded && recorded.cause !== 'agent_unavailable' ? recorded.cause : diagnostic?.cause;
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

type Request = { id: number; diagnostics: FailureRecord[] };
type Causes = [string, AnalysisFailureCause][];
type Reply = { id: number; causes: Causes } | { id: number; error: string };
type Pending = { resolve: (causes: Causes) => void; reject: (error: Error) => void };

if (!isMainThread && workerData?.kind === 'analysis-failure-diagnostics') {
  const root: string = workerData.root;
  parentPort!.on('message', ({ id, diagnostics }: Request) => {
    try {
      const causes: Causes = diagnostics.map(run => [run.id, readFailureCause(root, run)]);
      parentPort!.postMessage({ id, causes } satisfies Reply);
    } catch (error) {
      parentPort!.postMessage({ id, error: String(error) } satisfies Reply);
    }
  });
}

/** Reuse the Run failure reader and its file cache on one worker per analysis reader. */
export class FailureDiagnostics {
  private worker: Worker | undefined;
  private readonly pending = new Map<number, Pending>();
  private next = 0;

  constructor(private readonly root: string) {}

  close() {
    const worker = this.worker;
    if (!worker) return;
    this.stop(worker, new Error('Analysis failure diagnostics closed'));
    void worker.terminate();
  }

  private stop(worker: Worker, error: Error) {
    if (worker !== this.worker) return;
    this.worker = undefined;
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
  }

  private start() {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { kind: 'analysis-failure-diagnostics', root: this.root },
    });
    worker.on('message', (reply: Reply) => {
      const waiting = this.pending.get(reply.id);
      if (!waiting) return;
      this.pending.delete(reply.id);
      if ('error' in reply) waiting.reject(new Error(reply.error));
      else waiting.resolve(reply.causes);
      if (!this.pending.size) worker.unref();
    });
    worker.on('error', error => this.stop(worker, error));
    worker.on('exit', code => this.stop(worker, new Error(`Analysis failure diagnostics worker exited: ${code}`)));
    return worker;
  }

  private diagnose(diagnostics: FailureRecord[]) {
    const worker = this.worker ??= this.start();
    const id = ++this.next;
    return new Promise<Causes>((resolve, reject) => {
      worker.ref();
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, diagnostics } satisfies Request);
    });
  }

  async causes(runs: Iterable<FactLaunch>, slices: Slices) {
    const causes = new Map<string, AnalysisFailureCause>(), diagnostics: FailureRecord[] = [];
    for (const { failure } of runs) {
      if (slices.due) await slices.pause();
      if (!failure) continue;
      const { availability, reason } = failure;
      if ((reason === 'exit' || reason === 'output') && (!availability || availability.cause === 'agent_unavailable'))
        diagnostics.push(failure);
      else causes.set(failure.id, failureCause(reason, availability));
    }
    if (diagnostics.length) for (const [id, cause] of await this.diagnose(diagnostics)) causes.set(id, cause);
    return causes;
  }
}
