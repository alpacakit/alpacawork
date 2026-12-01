import { z } from 'zod';

const SAMPLE_SECONDS = 5;
/** How many bars a minute of output is said in. */
export const SAMPLE_COUNT = 12;
export const OUTPUT_WINDOW_SECONDS = SAMPLE_SECONDS * SAMPLE_COUNT;
export const runOutputSchema = z.object({
  buckets: z.array(z.tuple([z.int().nonnegative(), z.int().positive()])).max(OUTPUT_WINDOW_SECONDS),
  lastActivityAt: z.int().nonnegative(),
}).strict();
export type RunOutput = z.infer<typeof runOutputSchema>;
/** `live`: output was counted within the 5 seconds ending now; otherwise the rate is the latest one, held. */
export type RunOutputSpeed = { rate: number; bars: number[]; live: boolean };

/**
 * Sum measured Runs. A bar is the output of 5 seconds of the clock, oldest first and the newest still filling, so the
 * bars change only when output is counted and step once in 5 seconds. `now` is the reader's clock; one behind the
 * newest observed second (a reader's clock behind the server's) is read as that second, so the newest counts are not
 * dropped as future ones.
 *
 * The rate is each Run's mean over the latest 5 seconds in which it output, summed. Seconds without output between
 * model calls do not count, so short calls read at the speed they came at. A call's count arrives when it ends and is
 * spread over the call, so the latest mean holds while the next call runs, until its output is a minute old.
 */
export function runOutputSpeed(outputs: Iterable<RunOutput | null | undefined>, now: number): RunOutputSpeed | null {
  const measured = [...outputs].filter((output): output is RunOutput => !!output);
  if (!measured.length) return null;
  const at = Math.max(now, ...measured.map((output) => output.lastActivityAt));
  const slot = (second: number) => Math.floor(second / SAMPLE_SECONDS);
  const bars = Array<number>(SAMPLE_COUNT).fill(0);
  let rate = 0, live = false;
  for (const output of measured) {
    const counted = output.buckets.filter(([second]) => second <= at && at - second < OUTPUT_WINDOW_SECONDS)
      .sort(([a], [b]) => b - a);
    for (const [second, tokens] of counted) {
      const index = SAMPLE_COUNT - 1 - (slot(at) - slot(second));
      if (index >= 0) bars[index]! += tokens;
    }
    const newest = counted.slice(0, SAMPLE_SECONDS);
    if (!newest.length) continue;
    rate += newest.reduce((sum, [, tokens]) => sum + tokens, 0) / newest.length;
    live ||= at - newest[0]![0] < SAMPLE_SECONDS;
  }
  for (let index = 0; index < SAMPLE_COUNT; index++) bars[index]! /= SAMPLE_SECONDS;
  return { rate, bars, live };
}
