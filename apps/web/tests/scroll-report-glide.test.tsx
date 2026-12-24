import { render } from "@testing-library/react";
import { useRef } from "react";
import { expect, onTestFinished, test, vi } from "vitest";
import { useReaderReportPosition } from "../src/features/reader/reading-position";
import { glide, scrollReport } from "../src/features/reader/scroll-report";
import { subscribeScroll } from "../src/lib/scroll-hub";

// A jump's goal can move while it glides (on a phone, the reading header leaves as the column scrolls down, and the
// row's scroll-margin shrinks with it). The glide must bend toward the new goal and stop on it, never end on the old
// goal and jump the rest in one frame.
test("a goal that moves mid-glide is reached without a jump at the end", () => {
  const frame = 1000 / 60;
  const path = glide(0, 300, 0);
  const tops: number[] = [];
  let over = false;
  for (let n = 1; n < 120 && !over; n++) {
    const goal = n < 8 ? 300 : 357;
    const next = path.at(goal, n * frame);
    tops.push(next.at);
    over = next.over;
  }
  expect(over).toBe(true);
  expect(tops.at(-1)).toBe(357);
  const steps = tops.slice(1).map((top, n) => top - tops[n]!);
  // Never back, never past the goal, and the speed changes gradually, the last steps included.
  expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...tops)).toBeLessThanOrEqual(357.5);
  const changes = steps.slice(1).map((step, n) => Math.abs(step - steps[n]!));
  expect(Math.max(...changes)).toBeLessThan(20);
  expect(Math.max(...steps.slice(-3))).toBeLessThan(4);
});

// Between the call and the glide's first frame, rows can arrive above and the column be kept in place (scrollTop and the
// row move down together). The glide sets out from there: its first frame moves the column a little, not by that shift.
test("a column kept in place before the first frame does not jump at the start", () => {
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  onTestFinished(() => { frame.mockRestore(); document.body.replaceChildren(); });
  const area = document.createElement("div");
  area.setAttribute("data-reader-content", "");
  const target = document.createElement("div");
  area.append(target);
  document.body.append(area);
  Object.defineProperties(area, { scrollHeight: { value: 5000 }, clientHeight: { value: 800 } });
  let rowTop = 300;
  target.getBoundingClientRect = () => new DOMRect(0, rowTop - area.scrollTop, 100, 40);
  scrollReport(target, "start");
  rowTop += 40;
  area.scrollTop = 40;
  frames.shift()!(1000);
  expect(area.scrollTop).toBeLessThan(45);
  for (let n = 1; frames.length && n < 200; n++) frames.shift()!(1000 + n * 1000 / 60);
  expect(area.scrollTop).toBe(340);
});

test("a short History can bring an older report to the top without losing the position at the end of the glide", () => {
  function History() {
    const area = useRef<HTMLDivElement>(null);
    const placing = useRef<string | null>(null);
    useReaderReportPosition(area, "history", placing, () => {});
    return <div ref={area} data-reader-content><ul data-report-feed><li data-report-key="older" /></ul></div>;
  }

  const { container } = render(<History />);
  const area = container.querySelector<HTMLElement>("[data-reader-content]")!;
  const report = container.querySelector<HTMLElement>("[data-report-key]")!;
  const naturalHeight = 450, viewportHeight = 400, reportTop = 300;
  let scrollTop = 0;
  Object.defineProperties(area, {
    clientHeight: { value: viewportHeight },
    scrollHeight: { get: () => Math.max(naturalHeight, viewportHeight + (parseFloat(area.style.getPropertyValue("--reader-scroll-floor")) || 0)) },
    scrollTop: {
      get: () => scrollTop,
      set: (top: number) => { scrollTop = Math.min(top, area.scrollHeight - area.clientHeight); },
    },
  });
  Object.defineProperties(report, { offsetTop: { value: reportTop }, offsetHeight: { value: 80 } });
  report.getBoundingClientRect = () => new DOMRect(0, reportTop - area.scrollTop, 300, report.offsetHeight);
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  onTestFinished(() => frame.mockRestore());

  const landed = vi.fn();
  scrollReport(report, "start", landed);
  for (let n = 0; frames.length && n < 150; n++) frames.shift()!(1000 + n * 1000 / 60);

  expect(report.getBoundingClientRect().top).toBe(0);
  expect(landed).toHaveBeenCalledOnce();
});

test("a reduced-motion jump lands below the header as it stands after scrolling", () => {
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  const motion = vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
  const area = document.createElement("div"), report = document.createElement("div");
  area.setAttribute("data-reader-content", "");
  area.style.scrollPaddingTop = "57px";
  area.append(report);
  document.body.append(area);
  Object.defineProperties(area, { scrollHeight: { value: 1000 }, clientHeight: { value: 400 } });
  report.getBoundingClientRect = () => new DOMRect(0, 150 - area.scrollTop, 300, 80);
  const unsubscribe = subscribeScroll(area, () => { area.style.scrollPaddingTop = "0px"; }, "write");
  onTestFinished(() => { unsubscribe(); frame.mockRestore(); motion.mockRestore(); area.remove(); });

  const landed = vi.fn();
  scrollReport(report, "start", landed);
  frames.shift()!(1000);
  // The browser emits the scroll event before the next frame, which the header handles through the scroll hub.
  area.dispatchEvent(new Event("scroll"));
  for (let n = 1; frames.length && n < 10; n++) frames.shift()!(1000 + n * 16);

  expect(report.getBoundingClientRect().top).toBe(0);
  expect(landed).toHaveBeenCalledOnce();
});

test.each([
  // The page's head still partly in sight with the work below it: the divider still comes to the top.
  { situation: "brings the divider to the top even when the work is already visible", initial: 0, rowTop: 160, expected: 100 },
  { situation: "reveals the first line when the divider and work cannot both fit", initial: 0, rowTop: 460, expected: 120 },
  { situation: "stops if the work disappears mid-scroll", initial: 600, rowTop: 460, remove: true, expected: 600 },
])("revealing work $situation", ({ initial, rowTop, expected, remove }) => {
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  onTestFinished(() => { frame.mockRestore(); document.body.replaceChildren(); });
  const area = document.createElement("div"), divider = document.createElement("span");
  const row = document.createElement("div"), line = document.createElement("div");
  area.setAttribute("data-reader-content", "");
  area.append(divider, row);
  row.append(line);
  document.body.append(area);
  Object.defineProperties(area, { scrollHeight: { value: 5000 }, clientHeight: { value: 400 } });
  area.scrollTop = initial;
  divider.getBoundingClientRect = () => new DOMRect(0, 100 - area.scrollTop, 100, 0);
  row.getBoundingClientRect = () => new DOMRect(0, rowTop - area.scrollTop, 100, 320);
  line.getBoundingClientRect = () => new DOMRect(0, rowTop + 40 - area.scrollTop, 100, 20);
  const settled = vi.fn();
  scrollReport(divider, { revealFrom: row, revealThrough: line }, settled);
  for (let n = 0; frames.length && n < 200; n++) {
    if (remove && n === 1) row.remove();
    frames.shift()!(1000 + n * 1000 / 60);
  }
  expect(area.scrollTop).toBeCloseTo(expected);
  expect(frames).toHaveLength(0);
  expect(settled).toHaveBeenCalledOnce();
});

test.each([
  { situation: "skips when the opened row and detail already fit", areaHeight: 200, headTop: 40, headHeight: 40, detailHeight: 100, expected: 0 },
  { situation: "scrolls only as far as needed to fit a short detail", areaHeight: 200, headTop: 180, headHeight: 40, detailHeight: 100, expected: 120 },
  { situation: "stops at the row heading when the detail is taller than the scrollport", areaHeight: 200, headTop: 180, headHeight: 40, detailHeight: 320, expected: 180 },
  { situation: "keeps the opened row's head when the opening would push it out", areaHeight: 140, headTop: 0, headHeight: 120, detailHeight: 90, expected: 0 },
])("revealing a disclosed row $situation", ({ areaHeight, headTop, headHeight, detailHeight, expected }) => {
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  onTestFinished(() => { frame.mockRestore(); document.body.replaceChildren(); });
  const area = document.createElement("div"), head = document.createElement("button"), detail = document.createElement("div");
  area.setAttribute("data-reader-content", "");
  area.append(head, detail);
  document.body.append(area);
  Object.defineProperties(area, { scrollHeight: { value: 800 }, clientHeight: { value: areaHeight } });
  area.getBoundingClientRect = () => new DOMRect(0, 0, 300, areaHeight);
  head.getBoundingClientRect = () => new DOMRect(0, headTop - area.scrollTop, 300, headHeight);
  detail.getBoundingClientRect = () => new DOMRect(0, headTop + headHeight - area.scrollTop, 300, detailHeight);
  const settled = vi.fn();
  scrollReport(head, { revealThrough: detail }, settled);
  for (let n = 0; frames.length && n < 200; n++) frames.shift()!(1000 + n * 1000 / 60);
  expect(area.scrollTop).toBeCloseTo(expected);
  expect(frames).toHaveLength(0);
  expect(settled).toHaveBeenCalledOnce();
});
