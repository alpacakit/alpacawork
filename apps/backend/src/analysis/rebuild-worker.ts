import { parentPort, workerData } from 'node:worker_threads';
import { markControlFileSound } from '@alpacawork/db';
import { AnalysisStore } from './analysis-store.js';

const { root, tallySince, path, soundFile } = workerData as {
  root: string; tallySince: number; path: string; soundFile: string | null;
};
if (soundFile) markControlFileSound(soundFile);
const store = new AnalysisStore(root, tallySince);
try {
  parentPort!.postMessage(await store.buildFile(path));
} finally {
  store.close();
}
