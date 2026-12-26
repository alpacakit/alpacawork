import { afterEach, expect, test, vi } from "vitest";
import { flushFrame, keepScroll, scheduleFrame, scrollToward, subscribeScroll } from "../src/lib/scroll-hub";

const originalReportError = globalThis.reportError;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.reportError = originalReportError;
});

test("a throwing task or scroll listener does not drop sibling work in the same frame or break subsequent frame scheduling", () => {
  vi.useFakeTimers();
  const reported: unknown[] = [];
  globalThis.reportError = ((error: unknown) => { reported.push(error); }) as typeof reportError;

  const events: string[] = [];
  const area = document.createElement("div");
  const unsub1 = subscribeScroll(area, () => {
    events.push("scroll-read-1");
    throw new Error("scroll boom");
  }, "read");
  const unsub2 = subscribeScroll(area, () => {
    events.push("scroll-read-2");
  }, "read");

  area.dispatchEvent(new Event("scroll"));
  scheduleFrame({}, "read", () => {
    events.push("read-1");
    throw new Error("read boom");
  });
  scheduleFrame({}, "read", () => {
    events.push("read-2");
    scheduleFrame({}, "write", () => {
      events.push("write-from-read");
    });
  });
  scheduleFrame({}, "write", () => {
    events.push("write-1");
    throw new Error("write boom");
  });
  scheduleFrame({}, "write", () => {
    events.push("write-2");
  });

  flushFrame();

  expect(events).toEqual([
    "scroll-read-1",
    "scroll-read-2",
    "read-1",
    "read-2",
    "write-1",
    "write-2",
    "write-from-read",
  ]);
  expect(reported.map(error => (error as Error).message)).toEqual([
    "scroll boom",
    "read boom",
    "write boom",
  ]);

  // A subsequent write scheduled outside a frame must still take a new rAF and execute.
  const later = vi.fn();
  scheduleFrame({}, "write", later);
  vi.advanceTimersByTime(20);
  expect(later).toHaveBeenCalledTimes(1);

  unsub1();
  unsub2();
});

test("a smooth scroll to a thing is aimed again when the thing moves or the reading is kept, until the hand takes over", () => {
  vi.useFakeTimers();
  const area = document.createElement("div");
  const aimed: number[] = [];
  area.scrollTo = ((options: ScrollToOptions) => { aimed.push(options.top!); }) as typeof area.scrollTo;
  Object.defineProperties(area, { scrollTop: { writable: true, value: 0 }, scrollHeight: { value: 2000 }, clientHeight: { value: 400 } });
  let place = 600;

  scrollToward(area, () => place, "smooth");
  place = 688; // What stands above it grew.
  vi.advanceTimersByTime(20);
  keepScroll(area, 100); // Keeping the reading calls the scroll off.
  vi.advanceTimersByTime(20);
  expect(aimed).toEqual([600, 688, 688]);

  area.dispatchEvent(new Event("wheel"));
  place = 700;
  vi.advanceTimersByTime(40);
  expect(aimed).toHaveLength(3);
});
