import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { startWorkBeat } from "@/lib/work-beat";
import { stylesheet } from "./stylesheet";

const BEAT = 3400;
/** A sign of work as the sheet starts it: paused at its start. */
const motion = (animationName: string, endTime = Infinity) => {
  const animation = { animationName, playState: "paused", currentTime: 0 as number | null,
    effect: { getComputedTiming: () => ({ endTime }) },
    play() { animation.playState = "running"; }, pause() { animation.playState = "paused"; } };
  return animation;
};

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty("--motion-beat", `${BEAT}ms`);
});
afterEach(() => { vi.useRealTimers(); });

/** A page whose motions and focus the test sets. */
function page(...motions: ReturnType<typeof motion>[]) {
  const state = { motions, focus: true };
  const view = new EventTarget();
  const doc = Object.assign(new EventTarget(), {
    getAnimations: () => state.motions, hasFocus: () => state.focus, defaultView: view }) as unknown as Document;
  startWorkBeat(doc);
  return { state, view, doc };
}

test("the signs of work move together for a beat and stand as long, and leave other motion alone", () => {
  const mark = motion("mark-weave-dot"), pulse = motion("motion-pulse"), spin = motion("motion-spin");
  page(mark, pulse, spin);
  const states = () => [mark.playState, pulse.playState];

  expect(states()).toEqual(["running", "running"]);
  expect(spin.playState).toBe("paused");
  mark.currentTime = pulse.currentTime = BEAT;
  vi.advanceTimersByTime(BEAT);
  // Between beats: back in the pose every beat starts from, for as long as a beat.
  expect(states()).toEqual(["paused", "paused"]);
  expect([mark.currentTime, pulse.currentTime]).toEqual([0, 0]);
  vi.advanceTimersByTime(BEAT - 1);
  expect(states()).toEqual(["paused", "paused"]);
  vi.advanceTimersByTime(1);
  expect(states()).toEqual(["running", "running"]);
});

test("the beat plays every motion the sheet leaves paused for it", () => {
  const signs = [...stylesheet.matchAll(/--animate-[a-z-]+:\s*([a-z-]+)[^;]*\binfinite paused;/g)].map(match => motion(match[1]!));
  page(...signs);
  expect(signs.length).toBeGreaterThan(0);
  expect(signs.filter(sign => sign.playState !== "running").map(sign => sign.animationName)).toEqual([]);
});

test("a sign that appears during a beat joins it where the others are", () => {
  const mark = motion("mark-weave-turn");
  const { state, doc } = page(mark);
  vi.advanceTimersByTime(1000);
  const late = motion("mark-weave-turn");
  state.motions = [mark, late];
  doc.dispatchEvent(Object.assign(new Event("animationstart"), { animationName: "mark-weave-turn" }));
  expect(late.playState).toBe("running");
  expect(late.currentTime).toBe(1000);
});

test("a motion shorter than the beat is not started over by a sign that appears after its end", () => {
  const short = motion("passing-light", 1800);
  const { state, doc } = page(short);
  short.playState = "finished";
  vi.advanceTimersByTime(2000);
  const again = motion("passing-light", 1800), mark = motion("motion-pulse");
  state.motions = [short, again, mark];
  doc.dispatchEvent(Object.assign(new Event("animationstart"), { animationName: "motion-pulse" }));
  expect([short.playState, again.playState, mark.playState]).toEqual(["finished", "paused", "running"]);
  vi.advanceTimersByTime(BEAT * 2 - 2000);
  expect([short.playState, again.playState]).toEqual(["running", "running"]);
});

test("no beat comes while another app is in use; the page in use again starts one", () => {
  const mark = motion("mark-weave-dot");
  const { state, view } = page(mark);
  vi.advanceTimersByTime(BEAT);
  state.focus = false;
  vi.advanceTimersByTime(BEAT * 5);
  expect(mark.playState).toBe("paused");
  // The window's focus: at once.
  state.focus = true;
  view.dispatchEvent(new Event("focus"));
  expect(mark.playState).toBe("running");

  // The focus given back inside a frame, which the window does not hear: within a beat.
  vi.advanceTimersByTime(BEAT);
  state.focus = false;
  vi.advanceTimersByTime(BEAT * 3);
  state.focus = true;
  vi.advanceTimersByTime(BEAT);
  expect(mark.playState).toBe("running");
});
