import { parentPort, workerData } from 'node:worker_threads';
import { AnalysisStore } from './analysis-store.js';

const { root, tallySince, path } = workerData as { root: string; tallySince: number; path: string };
const store = new AnalysisStore(root, tallySince);
try {
  parentPort!.postMessage(await store.buildFile(path));
} finally {
  store.close();
}
