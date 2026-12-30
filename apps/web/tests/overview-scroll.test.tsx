import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { scrollToCard } from "../src/features/inbox/overview-scroll";
import { scrollLost } from "../src/lib/scroll-hub";

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty("--motion-slow", "320ms");
});
afterEach(() => {
  document.documentElement.removeAttribute("style");
  document.body.replaceChildren();
  vi.useRealTimers();
});

const VIEW = 400;
/** A column `VIEW` high over a list `height` high, with a card that stands `place` down it. */
function column(place: number, height = 5000) {
  const area = document.createElement("div"), list = document.createElement("div"), card = document.createElement("div");
  area.append(list);
  list.append(card);
  document.body.append(area);
  const at = { place, height }, seen: number[] = [];
  const lent = () => Number(/([\d.]+)px/.exec(list.style.getPropertyValue("--scroll-lent"))?.[1] ?? 0);
  let top = 0;
  const range = () => Math.max(0, lent(), at.height - VIEW);
  Object.defineProperties(area, {
    scrollTop: { get: () => top = Math.min(top, range()), set: (next: number) => { top = Math.min(next, range()); seen.push(top); } },
    clientHeight: { value: VIEW },
    scrollHeight: { get: () => VIEW + range() },
  });
  area.getBoundingClientRect = () => ({ top: 0, bottom: VIEW }) as DOMRect;
  card.getBoundingClientRect = () => ({ top: at.place - area.scrollTop, bottom: at.height - area.scrollTop }) as DOMRect;
  const byHand = (next: number) => { area.dispatchEvent(new Event("wheel")); area.scrollTop = next; area.dispatchEvent(new Event("scroll")); vi.advanceTimersByTime(40); };
  return { area, list, card, at, seen, lent, byHand };
}

test("a scroll to a card slows down into its place, follows it when it moves, and lands on it", () => {
  const { area, list, card, at, seen } = column(600);
  scrollToCard(area, list, card, true);
  vi.advanceTimersByTime(200);
  expect(area.scrollTop).toBeGreaterThan(100);
  expect(area.scrollTop).toBeLessThan(600);
  at.place = 688; // What stands above it grew.
  vi.advanceTimersByTime(2000);
  expect(area.scrollTop).toBe(688);
  const steps = seen.map((top, index) => top - (seen[index - 1] ?? 0)), fastest = Math.max(...steps);
  expect(fastest).toBeLessThan(688 / 8);
  // No step back, and no stop from speed: the end of the way goes at less than a third of the top speed.
  expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...steps.filter((_, index) => seen[index]! > 688 * 0.95))).toBeLessThan(fastest / 3);
});

test("a second press on the way goes on from the speed the scroll has", () => {
  const { area, list, card, seen } = column(1200);
  scrollToCard(area, list, card, true);
  vi.advanceTimersByTime(160);
  const before = seen.at(-1)! - seen.at(-2)!, count = seen.length;
  scrollToCard(area, list, card, true);
  vi.advanceTimersByTime(60);
  const steps = seen.slice(count).map((top, index) => top - seen[count + index - 1]!);
  expect(steps.length).toBeGreaterThan(2);
  expect(Math.min(...steps)).toBeGreaterThan(before / 2); // From its first frame on.
});

test("a press on a card above turns the scroll round without a stop, on the height it was lent", () => {
  const { area, list, card, at, seen, lent } = column(1200, 700);
  scrollToCard(area, list, card, true);
  vi.advanceTimersByTime(160);
  const count = seen.length;
  at.place = 100;
  scrollToCard(area, list, card, true);
  vi.advanceTimersByTime(2000);
  const steps = seen.slice(count).map((top, index) => top - seen[count + index - 1]!);
  expect(steps[0]).toBeGreaterThan(0);
  expect(steps.slice(0, 20).filter(step => step === 0)).toHaveLength(0);
  expect(area.scrollTop).toBe(100);
  expect(lent()).toBe(0);
});

test("the height lent to a card near the end is given back as the hand scrolls up", () => {
  const { area, list, card, lent, byHand } = column(600, 700);
  scrollToCard(area, list, card, false);
  vi.advanceTimersByTime(60);
  expect(area.scrollTop).toBe(600);
  expect(lent()).toBe(600);
  byHand(450);
  expect(lent()).toBe(450);
  byHand(300); // As far as the list goes by itself.
  expect(lent()).toBe(0);
});

test("a list shorter than its column gives back all that was lent, by hand or by a press on its first card", () => {
  const { area, list, card, at, lent, byHand } = column(200, 300);
  scrollToCard(area, list, card, false);
  vi.advanceTimersByTime(60);
  expect(lent()).toBe(200);
  byHand(0);
  expect(lent()).toBe(0);
  scrollToCard(area, list, card, false);
  vi.advanceTimersByTime(60);
  expect(lent()).toBe(200);
  at.place = 0;
  scrollToCard(area, list, card, true);
  vi.advanceTimersByTime(100);
  area.dispatchEvent(new Event("scroll"));
  vi.advanceTimersByTime(40);
  expect(area.scrollTop).toBeLessThan(200);
  expect(lent()).toBe(200); // Held on the way.
  vi.advanceTimersByTime(2000);
  expect(area.scrollTop).toBe(0);
  expect(lent()).toBe(0);
});

test("a card folding on lent height takes nothing back from the scroll", () => {
  const { area, list, card } = column(600, 700);
  scrollToCard(area, list, card, false);
  vi.advanceTimersByTime(60);
  expect(scrollLost(area, 80)).toBe(0);
});

test("the hand takes the scroll over where it stands", () => {
  const { area, list, card } = column(600);
  scrollToCard(area, list, card, true);
  vi.advanceTimersByTime(160);
  area.dispatchEvent(new Event("wheel"));
  const held = area.scrollTop;
  expect(held).toBeGreaterThan(0);
  vi.advanceTimersByTime(1000);
  expect(area.scrollTop).toBe(held);
});
