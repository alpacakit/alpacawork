import { parentPort, workerData } from 'node:worker_threads';
import { readRunFailure } from '../runs/error-cause.js';
import { failureCause } from './failure-cause.js';
import type { DiagnosticReply, DiagnosticRequest } from './failure-diagnostics.js';

const port = parentPort;
if (!port) throw new Error('Analysis failure diagnostics requires a parent port');
const { root } = workerData as { root: string };

port.on('message', ({ id, diagnostics }: DiagnosticRequest) => {
  try {
    const causes = diagnostics.map(run =>
      [run.id, failureCause(run.reason, run.availability, readRunFailure(root, run))] as [string, ReturnType<typeof failureCause>]);
    port.postMessage({ id, causes } satisfies DiagnosticReply);
  } catch (error) {
    port.postMessage({ id, error: String(error) } satisfies DiagnosticReply);
  }
});
