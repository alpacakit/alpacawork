import { expect, onTestFinished, test, vi } from "vitest";
import { glide, scrollReport } from "../src/features/reader/scroll-report";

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

test.each([
  { situation: "keeps the position when work is already visible", initial: 300, expected: 300 },
  { situation: "reveals the first line when the divider and work cannot both fit", initial: 0, expected: 120 },
  { situation: "stops if the work disappears mid-scroll", initial: 600, remove: true, expected: 600 },
])("revealing work $situation", ({ initial, expected, remove }) => {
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
  row.getBoundingClientRect = () => new DOMRect(0, 460 - area.scrollTop, 100, 320);
  line.getBoundingClientRect = () => new DOMRect(0, 500 - area.scrollTop, 100, 20);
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
  { situation: "advances to show the opening block when a tall heading would clip it", areaHeight: 140, headTop: 0, headHeight: 120, leadHeight: 90, detailHeight: 260, expected: 70 },
  { situation: "stops at the opening block's top when both heading and opening block overflow", areaHeight: 140, headTop: 0, headHeight: 120, leadHeight: 180, detailHeight: 260, expected: 120 },
  { situation: "keeps the opened row's head when the opening would push it out", areaHeight: 140, headTop: 0, headHeight: 120, leadHeight: 90, detailHeight: 260, keepHead: true, expected: 0 },
])("revealing a disclosed row $situation", ({ areaHeight, headTop, headHeight, leadHeight, detailHeight, keepHead, expected }) => {
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  onTestFinished(() => { frame.mockRestore(); document.body.replaceChildren(); });
  const area = document.createElement("div"), head = document.createElement("button"), detail = document.createElement("div");
  area.setAttribute("data-checklist-scroll", "");
  area.append(head, detail);
  const lead = leadHeight ? document.createElement("div") : undefined;
  if (lead) detail.append(lead);
  document.body.append(area);
  Object.defineProperties(area, { scrollHeight: { value: 800 }, clientHeight: { value: areaHeight } });
  area.getBoundingClientRect = () => new DOMRect(0, 0, 300, areaHeight);
  head.getBoundingClientRect = () => new DOMRect(0, headTop - area.scrollTop, 300, headHeight);
  detail.getBoundingClientRect = () => new DOMRect(0, headTop + headHeight - area.scrollTop, 300, detailHeight);
  if (lead && leadHeight) lead.getBoundingClientRect = () => new DOMRect(0, headTop + headHeight - area.scrollTop, 300, leadHeight);
  const settled = vi.fn();
  scrollReport(head, { revealThrough: detail, revealLead: lead, keepTargetTop: keepHead }, settled);
  for (let n = 0; frames.length && n < 200; n++) frames.shift()!(1000 + n * 1000 / 60);
  expect(area.scrollTop).toBeCloseTo(expected);
  expect(frames).toHaveLength(0);
  expect(settled).toHaveBeenCalledOnce();
});
