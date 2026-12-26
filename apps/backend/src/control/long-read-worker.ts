import { parentPort } from 'node:worker_threads';
import { failure } from '@alpacawork/core';
import { keepControlTables, lendControlConnections, markControlFileSound } from '@alpacawork/db';
import { runLongRead, type LongReadReply, type LongReadRequest } from './long-read.js';

/** The workspaces whose connections and decoded rows this thread keeps for its next read, until it ends. */
const kept = new Set<string>();

async function answer({ root, soundFile, read }: LongReadRequest): Promise<LongReadReply> {
  if (soundFile) markControlFileSound(soundFile);
  if (!kept.has(root)) {
    lendControlConnections(root);
    keepControlTables(root);
    kept.add(root);
  }
  try { return { value: await runLongRead(root, read) }; }
  catch (error) {
    const { code, message, detail, issues, reason } = failure(error);
    return { problem: { code, message, detail, issues, reason } };
  }
}

parentPort!.on('message', async (request: LongReadRequest) => { parentPort!.postMessage(await answer(request)); });
