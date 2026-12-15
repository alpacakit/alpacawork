import { afterEach, expect, test, vi } from "vitest";
import { BEAT_MS, startWorkBeat } from "@/lib/work-beat";

/** A sign of work as the sheet starts it: paused at its start. */
const motion = (animationName: string) => {
  const animation = { animationName, playState: "paused", currentTime: 0 as number | null,
    play() { animation.playState = "running"; }, pause() { animation.playState = "paused"; } };
  return animation;
};

afterEach(() => { vi.useRealTimers(); });

test("the signs of work move together on a beat, stand as long between beats, and wait for the page to be in use", () => {
  vi.useFakeTimers();
  const mark = motion("mark-weave-dot"), pulse = motion("motion-pulse"), other = motion("motion-spin");
  let focus = true;
  const view = new EventTarget();
  const doc = { getAnimations: () => [mark, pulse, other], hasFocus: () => focus, defaultView: view } as unknown as Document;
  const stop = startWorkBeat(doc);
  const states = () => [mark.playState, pulse.playState];

  expect(states()).toEqual(["running", "running"]);
  expect(other.playState).toBe("paused");
  mark.currentTime = pulse.currentTime = BEAT_MS;
  vi.advanceTimersByTime(BEAT_MS);
  // Between beats: back in the pose every beat starts from.
  expect(states()).toEqual(["paused", "paused"]);
  expect([mark.currentTime, pulse.currentTime]).toEqual([0, 0]);

  // Another app in use: the next beat does not come, however long it is.
  focus = false;
  vi.advanceTimersByTime(BEAT_MS * 5);
  expect(states()).toEqual(["paused", "paused"]);
  // Back to the page: the beat comes at once.
  focus = true;
  view.dispatchEvent(new Event("focus"));
  expect(states()).toEqual(["running", "running"]);

  stop();
  expect(states()).toEqual(["paused", "paused"]);
});
