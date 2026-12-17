import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { ReportFeed } from "../src/features/reader/ReportFeed";
import { dto, historyFixture, screenData, TestWorkspace, tree } from "./fixtures";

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
});

test("a non-cut history row settles synchronously in its first frame before paint so no toggle button is drawn", async () => {
  const frames: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(callback: (entries: Entry[]) => void) { fire = callback; }
    observe(el: Element) { observed.add(el); } unobserve(el: Element) { observed.delete(el); } disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  const data = screenData(tree({
    tasks: [dto()],
    history: { T1: historyFixture([{ id: "E1", kind: "report", at: "2026-09-24T10:00:00Z", title: "Short title alone" }]) },
  }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const row = document.querySelector<HTMLElement>('li[data-report-key="log:T1:E1"]')!;
  const words = row.querySelector<HTMLElement>("[data-row-words]")!;
  Object.defineProperty(words, "scrollHeight", { configurable: true, get: () => 20 });
  Object.defineProperty(words, "clientHeight", { configurable: true, get: () => 40 });
  // Run the pre-paint measurement frame and inspect the DOM immediately inside the same turn (before async batching).
  let toggleAfterFrame: Element | null = document.createElement("button");
  let wholeAfterFrame: Element | null = null;
  act(() => {
    const batch = frames.splice(0);
    for (const run of batch) run();
    toggleAfterFrame = row.querySelector("button[aria-expanded]");
    wholeAfterFrame = row.querySelector("[data-row-whole]");
  });
  expect(toggleAfterFrame).toBeNull();
  expect(wholeAfterFrame).not.toBeNull();
});
