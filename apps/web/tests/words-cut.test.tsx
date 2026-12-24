import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";

vi.unmock("../src/lib/words-cut");

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });

type Entry = { target: Element };
let fire: (entries: Entry[]) => void = () => {};
const observed = new Set<Element>();
afterEach(() => { cleanup(); vi.unstubAllGlobals(); observed.clear(); });

function box(scrollHeight: () => number, clientHeight = 40) {
  const el = document.createElement("span");
  document.body.append(el);
  Object.defineProperty(el, "scrollHeight", { get: scrollHeight });
  Object.defineProperty(el, "clientHeight", { get: () => clientHeight });
  return el;
}

test("clamped words say whether they are cut once for the frame they are first drawn in, then only when their box changes", async () => {
  const frames: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(callback: (entries: Entry[]) => void) { fire = callback; }
    observe(el: Element) { observed.add(el); } unobserve(el: Element) { observed.delete(el); } disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  const { watchCut } = await import("../src/lib/words-cut");
  let tall = 80;
  const long = box(() => tall), short = box(() => 40), told: string[] = [];
  // Its row is not drawn yet: its first answer is read all the same.
  short.checkVisibility = () => false;
  const stop = watchCut(long, cut => told.push(`long ${cut}`));
  watchCut(short, cut => told.push(`short ${cut}`));
  // Nothing is read as they are watched: both are read in the one pass of the next frame.
  expect(told).toEqual([]);
  expect(frames).toHaveLength(1);
  frames.shift()!();
  expect(told).toEqual(["long true", "short false"]);
  // The observer's first report says the same: nothing is told again.
  fire([{ target: long }, { target: short }]);
  expect(told).toHaveLength(2);
  // Wider, the long words fit (a pixel of rounding is no cut): told once.
  tall = 41;
  fire([{ target: long }]);
  expect(told).toEqual(["long true", "short false", "long false"]);
  // No longer watched, it is told nothing.
  stop();
  expect(observed.has(long)).toBe(false);
  tall = 80;
  fire([{ target: long }]);
  expect(told).toHaveLength(3);
  // Watched again while its row is not drawn (a page shown again): the pass leaves it to the observer.
  long.checkVisibility = () => false;
  watchCut(long, cut => told.push(`again ${cut}`));
  frames.shift()!();
  expect(told).toHaveLength(3);
  fire([{ target: long }]);
  expect(told.at(-1)).toBe("again true");
});
