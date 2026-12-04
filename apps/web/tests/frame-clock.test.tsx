import { expect, test } from "vitest";
import { frameClock } from "../src/lib/motion";

/** The steps a motion's clock takes over frames `gaps` ms apart. */
function steps(gaps: number[]) {
  let stamp = 1000;
  const clock = frameClock(stamp), times = [stamp];
  for (const gap of gaps) times.push(clock(stamp += gap));
  return times.slice(1).map((time, n) => time - times[n]!);
}
const repeat = (gaps: number[], length: number) => Array.from({ length }, (_, n) => gaps[n % gaps.length]!);
const change = (taken: number[]) => Math.max(...taken.slice(1).map((step, n) => Math.abs(step - taken[n]!)));

// Safari stamps a 60 Hz display's frames to the millisecond, early or late around the beat (a late one is followed by an
// early one). Taken straight, a moving thing steps 10 to 22 ms of its path from one frame to the next.
test("a motion steps evenly through Safari's uneven frame stamps", () => {
  const taken = steps(repeat([16, 17, 13, 19, 17, 22, 10, 16, 17, 16, 19, 14], 48)).slice(12);
  expect(change(taken)).toBeLessThan(1.5);
  expect(Math.min(...taken)).toBeGreaterThan(15);
  expect(Math.max(...taken)).toBeLessThan(18.5);
});

test("a page held up, or frames with no time between them, neither jump a motion nor stop it", () => {
  const held = steps([...repeat([1000 / 60], 12), 500, ...repeat([1000 / 60], 12)]);
  expect(Math.max(...held)).toBeLessThan(1.2 * 1000 / 60 + 0.1);
  const frozen = steps(repeat([0], 12));
  expect(Math.min(...frozen)).toBeGreaterThan(0.8 * 1000 / 60 - 0.1);
});

test("a page held up for a few frames in a row does not make the motion jump once frames come again", () => {
  const taken = steps([...repeat([1000 / 60], 12), 150, 150, 150, ...repeat([1000 / 60], 12)]);
  expect(Math.max(...taken)).toBeLessThan(25);
});

test("motions drawn on the same frames step alike, whichever is called first", () => {
  let stamp = 1000;
  const first = frameClock(stamp), second = frameClock(stamp), a = [stamp], b = [stamp];
  for (let n = 0; n < 20; n++) { stamp += 1000 / 120; a.push(first(stamp)); b.push(second(stamp)); }
  expect(b).toEqual(a);
});

test("even stamps of a faster display are kept once a motion has learnt their gap", () => {
  steps(repeat([1000 / 120], 40));
  const taken = steps(repeat([1000 / 120], 20));
  for (const step of taken) expect(step).toBeCloseTo(1000 / 120, 1);
});
