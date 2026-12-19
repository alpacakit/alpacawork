import { Worker } from 'node:worker_threads';
import type { AnalysisFailureCause } from '@alpacawork/contract/analysis';
import { backendEntry } from '../app-paths.js';
import { failureCause } from './failure-cause.js';
import type { FactLaunch, FailureRecord } from './facts.js';
import type { Slices } from './slices.js';

export type DiagnosticRequest = { id: number; diagnostics: FailureRecord[] };
type Causes = [string, AnalysisFailureCause][];
export type DiagnosticReply = { id: number; causes: Causes } | { id: number; error: string };
type Pending = { resolve: (causes: Causes) => void; reject: (error: Error) => void };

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
    const worker = new Worker(backendEntry('analysis/failure-diagnostics-worker'), { workerData: { root: this.root } });
    worker.on('message', (reply: DiagnosticReply) => {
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
      worker.postMessage({ id, diagnostics } satisfies DiagnosticRequest);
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
