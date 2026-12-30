import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { scrollToward } from "../src/lib/scroll-toward";

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty("--motion-slow", "320ms");
});
afterEach(() => {
  document.documentElement.removeAttribute("style");
  document.body.replaceChildren();
  vi.useRealTimers();
});

function column() {
  const area = document.createElement("div"), list = document.createElement("div");
  area.append(list);
  document.body.append(area);
  let top = 0;
  const seen: number[] = [];
  Object.defineProperty(area, "scrollTop", { get: () => top, set: (next: number) => { top = next; seen.push(next); } });
  return { area, list, seen };
}

test("a scroll to a card slows down into its place, follows it when it moves, and lands on it", () => {
  const { area, list, seen } = column();
  let place = 600;
  scrollToward(area, list, () => place, true);
  vi.advanceTimersByTime(160);
  expect(area.scrollTop).toBeGreaterThan(100);
  expect(area.scrollTop).toBeLessThan(600);
  place = 688; // What stands above it grew.
  vi.advanceTimersByTime(2000);
  expect(area.scrollTop).toBe(688);
  const steps = seen.map((top, at) => top - (seen[at - 1] ?? 0)), fastest = Math.max(...steps);
  expect(fastest).toBeLessThan(688 / 8);
  // No step back, and no stop from speed: the last tenth of the way goes at less than a third of the top speed.
  expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...steps.filter((_, at) => seen[at]! > 688 * 0.95))).toBeLessThan(fastest / 3);
});

test("the height lent to a card near the end is given back once none of it is in sight", () => {
  const { area, list } = column();
  const end = document.createElement("div");
  list.append(end);
  // The list ends at 700 and the column shows 400, so by itself it scrolls to 300.
  area.getBoundingClientRect = () => ({ bottom: 400 }) as DOMRect;
  end.getBoundingClientRect = () => ({ bottom: 700 - area.scrollTop }) as DOMRect;
  const lent = () => list.style.getPropertyValue("--scroll-lent");
  const byHand = (top: number) => { area.scrollTop = top; area.dispatchEvent(new Event("scroll")); vi.advanceTimersByTime(40); };
  scrollToward(area, list, () => 500, false);
  expect(area.scrollTop).toBe(500);
  expect(lent()).toBe("calc(100% + 500px)");
  byHand(400);
  expect(lent()).toBe("calc(100% + 500px)");
  byHand(300);
  expect(lent()).toBe("");
  scrollToward(area, list, () => 200, false);
  expect(lent()).toBe("");
});

test("the hand takes the scroll over where it stands", () => {
  const { area, list } = column();
  scrollToward(area, list, () => 600, true);
  vi.advanceTimersByTime(160);
  area.dispatchEvent(new Event("wheel"));
  const held = area.scrollTop;
  vi.advanceTimersByTime(1000);
  expect(area.scrollTop).toBe(held);
});
