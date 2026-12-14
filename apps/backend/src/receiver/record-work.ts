import { setImmediate as yieldTurn } from 'node:timers/promises';

/** Record assembly has one implementation; its caller chooses whether checkpoints can yield to other work. */
export type RecordWork<T> = Generator<void, T, void>;
export function finishRecords<T>(work: RecordWork<T>): T {
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}


/** Pause only at a checkpoint where the next step can reread its publication fence. */
export async function finishRecordsAsync<T>(work: RecordWork<T>, sliceMs = 4): Promise<T> {
  let slice = performance.now();
  try {
    let step = work.next();
    while (!step.done) {
      if (performance.now() - slice >= sliceMs) { await yieldTurn(); slice = performance.now(); }
      step = work.next();
    }
    return step.value;
  } finally { work.return(undefined as never); }
}
