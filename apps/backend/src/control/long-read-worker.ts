import { parentPort } from 'node:worker_threads';
import { failure } from '@alpacawork/core';
import { markControlFileSound } from '@alpacawork/db';
import { runLongRead, type LongReadReply, type LongReadRequest } from './long-read.js';

async function answer({ root, soundFile, read }: LongReadRequest): Promise<LongReadReply> {
  if (soundFile) markControlFileSound(soundFile);
  try { return { value: await runLongRead(root, read) }; }
  catch (error) {
    const { code, message, detail, issues, reason } = failure(error);
    return { problem: { code, message, detail, issues, reason } };
  }
}

parentPort!.on('message', async (request: LongReadRequest) => { parentPort!.postMessage(await answer(request)); });
