import { useRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { glideFlowAround, letGo, trackOwnHeight, useListMotion, useRowsMove } from "../src/lib/motion";
import { forgetReading, keepReading } from "../src/lib/keep-reading";
import { useRowDrag } from "../src/lib/row-drag";
import { flushScroll } from "../src/lib/scroll-hub";

/** A test's list, and the picture of a gone row whose stubbed fade never ends, go with the test: the next one lays out what stands in the page. */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  for (const layer of document.querySelectorAll("[data-motion-gone]")) layer.remove();
});

function List({ rows, contain }: { rows: string[]; contain?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [rows.join()]);
  return <div ref={box}>{rows.map(row => <div key={row} data-motion-key={row} style={{ contain }}><span /></div>)}</div>;
}
/** A list in a column whose width is drawn as told (a scrollbar coming and going). */
function Column({ rows, wide }: { rows: string[]; wide: number }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [rows.join(), wide]);
  return <div ref={box} data-wide={wide}>{rows.map(row => <div key={row} data-motion-key={row} />)}</div>;
}

/** The pictures of rows that have gone, as drawn for the fade. */
const pictures = (scope: ParentNode = document) => [...scope.querySelectorAll<HTMLElement>("[data-motion-gone] > :not(:first-child)")];

function stubMotion() {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  // Each row is 30px, laid out one under the other.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const at = this.hasAttribute("data-motion-key") ? [...this.parentElement!.children].indexOf(this) * 30 : 0;
    return { top: at, bottom: at + 30, height: 30, left: 0, right: 0, width: 0, x: 0, y: at, toJSON() {} } as DOMRect;
  });
  const moves: { key: string; from: string; startTime: number | null }[] = [];
  const animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; });
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    const move = { key: this.dataset.motionKey!, from: String(frames[0]!.transform), startTime: null as number | null };
    if (frames[0]!.transform) moves.push(move);
    let ready!: () => void;
    return Object.assign(move, { playState: "running", cancel() {}, finished: new Promise(() => {}),
      ready: new Promise<void>(resolve => { ready = resolve; }), drawn: (time: number) => { move.startTime = time; ready(); },
      effect: { target: this, getTiming: () => timing, getComputedTiming: () => ({ progress: 0.5 }) } }) as unknown as Animation;
  } as unknown as Element["animate"];
  return { moves, at: (time: number) => { now = time; } };
}

test("a row on its way keeps its one move when another change leaves where it lands; a change of where it lands starts another", () => {
  const { moves, at } = stubMotion();
  const { rerender } = render(<List rows={["a", "b", "c", "d"]} />);
  at(2000);
  rerender(<List rows={["b", "c", "d"]} />);
  const first = moves.splice(0);
  expect(first.map(({ key, from }) => [key, from])).toEqual([["b", "translateY(30px)"], ["c", "translateY(30px)"], ["d", "translateY(30px)"]]);
  for (const move of first) move.startTime = 2000;
  at(2100);
  // Halfway, a row arrives at the end and "c" leaves: "b" lands where it did, "d" a row higher.
  rerender(<List rows={["b", "d", "e"]} />);
  expect(moves.find(({ key }) => key === "b")).toMatchObject({ from: "translateY(30px)", startTime: 2000 });
  expect(moves.find(({ key }) => key === "d")).toMatchObject({ from: "translateY(45px)", startTime: null });
});

test("a change ends what it set going inside the rows it moves, but not a heading leaving with the phone's header", () => {
  const { moves, at } = stubMotion();
  const { rerender } = render(<List rows={["a", "b", "c"]} />);
  const ended: string[] = [];
  const started = (transitionProperty: string) => ({ transitionProperty, playState: "running", pending: true, startTime: null, finish: () => ended.push(transitionProperty),
    effect: { target: null, getKeyframes: () => [], getTiming: () => ({}), getComputedTiming: () => ({ endTime: 200, localTime: 0, progress: 0 }) } });
  const inside = [started("--chrome-away"), started("height")] as unknown as Animation[];
  vi.spyOn(Element.prototype, "getAnimations").mockImplementation(function (this: Element) { return this.getAttribute("data-motion-key") === "b" ? inside : []; });
  at(2000);
  rerender(<List rows={["b", "c"]} />);
  expect(moves.map(({ key }) => key)).toContain("b");
  expect(new Set(ended)).toEqual(new Set(["height"]));
});

test("a change right after a height the list moved itself has arrived still moves the rows", () => {
  const { moves, at } = stubMotion();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const { container, rerender, unmount } = render(<List rows={["a", "b", "c"]} />);
  at(2000);
  const opened = container.querySelector('[data-motion-key="a"]')!;
  trackOwnHeight(opened, 30);
  trackOwnHeight(opened, null);
  // Two frames on, well within the quiet wait after a resize.
  act(() => { vi.advanceTimersByTime(40); });
  rerender(<List rows={["b", "c"]} />);
  expect(moves.map(({ key, from }) => [key, from])).toEqual([["b", "translateY(30px)"], ["c", "translateY(30px)"]]);
  // The tests after this one place rows by their order in the whole document.
  unmount();
});

test("a move the page has no clock for yet runs on when a change takes its row further", () => {
  const { moves, at } = stubMotion();
  const { rerender } = render(<List rows={["a", "b", "c"]} />);
  at(2000);
  rerender(<List rows={["b", "c"]} />);
  const first = moves.splice(0).find(({ key }) => key === "c")!;
  const cancelled = vi.spyOn(first as unknown as Animation, "cancel");
  // Busy, the page is not told when the compositor started it, though it may be drawn well on: ended and made again
  // from what the page reads, it would jump back to where it began.
  at(2100);
  rerender(<List rows={["c"]} />);
  expect(cancelled).not.toHaveBeenCalled();
  // Only what this change adds is laid on it.
  expect(moves.filter(({ key }) => key === "c").map(({ from }) => from)).toEqual(["translateY(30px)"]);
});

test("a move left running is taken off a place read as the page reads it, though it is drawn further on by now", () => {
  const { at } = stubMotion();
  // The page reads every move as of its last frame, while the compositor has drawn each on to `performance.now`.
  let frame = 2000;
  type Move = { from: number; startTime: number | null; currentTime: number; running: boolean; target: Element };
  const made: Move[] = [];
  const progress = (move: Move) => Math.min(1, move.currentTime / 200);
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    // Each row is 30px; what a gone row leaves behind to fade takes no room.
    const rows = this.parentElement!.querySelectorAll(":scope > [data-motion-key]");
    const top = made.filter(move => move.running && move.target === this)
      .reduce((sum, move) => sum + move.from * (1 - progress(move)), Math.max(0, [...rows].indexOf(this)) * 30);
    return { top, bottom: top + 30, height: 30, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    const from = Number(/translateY\((-?[\d.]+)px\)/.exec(String(frames[0]!.transform ?? frames[0]!.translate ?? ""))?.[1] ?? 0);
    if (!from) return animate.call(this, frames, timing);
    let startTime: number | null = null;
    const move = { from, currentTime: 0, running: true, target: this as Element,
      get startTime() { return startTime; }, set startTime(time: number | null) { startTime = time; move.currentTime = time === null ? 0 : frame - time; },
      get playState() { return move.running ? "running" : "idle"; }, cancel() { move.running = false; },
      finished: new Promise(() => {}), ready: new Promise(() => {}),
      effect: { target: this, getTiming: () => timing, getComputedTiming: () => ({ progress: progress(move) }) } };
    made.push(move);
    return move as unknown as Animation;
  } as Element["animate"];
  vi.stubGlobal("KeyframeEffect", class {});
  vi.spyOn(Element.prototype, "getAnimations").mockImplementation(function (this: Element) {
    return made.filter(move => move.running && this.contains(move.target)) as unknown as Animation[];
  });
  const { rerender } = render(<List rows={["a", "b", "c"]} />);
  at(2000);
  // Two changes before the page is told a clock: the first move runs on under the second.
  rerender(<List rows={["b", "c"]} />);
  frame = 2050; at(2050);
  rerender(<List rows={["c"]} />);
  for (const move of made.filter(move => move.running)) move.startTime = frame;
  at(2100);
  const before = made.length;
  // A row arrives under "c", which stays where it is: it is given no way to go but what was left of its own.
  rerender(<List rows={["c", "d"]} />);
  const added = made.slice(before).filter(move => (move.target as HTMLElement).dataset.motionKey === "c");
  expect(added.map(move => move.from)).toEqual([30]);
});

test("changes drawn before a frame is painted move the rows from where the painted frame showed them", () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
    return 800 + Number((this as HTMLElement).dataset.wide ?? 0);
  });
  const { moves, at } = stubMotion();
  const { rerender } = render(<Column rows={["a", "b", "c", "d"]} wide={0} />);
  at(2000);
  // In one frame, "a" leaves while the column is briefly wider, which moves nothing, then the column is as it was.
  rerender(<Column rows={["b", "c", "d"]} wide={1} />);
  rerender(<Column rows={["b", "c", "d"]} wide={0} />);
  expect(moves.map(({ key, from }) => [key, from])).toEqual([["b", "translateY(30px)"], ["c", "translateY(30px)"], ["d", "translateY(30px)"]]);
});

/** A list read below its top, in a column that keeps row "b" where it stands on the screen. */
function ReadBelow({ rows }: { rows: string[] }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [rows.join()], () => true, root => ({ row: root.querySelector('[data-motion-key="b"]')!, shift: 0 }));
  return <div ref={box}>{rows.map(row => <div key={row} data-motion-key={row} />)}</div>;
}

test("read below its top, rows move from where they were seen around the row the column keeps still", () => {
  const { moves, at } = stubMotion();
  const fades: string[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    if (frames[0]!.opacity === 0) fades.push(this.dataset.motionKey!);
    return animate.call(this, frames, timing);
  } as Element["animate"];
  const { rerender } = render(<ReadBelow rows={["a", "b", "c", "d"]} />);
  at(2000);
  // Under the row kept still, a row arrives: the rows under it glide down from where they were seen.
  rerender(<ReadBelow rows={["a", "b", "y", "c", "d"]} />);
  expect(fades).toEqual(["y"]);
  expect(moves.filter(({ from }) => from !== "translateY(-6px)").map(({ key, from }) => [key, from]))
    .toEqual([["c", "translateY(-30px)"], ["d", "translateY(-30px)"]]);
  moves.splice(0); fades.splice(0);
  // Above it, one arrives: the column moves the list by as much, so none of the rows seen moves.
  const above = render(<ReadBelow rows={["a", "b", "c", "d"]} />);
  at(4000);
  above.rerender(<ReadBelow rows={["x", "a", "b", "c", "d"]} />);
  expect(fades).toEqual(["x"]);
  expect(moves.filter(({ from }) => from !== "translateY(-6px)")).toEqual([]);
});

/** A list in a scrolling column: rows on their own, and a card of rows with a 20px foot before the `sunk`th of them. */
function ScrolledColumn({ card, rows, hand, sunk = 0 }: { card: string[]; rows: string[]; hand: { move?: () => void }; sunk?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRowDrag(box, () => {});
  hand.move = () => drag.move(rows[0]!, 0);
  useListMotion(box, [card.join(), rows.join(), sunk], () => true, undefined, { keepsReading: true });
  const items = (keys: string[]) => keys.map(key => <div key={key} data-motion-key={key} />);
  // One array, so a row the card passes stays the same element.
  const drawn = items(rows);
  drawn.splice(sunk, 0, <section key="card" data-motion-key="card" data-motion-holder>{items(card)}</section>);
  return <div data-column style={{ overflowY: "auto" }}><div ref={box}>{drawn}</div></div>;
}

test("scrolled down a column, what is first in view stays where it stands, unless it moved by itself or the hand moved it", () => {
  const { moves, at } = stubMotion();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => { vi.useRealTimers(); });
  let scrolled = 0, width = 300, tall = 30;
  const view = 100;
  const content = (column: Element) => column.querySelectorAll("div[data-motion-key]").length * tall + 20;
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => width);
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(view);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return content(this); });
  const resized: ResizeObserverCallback[] = [];
  const Resize = globalThis.ResizeObserver;
  onTestFinished(() => { globalThis.ResizeObserver = Resize; });
  globalThis.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) { resized.push(cb); }
    observe() {} unobserve() {} disconnect() {}
  } as unknown as typeof ResizeObserver;
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    const column = this.closest("[data-column]")!, card = column.querySelector("section")!;
    const all = [...column.querySelectorAll("div[data-motion-key]")];
    const foot = (row: Element) => !card.contains(row) && card.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING ? 20 : 0;
    const laid = (row: Element) => all.indexOf(row) * tall + foot(row);
    const own = all.includes(this);
    const top = this === card ? laid(card.firstElementChild!) : own ? laid(this) : 0;
    const height = this === column ? view : this === card ? card.children.length * tall + 20 : own ? tall : content(column);
    const y = this === column ? 0 : top - column.scrollTop;
    return { top: y, bottom: y + height, height, left: 0, right: width, width, x: 0, y, toJSON() {} } as DOMRect;
  });
  const hand: { move?: () => void } = {};
  const draw = (card: string[], rows: string[], sunk?: number) => <ScrolledColumn card={card} rows={rows} hand={hand} sunk={sunk} />;
  const rows = ["c", "d", "e", "f", "g"];
  const { container, rerender, unmount } = render(draw(["a", "b"], rows));
  const column = container.firstElementChild as HTMLElement;
  // Held within what the column holds, as a browser clamps it.
  Object.defineProperty(column, "scrollTop", { get: () => Math.max(0, Math.min(scrolled, content(column) - view)), set: (top: number) => { scrolled = Math.max(0, Math.min(top, content(column) - view)); } });
  // Scrolled there by hand, and stopped long enough to be looked at.
  const scrollTo = (top: number) => { scrolled = top; fireEvent.scroll(column); flushScroll(column); vi.advanceTimersByTime(200); };
  const glides = () => moves.splice(0).filter(({ from }) => from !== "translateY(-6px)").map(({ key, from }) => [key, from]);
  const change = (when: number, card: string[], rows: string[], sunk?: number) => {
    at(when);
    rerender(draw(card, rows, sunk));
    return [column.scrollTop, glides()];
  };
  // Only the card's foot is in view of it: a row joining it lands above what is read.
  scrollTo(65);
  expect(change(4000, ["a", "b", "x"], rows)).toEqual([95, []]);
  // Narrower, every row wraps taller: what was read is put back before the new size is painted, with nothing moving.
  scrollTo(65);
  width = 200; tall = 40;
  act(() => { for (const resize of resized) resize([{ target: column.firstElementChild!, contentRect: { width, height: 340 } } as unknown as ResizeObserverEntry], {} as ResizeObserver); });
  expect([column.scrollTop, glides()]).toEqual([85, []]);
  // A row from below going to the top does not take what is read down with it.
  scrollTo(135);
  expect(change(6000, ["a", "b", "x"], ["g", "c", "d", "e", "f"])[0]).toBe(175);
  // The first row in view trading places with the next is not followed, and a row arriving in view pushes down only what is below it.
  scrollTo(145);
  expect(change(8000, ["a", "b", "x"], ["c", "g", "d", "e", "f"])[0]).toBe(145);
  expect(change(10000, ["a", "b", "x"], ["c", "g", "h", "d", "e", "f"])[0]).toBe(145);
  // Rows the hand rearranges go where it puts them.
  hand.move!();
  expect(change(12000, ["a", "b", "x"], ["h", "c", "g", "d", "e", "f"])[0]).toBe(145);
  // Read to the end, the column growing shorter above keeps what is read, however the browser clamps it.
  scrollTo(content(column) - view);
  const end = column.scrollTop;
  expect(change(14000, ["a", "b"], ["h", "c", "g", "d", "e", "f"])[0]).toBe(end - 40);
  // A card read part way through sinking below the next row does not take the column with it.
  tall = 30;
  scrollTo(15);
  expect(change(16000, ["a", "b"], ["h", "c", "g", "d", "e", "f"], 1)[0]).toBe(15);
  // The tests after this one place rows by their order in the whole document.
  unmount();
});

// Its many parts, side by side on one line, were all that was remembered: the column went with the row they were in.
test("rows below one of many parts are still told apart when the row beside them goes to the top", () => {
  const column = document.body.appendChild(document.createElement("div"));
  column.innerHTML = `<div>${"<span>word</span>".repeat(10)}</div><div>b</div><div>c</div>`;
  let scrollTop = 10;
  Object.defineProperties(column, {
    scrollTop: { get: () => scrollTop, set: (value: number) => { scrollTop = value; } },
    scrollHeight: { value: 200 }, clientHeight: { value: 100 },
  });
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => [{}] as unknown as DOMRectList);
  // Three rows 40px tall; what a row holds stands on its one line.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const row = this.tagName === "SPAN" ? this.parentElement! : this;
    return row === column ? new DOMRect(0, 0, 300, 100) : new DOMRect(0, [...column.children].indexOf(row) * 40 - scrollTop, 300, 40);
  });
  const keeper = keepReading(column);
  onTestFinished(() => { keeper.release(); column.remove(); });
  column.prepend(column.children[1]!);
  keeper.keep();
  // What stood below both has not moved, so neither has the column.
  expect(scrollTop).toBe(10);
});

test("the first row below a head held at its top stays, as a row comes in just above it", () => {
  const column = document.body.appendChild(document.createElement("div"));
  column.innerHTML = `<div style="position: sticky">head</div>${"<div>row</div>".repeat(40)}`;
  const head = column.firstElementChild!;
  let scrollTop = 800;
  Object.defineProperties(column, {
    scrollTop: { get: () => scrollTop, set: (value: number) => { scrollTop = value; } },
    scrollHeight: { value: 2000 }, clientHeight: { value: 100 },
  });
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => [{}] as unknown as DOMRectList);
  // A 30px head over rows 40px tall: the twentieth row is wholly under it, and the next is the first read.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this === column) return new DOMRect(0, 0, 300, 100);
    if (this === head) return new DOMRect(0, 0, 300, 30);
    return new DOMRect(0, 30 + ([...column.children].indexOf(this) - 1) * 40 - scrollTop, 300, 40);
  });
  const keeper = keepReading(column);
  onTestFinished(() => { keeper.release(); column.remove(); });
  column.insertBefore(document.createElement("div"), column.children[21]!);
  keeper.keep();
  expect(scrollTop).toBe(840);
  // Scrolled on and changed before it is looked at again, the first of what was seen that is still in view is held.
  for (const top of [850, 930]) { scrollTop = top; fireEvent.scroll(column); flushScroll(column); }
  column.insertBefore(document.createElement("div"), column.children[21]!);
  keeper.keep();
  expect(scrollTop).toBe(970);
});

test("a row arriving after the hand opened something in the column is still made up for", async () => {
  const column = document.body.appendChild(document.createElement("div"));
  column.innerHTML = "<div><p>row</p><p>row</p><p>row</p><p>row</p></div>";
  const list = column.firstElementChild!;
  let scrollTop = 40;
  Object.defineProperties(column, {
    scrollTop: { get: () => scrollTop, set: (value: number) => { scrollTop = value; } },
    scrollHeight: { value: 400 }, clientHeight: { value: 80 },
  });
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => [{}] as unknown as DOMRectList);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this === column) return new DOMRect(0, 0, 300, 80);
    if (this === list) return new DOMRect(0, -scrollTop, 300, list.children.length * 40);
    return new DOMRect(0, [...list.children].indexOf(this) * 40 - scrollTop, 300, 40);
  });
  const keeper = keepReading(column);
  onTestFinished(() => { keeper.release(); column.remove(); });
  // An open takes its height as it starts, so nothing asks for another look as it lands.
  forgetReading(list);
  await new Promise(resolve => requestAnimationFrame(resolve));
  list.prepend(document.createElement("p"));
  keeper.keep();
  expect(scrollTop).toBe(80);
});

test("a row arriving where a row went appears as that fades, so the place is never drawn empty", () => {
  const { at } = stubMotion();
  const fades: [string, number][] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    if (frames[0]!.opacity !== undefined) fades.push([this.dataset.motionKey ?? "gone", Number(timing.delay ?? 0)]);
    return animate.call(this, frames, timing);
  } as Element["animate"];
  const { rerender } = render(<List rows={["a", "request", "c"]} />);
  at(2000);
  // The request goes and its reply comes where it stood, under a new row at the top.
  rerender(<List rows={["new", "a", "reply", "c"]} />);
  // The request fades out where it stood as the reply fades in there, both at once.
  expect(fades.sort()).toEqual([["gone", 0], ["new", 0], ["reply", 0]]);
});

/** A list that says which of its rows go completed. */
function Completing({ rows, completed }: { rows: string[]; completed: string[] }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [rows.join()], undefined, undefined, { lights: key => completed.includes(key) ? "green" : null });
  return <div ref={box}>{rows.map(row => <div key={row} data-motion-key={row} />)}</div>;
}

test("a completed row is lit where it stood, and the rows close up only once it has been seen; any other goes at once", () => {
  const { at } = stubMotion();
  const waits = new Map<string, number>();
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    if (frames[0]!.transform) waits.set(this.dataset.motionKey!, Number(timing.delay ?? 0));
    return animate.call(this, frames, timing);
  } as Element["animate"];
  const lit = () => document.querySelectorAll('[aria-hidden="true"] [data-signal-ring]').length;
  const { rerender } = render(<Completing rows={["a", "b", "c"]} completed={["b"]} />);
  at(2000);
  rerender(<Completing rows={["b", "c"]} completed={["b"]} />);
  expect([lit(), waits.get("c")]).toEqual([0, 0]);
  at(4000);
  rerender(<Completing rows={["c"]} completed={["b"]} />);
  expect(lit()).toBe(1);
  expect(waits.get("c")).toBeGreaterThan(0);
});

test("a row that goes while a completed one is held goes from where it was seen, over no row that waits to move", () => {
  const { at } = stubMotion();
  const { rerender } = render(<Completing rows={["a", "b", "c", "d"]} completed={["a"]} />);
  at(2000);
  rerender(<Completing rows={["b", "c", "d"]} completed={["a"]} />);
  at(2100);
  // The stub draws a move half done: "d" lands at 60px, is drawn 15px under it, and goes from there.
  rerender(<Completing rows={["b", "c"]} completed={["a"]} />);
  expect(pictures().map(picture => picture.style.top)).toEqual(["0px", "75px"]);
});

/** Two groups under their headings; a row whose group changes is drawn anew in the other. */
function Groups({ todo, held }: { todo: string[]; held: string[] }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [todo.join(), held.join()], () => true);
  const rows = (ids: string[]) => <ul>{ids.map(id => <li key={id} data-motion-key={id} />)}</ul>;
  return <div ref={box}>
    {todo.length > 0 && <><h2 data-motion-key="todo" />{rows(todo)}</>}
    <h2 key="held" data-motion-key="held" />{rows(held)}
  </div>;
}

test("a heading does not glide across a row that only changed group: it fades across, and the rest glide", () => {
  const { moves, at } = stubMotion();
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    const all = [...this.ownerDocument.querySelectorAll("[data-motion-key]")];
    const top = Math.max(0, all.indexOf(this)) * 30;
    return { top, bottom: top + 30, height: 30, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  const { rerender } = render(<Groups todo={[]} held={["a", "b"]} />);
  at(2000);
  // "a" goes to the group above and stays where it was on screen; its old heading now stands under it.
  rerender(<Groups todo={["a"]} held={["b"]} />);
  expect(moves.filter(({ from }) => from !== "translateY(-6px)").map(({ key, from }) => [key, from]))
    .toEqual([["b", "translateY(-30px)"]]);
});

test("rows trading places are drawn on a ground, the one going further on top; rows only closing up are not", () => {
  stubMotion();
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    const top = Math.max(0, [...this.closest("div")?.querySelectorAll("[data-motion-key]") ?? []].indexOf(this)) * 30;
    return { top, bottom: top + 30, height: 30, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  const raised: [string, unknown][] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    if (frames[0]!.backgroundColor !== undefined) raised.push([this.dataset.motionKey!, frames[0]!.zIndex]);
    return animate.call(this, frames, timing);
  } as Element["animate"];
  const { rerender } = render(<Groups todo={["a", "b"]} held={["c", "d"]} />);
  vi.mocked(performance.now).mockReturnValue(2000);
  // "a" goes past "b", the other heading and "c"; "d" only stays under them.
  rerender(<Groups todo={["b"]} held={["c", "a", "d"]} />);
  expect(raised.sort()).toEqual([["a", 1], ["b", 0], ["c", 0], ["held", 0]]);
});

test("a row taking in the row that stood for it moves from where that stood: nothing fades out over it", () => {
  const { moves, at } = stubMotion();
  const fades: string[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    if (frames[0]!.opacity !== undefined) fades.push(this.dataset.motionKey ?? "gone");
    return animate.call(this, frames, timing);
  } as Element["animate"];
  const { rerender } = render(<List rows={["a", "request", "c"]} />);
  at(2000);
  // The reply comes and holds the request it passed on, under a new row at the top.
  rerender(<List rows={["new", "a", "reply request", "c"]} />);
  expect(fades).toEqual(["new"]);
  expect(moves.filter(({ key }) => key === "reply request").map(({ from }) => from)).toEqual(["translateY(-30px)"]);
});

test("a row taking in two rows moves from the first, and the second fades where it stood", () => {
  const { at } = stubMotion();
  const fades: string[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    if (frames[0]!.opacity !== undefined) fades.push(this.dataset.motionKey ?? "gone");
    return animate.call(this, frames, timing);
  } as Element["animate"];
  const { rerender } = render(<List rows={["a", "first", "second", "c"]} />);
  at(2000);
  rerender(<List rows={["new", "a", "reply first second", "c"]} />);
  expect(fades.sort()).toEqual(["gone", "new"]);
});

/** A list read below its top, its column holding the row that stood for `key` (by then perhaps taken into another). */
function ReadAs({ rows, held }: { rows: string[]; held: string }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [rows.join()], () => true, root => ({
    row: [...root.querySelectorAll<HTMLElement>("[data-motion-key]")].find(row => row.dataset.motionKey!.split(" ").includes(held))!, shift: 0, key: held }));
  return <div ref={box}>{rows.map(row => <div key={row} data-motion-key={row} />)}</div>;
}

test("a row taking in two, held as the second it took in, stands where that one stood: the rows under it do not move", () => {
  const { moves, at } = stubMotion();
  const fades: string[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    if (frames[0]!.opacity !== undefined) fades.push(this.dataset.motionKey ?? "gone");
    return animate.call(this, frames, timing);
  } as Element["animate"];
  const { rerender } = render(<ReadAs rows={["a", "first", "second", "c", "d"]} held="second" />);
  at(2000);
  rerender(<ReadAs rows={["a", "reply first second", "c", "d"]} held="second" />);
  expect(moves.filter(({ key }) => key !== "a")).toEqual([]);
  expect(fades).toEqual(["gone"]);
});

test("an arriving row's reveal reaches only a little past its top and sides: a clip as large as a screen is drawn so", () => {
  const { at } = stubMotion();
  const clips: string[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    for (const frame of frames) if (frame.clipPath) clips.push(String(frame.clipPath));
    return animate.call(this, frames, timing);
  } as Element["animate"];
  const { rerender } = render(<List rows={["a", "b"]} />);
  at(2000);
  rerender(<List rows={["new", "a", "b"]} />);
  expect(clips.length).toBeGreaterThan(0);
  for (const clip of clips) {
    const [top, right, , left] = /inset\(([^)]*)\)/.exec(clip)![1]!.split(/\s+/).map(Number.parseFloat);
    expect(Math.max(-top!, -right!, -left!)).toBeLessThanOrEqual(24);
  }
});


test("a row that clips itself opens by moving over what it holds, not by a clip edge that trails the rows under it", () => {
  const { at } = stubMotion();
  const drawn: Keyframe[][] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    drawn.push(frames);
    return animate.call(this, frames, timing);
  } as Element["animate"];
  const { rerender } = render(<List rows={["a", "b"]} contain="paint" />);
  at(2000);
  rerender(<List rows={["new", "a", "b"]} contain="paint" />);
  expect(drawn.some(frames => frames.some(frame => frame.translate !== undefined))).toBe(true);
  // A cut there may be, at the same place on every frame: its own, for when the row's containment is taken off.
  const cuts = drawn.filter(frames => frames.some(frame => frame.clipPath !== undefined));
  expect(cuts.length).toBeGreaterThan(0);
  for (const frames of cuts) expect(new Set(frames.map(frame => frame.clipPath)).size).toBe(1);
});

test("a place read again while a row is still opening stays the row's own, so the next change does not move it from where it was drawn", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const { moves, at } = stubMotion();
  // How far above its place the opening row is drawn.
  let lift = 0;
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    const row = this.getAttribute("data-motion-key");
    const top = row === null ? 0 : [...this.parentElement!.children].indexOf(this) * 30 - (row === "new" ? lift : 0);
    return { top, bottom: top + 30, height: 30, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  const computed = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = computed.call(window, element, pseudo);
    if (lift && element.getAttribute("data-motion-key") === "new") Object.defineProperty(style, "translate", { value: `0px ${-lift}px` });
    return style;
  });
  const { container, rerender } = render(<List rows={["a", "b"]} contain="paint" />);
  at(2000);
  rerender(<List rows={["new", "a", "b"]} contain="paint" />);
  lift = 20;
  fireEvent.scroll(container.firstElementChild!);
  act(() => { vi.advanceTimersByTime(200); });
  lift = 0;
  moves.splice(0);
  at(3000);
  rerender(<List rows={["new", "a"]} contain="paint" />);
  // No further than the little its own fade in (6px) leaves in these stubbed places, not the 20px it was lifted by.
  const moved = moves.filter(({ key }) => key === "new").map(({ from }) => Math.abs(Number.parseFloat(from.slice("translateY(".length))));
  expect(moved.filter(by => by > 6)).toEqual([]);
});

test("a row that goes fades in the list's box, placed against it, so whatever moves the list moves it too", () => {
  const { at } = stubMotion();
  const { container, rerender } = render(<List rows={["a", "b", "c"]} />);
  at(2000);
  rerender(<List rows={["a", "c"]} />);
  const [picture] = pictures(container);
  expect(container.firstElementChild!.contains(picture!)).toBe(true);
  expect([picture!.style.position, picture!.style.top]).toEqual(["absolute", "30px"]);
});

function Ticking({ rows, tick }: { rows: string[]; tick: number }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [rows.join(), tick]);
  return <div ref={box}>{rows.map(row => <div key={row} data-motion-key={row} />)}</div>;
}

test("a second change drawn in the frame a row arrives in still brings it in as new", () => {
  const { moves, at } = stubMotion();
  const { rerender } = render(<Ticking rows={["a", "b"]} tick={0} />);
  at(2000);
  rerender(<Ticking rows={["x", "a", "b"]} tick={0} />);
  moves.splice(0);
  // The next write's answer is drawn before the frame: "x" is still on its way in.
  rerender(<Ticking rows={["x", "a", "b"]} tick={1} />);
  expect(moves.map(({ key }) => key)).toContain("x");
});

test("rows pushed a screen away by many arriving above fade where they were seen as the new ones fade in", () => {
  const { moves, at } = stubMotion();
  const fades: string[] = [], going: string[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    if (frames[0]!.opacity === 0) fades.push(this.dataset.motionKey!);
    // A picture going is drawn where it stood, keyed no more, and named by what it shows.
    if (frames[0]!.opacity === 1) going.push(this.dataset.row!);
    return animate.call(this, frames, timing);
  } as Element["animate"];
  function Named({ rows }: { rows: string[] }) {
    const box = useRef<HTMLDivElement>(null);
    useListMotion(box, [rows.join()]);
    return <div ref={box}>{rows.map(row => <div key={row} data-motion-key={row} data-row={row} />)}</div>;
  }
  const { rerender, container } = render(<Named rows={["a", "b"]} />);
  at(2000);
  // More than a window's height of rows (30px each) comes in above the two that were seen.
  const many = Array.from({ length: Math.ceil(window.innerHeight / 30) + 1 }, (_, at) => `n${at}`);
  rerender(<Named rows={[...many, "a", "b"]} />);
  const seen = many.filter((_, at) => at * 30 < window.innerHeight + 120);
  expect(fades).toEqual(seen);
  // They do not cross the screen: pictures of them fade where they stood, and they stay in the list where they land.
  expect(moves.filter(({ key }) => key === "a" || key === "b")).toEqual([]);
  expect(going).toEqual(["a", "b"]);
  expect([...container.querySelectorAll("[data-motion-key=a], [data-motion-key=b]")].map(each => (each as HTMLElement).dataset.row)).toEqual(["a", "b"]);
});

test("under reduced motion a change shows at once: no row fades in where nothing else stays drawn", () => {
  const { at } = stubMotion();
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const drawn: string[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    drawn.push(this.dataset.motionKey ?? "gone");
    return animate.call(this, frames, timing);
  } as Element["animate"];
  const { rerender } = render(<List rows={["a", "request", "b"]} />);
  at(2000);
  // Rows filling the window come in above, and a reply comes where the request stood.
  const many = Array.from({ length: Math.ceil(window.innerHeight / 30) + 1 }, (_, at) => `n${at}`);
  rerender(<List rows={[...many, "a", "reply", "b"]} />);
  expect(drawn).toEqual([]);
});

/** A short list of a work's rows (the work going on, its seats). */
function Rows({ rows }: { rows: string[] }) {
  const list = useRef<HTMLDivElement>(null);
  useRowsMove(list, rows.join());
  return <div ref={list}>{rows.map(row => <div key={row} data-moving-row={row} />)}</div>;
}

test("a work's new row comes in as a History row does: fading in, down the shift into its place", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(window, "getComputedStyle").mockImplementation(() => ({ getPropertyValue: (name: string) => name === "--motion-shift" ? "6px" : "200ms" }) as CSSStyleDeclaration);
  const entries: [string, Keyframe[]][] = [];
  const animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; });
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
    entries.push([this.dataset.movingRow!, frames]);
    return { cancel() {}, finished: new Promise(() => {}) } as unknown as Animation;
  } as unknown as Element["animate"];
  const { rerender } = render(<Rows rows={["a"]} />);
  rerender(<Rows rows={["a", "b"]} />);
  expect(entries).toEqual([["b", [{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }]]]);
});

test("rows moved only with their whole list stay in it, as something comes in over the list in the same change", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let top = 0;
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    return top + (this.dataset.movingRow ? [...this.parentElement!.children].indexOf(this) * 30 : 0);
  });
  const moved: string[] = [], animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; });
  Element.prototype.animate = function (this: HTMLElement) {
    if (this.dataset.movingRow) moved.push(this.dataset.movingRow);
    return { cancel() {}, finished: new Promise(() => {}) } as unknown as Animation;
  } as unknown as Element["animate"];
  function Slips({ rows }: { rows: string[] }) {
    const list = useRef<HTMLDivElement>(null);
    useRowsMove(list, rows.join());
    return <div ref={list}>{rows.map(row => <div key={row} data-moving-row={row} />)}</div>;
  }
  // Drawn after the list, so the list has read where its rows were before it comes in.
  function Answer() { top = 100; return null; }
  const { rerender } = render(<div><Slips rows={["a"]} /></div>);
  rerender(<div><Slips rows={["a", "b"]} /><Answer /></div>);
  expect(moved).toEqual(["b"]);
});

/** A list whose rows stand in a section's disclosure. */
function Section({ rows }: { rows: string[] }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [rows.join()]);
  return <div ref={box}><div data-disclosure-body data-open="true"><div data-disclosure-clip>
    {rows.map(row => <div key={row} data-motion-key={row} />)}
  </div></div></div>;
}

test("rows closing up into a disclosure that got shorter are not clipped at its new foot until they arrive", async () => {
  stubMotion();
  const laid = vi.mocked(Element.prototype.getBoundingClientRect).getMockImplementation()!;
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    if (!this.hasAttribute("data-disclosure-body")) return laid.call(this);
    const height = this.querySelectorAll("[data-motion-key]").length * 30;
    return { top: 0, bottom: height, height, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON() {} } as DOMRect;
  });
  const arrive: (() => void)[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    return Object.assign(animate.call(this, frames, timing), { finished: new Promise<void>(resolve => { arrive.push(resolve); }) });
  } as Element["animate"];
  const { rerender, container } = render(<Section rows={["a", "b", "c"]} />);
  vi.spyOn(performance, "now").mockReturnValue(2000);
  const body = container.querySelector("[data-disclosure-body]")!;
  rerender(<Section rows={["a", "c"]} />);
  expect(body.hasAttribute("data-rows-closing-up")).toBe(true);
  await act(async () => { for (const each of arrive.splice(0)) each(); });
  expect(body.hasAttribute("data-rows-closing-up")).toBe(false);
});

/** A list that watches what is drawn into it, its first row holding a disclosure. */
function Watched({ rows, words }: { rows: string[]; words: string }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [rows.join()], undefined, undefined, { watchesDrawing: true });
  return <div ref={box}>{rows.map(row => <div key={row} data-motion-key={row}>{row === "a" && <div data-disclosure-body>{words}</div>}</div>)}</div>;
}

test("a row resized while the disclosure in it opens moves none of the rows: the height is the disclosure's own", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const callbacks: ResizeObserverCallback[] = [];
  const Resize = globalThis.ResizeObserver;
  onTestFinished(() => { globalThis.ResizeObserver = Resize; });
  globalThis.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) { callbacks.push(cb); }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  let now = 0, body = 0, opening = false;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  // Rows of 30px, the first taller by its disclosure's height, one under the other.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const height = this.hasAttribute("data-disclosure-body") ? body : this.hasAttribute("data-motion-key") ? 30 + (this.querySelector("[data-disclosure-body]") ? body : 0) : 0;
    const at = this.hasAttribute("data-motion-key") ? [...this.parentElement!.children].slice(0, [...this.parentElement!.children].indexOf(this))
      .reduce((sum, each) => sum + each.getBoundingClientRect().height, 0) : 0;
    return { top: at, bottom: at + height, height, left: 0, right: 300, width: 300, x: 0, y: at, toJSON() {} } as DOMRect;
  });
  // The disclosure's height moves from nothing once it is pressed.
  const unfolding = { playState: "running", transitionProperty: "height", effect: { target: null as Element | null, getKeyframes: () => [{ height: "0px" }, { height: "100px" }], getComputedTiming: () => ({ endTime: 200, localTime: 16 }) } };
  vi.spyOn(Element.prototype, "getAnimations").mockImplementation(function (this: Element) {
    // Asked of the list, its rows and the disclosure itself; what is around the list moves nothing.
    const inList = this.matches("[data-motion-key], [data-disclosure-body]") || !!this.querySelector(":scope > [data-motion-key]");
    const disclosure = this.matches("[data-disclosure-body]") ? this : this.querySelector("[data-disclosure-body]");
    if (!opening || !disclosure || !inList) return [];
    unfolding.effect.target = disclosure;
    return [unfolding as unknown as Animation];
  });
  const moves: string[] = [];
  const animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; });
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
    if (frames[0]!.transform) moves.push(this.dataset.motionKey!);
    return { playState: "running", cancel() {}, finished: new Promise(() => {}), effect: { getTiming: () => ({}), getComputedTiming: () => ({ progress: 0 }) } } as unknown as Animation;
  } as unknown as Element["animate"];
  const { container, rerender } = render(<Watched rows={["a", "b", "c"]} words="closed" />);
  const firstRow = container.querySelector<HTMLElement>('[data-motion-key="a"]')!;
  now = 2000;
  // Pressed open, it is a frame on its way when the row's observed height grows.
  opening = true; body = 21;
  rerender(<Watched rows={["a", "b", "c"]} words="open" />);
  for (const cb of callbacks) {
    cb([{
      target: firstRow,
      borderBoxSize: [{ blockSize: 51, inlineSize: 300 }],
      contentRect: { height: 51, width: 300 },
    } as unknown as ResizeObserverEntry], {} as ResizeObserver);
  }
  expect(moves).toEqual([]);
});

test("when a visible row grows in height on its own, the rows below it glide down without observing offscreen rows", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const callbacks: ResizeObserverCallback[] = [];
  const observed = new Set<Element>();
  const Resize = globalThis.ResizeObserver;
  onTestFinished(() => { globalThis.ResizeObserver = Resize; });
  globalThis.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) { callbacks.push(cb); }
    observe(target: Element) { observed.add(target); }
    unobserve(target: Element) { observed.delete(target); }
    disconnect() { observed.clear(); }
  } as unknown as typeof ResizeObserver;
  let now = 0, extra = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const rows = Array.from({ length: 60 }, (_, i) => `r${i}`);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.hasAttribute("data-motion-key")) {
      const index = [...this.parentElement!.children].indexOf(this);
      const height = 100 + (index === 0 ? extra : 0);
      const top = index === 0 ? 0 : 100 + extra + (index - 1) * 100;
      return { top, bottom: top + height, height, left: 0, right: 320, width: 320, x: 0, y: top, toJSON() {} } as DOMRect;
    }
    const height = rows.length * 100 + extra;
    return { top: 0, bottom: height, height, left: 0, right: 320, width: 320, x: 0, y: 0, toJSON() {} } as DOMRect;
  });
  const moves: [string, string][] = [];
  const animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; });
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
    if (frames[0]!.transform && this.dataset.motionKey) moves.push([this.dataset.motionKey, String(frames[0]!.transform)]);
    return { playState: "running", startTime: null, cancel() {}, finished: new Promise(() => {}),
      effect: { getTiming: () => ({}), getComputedTiming: () => ({ progress: 0 }) } } as unknown as Animation;
  } as unknown as Element["animate"];

  const { container } = render(<Watched rows={rows} words="short" />);
  const firstRow = container.querySelector<HTMLElement>('[data-motion-key="r0"]')!;
  const farRow = container.querySelector<HTMLElement>('[data-motion-key="r50"]')!;
  expect(observed.has(firstRow)).toBe(true);
  expect(observed.has(farRow)).toBe(false);

  // After settling, row r0 grows by 24px (e.g. words wrap to another line): visible rows below it glide down by 24px.
  now = 2000;
  extra = 24;
  for (const cb of callbacks) {
    cb([{
      target: firstRow,
      borderBoxSize: [{ blockSize: 124, inlineSize: 320 }],
      contentRect: { height: 124, width: 320 },
    } as unknown as ResizeObserverEntry], {} as ResizeObserver);
  }
  expect(moves.slice(0, 3)).toEqual([
    ["r1", "translateY(-24px)"],
    ["r2", "translateY(-24px)"],
    ["r3", "translateY(-24px)"],
  ]);
  expect(moves.some(([key]) => key === "r50")).toBe(false);
});

/** A card standing on a ground of its own, `tall` px high, over a row; with `news`, a 40px row arrived between them. */
function Grounded({ tall, news = false }: { tall: number; news?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [tall, news]);
  return <div ref={box} data-news={news}>
    <div data-motion-key="card" data-tall={tall} style={{ position: "relative" }}><div data-motion-ground /></div>
    {news && <div data-motion-key="new" />}
    <div data-motion-key="row" />
  </div>;
}

/** Renders `Grounded`, with each element's place read from its marks, and the moves started on each element. */
function watchGrounded() {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const list = this.closest("[data-news]"), tall = Number(list?.querySelector("[data-tall]")?.getAttribute("data-tall") ?? 0);
    const news = list?.getAttribute("data-news") === "true" ? 40 : 0;
    const [top, height] = this.matches("[data-motion-key=row]") ? [tall + news, 30] : this.matches("[data-motion-key=new]") ? [tall, 40]
      : this.matches("[data-tall], [data-motion-ground]") ? [0, tall] : [0, 0];
    return { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  const drawn: { on: string; frames: Keyframe[] }[] = [], runs: { playState: string }[] = [];
  const animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; });
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    drawn.push({ on: this.dataset.motionKey ?? (this.hasAttribute("data-motion-ground") ? "ground" : this.dataset.motionFoot ? "foot" : "?"), frames });
    const run = { playState: "running", startTime: null, cancel() {}, finished: new Promise(() => {}), effect: { getTiming: () => timing, getComputedTiming: () => ({ progress: 0 }) } };
    runs.push(run);
    return run as unknown as Animation;
  } as Element["animate"];
  const view = render(<Grounded tall={30} />);
  const next = (props: { tall: number; news?: boolean }) => {
    for (const run of runs) run.playState = "finished";
    drawn.splice(0);
    now += 2000;
    view.rerender(<Grounded {...props} />);
  };
  /** The first move on `on` that draws `what`. */
  const move = (on: string, what: "transform" | "clipPath") => drawn.find(each => each.on === on && each.frames[0]![what] !== undefined)?.frames;
  return { next, move };
}
/** How much of a box's foot a clip `inset(top sides foot …)` hides. */
const hides = (frame: Keyframe) => Number.parseFloat(String(frame.clipPath).replace(/^inset\(/, "").split(/\s+/)[2]!);
const moved = (frame: Keyframe) => Number.parseFloat(String(frame.transform).replace(/^translateY\(/, ""));

test("a ground's foot moves with the row under it as the card grows or shrinks, rather than at once", () => {
  const { next, move } = watchGrounded();
  // Grown by 20px: the row starts where it stood, and the ground's new 20px are hidden until the row has moved.
  next({ tall: 50 });
  expect(moved(move("row", "transform")![0]!)).toBe(-20);
  expect([hides(move("ground", "clipPath")![0]!), hides(move("ground", "clipPath")!.at(-1)!)]).toEqual([20, 0]);
  // Shrunk by 20px: the ground is drawn on to where its foot stood (a foot under it), closing up with the row.
  next({ tall: 30 });
  expect(moved(move("row", "transform")![0]!)).toBe(20);
  expect(move("foot", "transform")!.map(moved)).toEqual([0, -20]);
  // Grown again once that has ended: the foot it had is no part of what is drawn now.
  next({ tall: 50 });
  expect(hides(move("ground", "clipPath")![0]!)).toBe(20);
});

test("a row arriving under a card at the same time is neither held behind an empty gap nor drawn over by the card", () => {
  const { next, move } = watchGrounded();
  // Grown by 20px as a 40px row arrives under it: the row under both comes down 60px.
  next({ tall: 50, news: true });
  const ground = move("ground", "clipPath")!;
  expect(hides(ground[0]!)).toBe(20);
  // All of it shows once the row under has come the arriving row's 40px of its 60px, not only as that row lands.
  expect(ground.find(frame => hides(frame) === 0)!.offset).toBeCloseTo(1 - 40 / 60);
  // Shrunk by 100px as that row arrives anew: the row shows at once under the card, so no foot is drawn behind it.
  next({ tall: 130 });
  next({ tall: 30, news: true });
  expect(move("foot", "transform")).toBeUndefined();
});

/** A card that hands its place to a taller row, over a row that the change pushes down. */
function Handoff({ done }: { done: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [done]);
  return <div ref={box}>
    {done ? <div key="report" data-motion-key="report"><div data-fold-surface=""><p>words</p></div></div>
      : <div key="card" data-motion-key="card" style={{ position: "relative" }}><div data-motion-ground>work</div></div>}
    <div data-motion-key="row" />
  </div>;
}

test("a row taking a card's place shows its surface at once and only its words later, over a card that fades unfolded", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let pushed = 30, now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [top, height] = this.matches("[data-motion-key=row]") ? [pushed, 30] : this.matches("[data-motion-key]") ? [0, pushed] : [0, 0];
    return { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  const drawn: { on: Element; frames: Keyframe[]; timing: KeyframeAnimationOptions }[] = [];
  const animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; });
  Element.prototype.animate = function (this: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    drawn.push({ on: this, frames, timing });
    return { playState: "running", startTime: null, cancel() {}, finished: new Promise(() => {}),
      effect: { getTiming: () => timing, getComputedTiming: () => ({ progress: 0 }) } } as unknown as Animation;
  } as Element["animate"];
  const view = render(<Handoff done={false} />);
  drawn.splice(0);
  pushed = 100;
  now += 2000;
  view.rerender(<Handoff done />);
  const faded = drawn.filter(each => each.frames[0]!.opacity === 0).map(each => each.on);
  expect(faded).toContain(view.container.querySelector("p"));
  // They begin before the card going has faded out, so no frame has neither.
  const coming = drawn.find(each => each.on === view.container.querySelector("p"))!;
  const going = drawn.find(each => each.frames[0]!.opacity === 1 && each.frames.at(-1)!.opacity === 0)!;
  expect(Number(coming.timing.delay)).toBeLessThan(Number(going.timing.duration));
  expect(faded.filter(on => on.matches("[data-motion-key=report], [data-fold-surface]"))).toEqual([]);
  // The card's picture stays where it stands: nothing under it closes up.
  const lifts = drawn.flatMap(each => each.frames.flatMap(frame => frame.translate ?? []));
  expect(lifts.length).toBeGreaterThan(0);
  expect(new Set(lifts)).toEqual(new Set(["0px 0px"]));
});

test("continuous ResizeObserver ticks during a height transition skip per-frame measurement and settle once on transitionend", () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const { moves, at } = stubMotion();
  const callbacks: ResizeObserverCallback[] = [];
  const Resize = globalThis.ResizeObserver;
  onTestFinished(() => { globalThis.ResizeObserver = Resize; });
  globalThis.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) { callbacks.push(cb); }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  let body = 0;
  const layout = vi.mocked(Element.prototype.getBoundingClientRect);
  layout.mockImplementation(function (this: Element) {
    if (this.hasAttribute("data-motion-key")) {
      const siblings = [...this.parentElement!.children];
      const index = siblings.indexOf(this);
      const height = 30 + (index === 0 ? body : 0);
      const top = index === 0 ? 0 : 30 + body + (index - 1) * 30;
      return { top, bottom: top + height, height, left: 0, right: 300, width: 300, x: 0, y: top, toJSON() {} } as DOMRect;
    }
    const total = 90 + body;
    return { top: 0, bottom: total, height: total, left: 0, right: 300, width: 300, x: 0, y: 0, toJSON() {} } as DOMRect;
  });

  const { container, rerender } = render(<Watched rows={["a", "b", "c"]} words="closed" />);
  const root = container.firstElementChild as HTMLElement;
  const disclosure = container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  layout.mockClear();

  // Simulate 10 animation frames of a height transition resizing the list without calling getBoundingClientRect.
  for (let step = 1; step <= 10; step++) {
    body = step * 10;
    for (const cb of callbacks) {
      cb([{
        target: root,
        borderBoxSize: [{ blockSize: 90 + body, inlineSize: 300 }],
        contentRect: { height: 90 + body, width: 300 },
      } as unknown as ResizeObserverEntry], {} as ResizeObserver);
    }
  }
  expect(layout).not.toHaveBeenCalled();

  // Once the height transition ends, spots settle in a single measure pass (root + 3 items).
  const end = new Event("transitionend", { bubbles: true });
  Object.defineProperty(end, "propertyName", { value: "height" });
  disclosure.dispatchEvent(end);
  expect(layout).toHaveBeenCalledTimes(4);

  // Subsequent list changes animate cleanly from the settled post-transition positions.
  at(2000);
  rerender(<Watched rows={["a", "new", "b", "c"]} words="closed" />);
  expect(moves.filter(({ key }) => key === "b" || key === "c").map(({ key, from }) => [key, from])).toEqual([
    ["b", "translateY(-30px)"],
    ["c", "translateY(-30px)"],
  ]);

  // A new row arriving while another row's height transition is still dirty keeps its own arrival animation,
  // and a second arrival in the same frame does not reuse stale pre-height-change coordinates for existing rows.
  moves.length = 0;
  body = 140;
  for (const cb of callbacks) {
    cb([{
      target: root,
      borderBoxSize: [{ blockSize: 120 + body, inlineSize: 300 }],
      contentRect: { height: 120 + body, width: 300 },
    } as unknown as ResizeObserverEntry], {} as ResizeObserver);
  }
  at(2500);
  rerender(<Watched rows={["arrived", "a", "new", "b", "c"]} words="closed" />);
  expect(moves.some(({ key }) => key === "arrived")).toBe(true);
  moves.length = 0;
  rerender(<Watched rows={["arrived2", "arrived", "a", "new", "b", "c"]} words="closed" />);
  expect(moves.find(({ key }) => key === "b")?.from).toBe("translateY(-30px)");
});

test("text updates inside existing rows trigger no layout reads, while actual height resizes during initial settling defer to one settle", async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const { at } = stubMotion();
  const callbacks: ResizeObserverCallback[] = [];
  const Resize = globalThis.ResizeObserver;
  onTestFinished(() => { globalThis.ResizeObserver = Resize; });
  globalThis.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) { callbacks.push(cb); }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  const layout = vi.mocked(Element.prototype.getBoundingClientRect);

  const { container, rerender } = render(<Watched rows={["a", "b", "c"]} words="v0" />);
  const firstRow = container.querySelector<HTMLElement>('[data-motion-key="a"]')!;
  layout.mockClear();

  // Text-only updates inside an existing row must not force layout or schedule a settle pass.
  at(50);
  for (const words of ["v1", "v2", "v3"]) {
    rerender(<Watched rows={["a", "b", "c"]} words={words} />);
    await Promise.resolve();
  }
  vi.advanceTimersByTime(150);
  expect(layout).not.toHaveBeenCalled();

  // Actual height changes on a visible row during settling defer into one single settle pass.
  for (const height of [40, 50, 60]) {
    for (const cb of callbacks) {
      cb([{
        target: firstRow,
        borderBoxSize: [{ blockSize: height, inlineSize: 300 }],
        contentRect: { height, width: 300 },
      } as unknown as ResizeObserverEntry], {} as ResizeObserver);
    }
  }
  expect(layout).not.toHaveBeenCalled();

  vi.advanceTimersByTime(150);
  expect(layout).toHaveBeenCalledTimes(4);
});

test("long list arrivals and text updates skip measuring offscreen rows while still animating visible rows", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const measuredKeys: string[] = [];
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.hasAttribute("data-motion-key")) {
      measuredKeys.push((this as HTMLElement).dataset.motionKey!);
      const index = [...this.parentElement!.children].indexOf(this);
      const top = index * 100;
      return { top, bottom: top + 100, height: 100, left: 0, right: 320, width: 320, x: 0, y: top, toJSON() {} } as DOMRect;
    }
    const height = this.children.length * 100;
    return { top: 0, bottom: height, height, left: 0, right: 320, width: 320, x: 0, y: 0, toJSON() {} } as DOMRect;
  });

  const moves: { key: string; from: string }[] = [];
  const fades: string[] = [];
  const animate = Element.prototype.animate;
  onTestFinished(() => { Element.prototype.animate = animate; });
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    if (frames[0]!.transform) moves.push({ key: this.dataset.motionKey!, from: String(frames[0]!.transform) });
    if (frames[0]!.opacity === 0) fades.push(this.dataset.motionKey!);
    return { playState: "running", startTime: null, cancel() {}, finished: new Promise(() => {}),
      effect: { getTiming: () => timing, getComputedTiming: () => ({ progress: 0 }) } } as unknown as Animation;
  } as unknown as Element["animate"];

  function LongWatched({ rows, tick }: { rows: string[]; tick: number }) {
    const box = useRef<HTMLDivElement>(null);
    useListMotion(box, [rows.join()], undefined, undefined, { watchesDrawing: true });
    return <div ref={box}>{rows.map((row, idx) => <div key={row} data-motion-key={row}>{idx === 0 ? `live-${tick}` : row}</div>)}</div>;
  }

  const initialRows = Array.from({ length: 120 }, (_, i) => `r${i}`);
  const { rerender } = render(<LongWatched rows={initialRows} tick={0} />);

  measuredKeys.length = 0;
  now = 2000;
  // Text-only live update inside row 0: zero layout reads on any row.
  rerender(<LongWatched rows={initialRows} tick={1} />);
  await Promise.resolve();
  expect(measuredKeys).toEqual([]);

  // A new row arrives at the top: visible rows animate, while far-offscreen rows (r40..r119) are never measured.
  rerender(<LongWatched rows={["new0", ...initialRows]} tick={1} />);
  expect(fades).toContain("new0");
  expect(moves.find(m => m.key === "r0")?.from).toBe("translateY(-100px)");
  const offscreenRead = measuredKeys.filter(key => {
    const n = Number(key.replace(/^r/, ""));
    return Number.isFinite(n) && n >= 40;
  });
  expect(offscreenRead).toEqual([]);
});

/** A list in a scroller, four rows of 30px in a 90px-tall viewport. */
function Scrolled({ rows, tick = 0 }: { rows: string[]; tick?: number }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [rows.join(), tick]);
  return (
    <div data-scroller style={{ overflowY: "auto" }}>
      <div ref={box} data-list>{rows.map(row => <div key={row} data-motion-key={row} />)}</div>
    </div>
  );
}

test("a row leaving at the foot of a scrolled list keeps the scroll where it was and carries it back with the rows, while an explicit scroll is shown at once", async () => {
  const { moves, at } = stubMotion();
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const drawFrame = () => act(() => { for (const frame of frames.splice(0)) frame(0); });
  // Every move is half way until the test ends them all: drawn at their end, then told as over.
  let over = false;
  const ends: (() => void)[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[], timing: KeyframeAnimationOptions) {
    const finished = new Promise<void>(resolve => { ends.push(resolve); });
    return Object.assign(animate.call(this, keyframes, timing), { finished,
      effect: { getTiming: () => timing, getComputedTiming: () => ({ progress: over ? 1 : 0.5 }) } });
  } as Element["animate"];
  const endMoves = async () => {
    over = true;
    drawFrame();
    await act(async () => { for (const end of ends.splice(0)) end(); });
    over = false;
  };
  const layout = vi.mocked(Element.prototype.getBoundingClientRect);
  let scrollTop = 30;
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-scroller") ? scrollTop : 0;
  });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) {
    if (this.hasAttribute("data-scroller")) scrollTop = value;
  });
  // What stands after the list in the scroller.
  let under = 0;
  // The list is as tall as its rows, or as it is kept.
  const tall = (list: HTMLElement) => Math.max(list.querySelectorAll(":scope > [data-motion-key]").length * 30,
    Number.parseFloat(list.style.minHeight) || 0);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-list") ? tall(this) : 0;
  });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-scroller") ? tall(this.querySelector<HTMLElement>("[data-list]")!) + under : 0;
  });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-scroller") ? 90 : 0;
  });
  // The viewport's top is 100px down; when a row goes, layout clamps the scroller back a row, as a browser does.
  layout.mockImplementation(function (this: Element) {
    const rect = (top: number, height: number) =>
      ({ top, bottom: top + height, height, left: 0, right: 300, width: 300, x: 0, y: top, toJSON() {} }) as DOMRect;
    if (this.hasAttribute("data-list")) {
      const height = tall(this as HTMLElement);
      scrollTop = Math.min(scrollTop, Math.max(0, height + under - 90));
      return rect(100 - scrollTop, height);
    }
    if (this.hasAttribute("data-motion-key")) {
      const index = [...this.parentElement!.children].indexOf(this);
      return rect(100 - scrollTop + index * 30, 30);
    }
    return rect(0, 30);
  });
  const view = render(<Scrolled rows={["a", "b", "c", "d"]} />);
  at(2000);
  // "b" goes while scrolled to the foot: the scroller does not clamp; only the rows under "b" move, and "b" fades
  // where it stood.
  view.rerender(<Scrolled rows={["a", "c", "d"]} />);
  const list = view.container.querySelector<HTMLElement>("[data-list]")!;
  expect(moves.map(({ key, from }) => [key, from])).toEqual([["c", "translateY(30px)"], ["d", "translateY(30px)"]]);
  expect(scrollTop).toBe(30);
  const [picture] = pictures(view.container);
  expect(picture!.style.top).toBe("30px");
  picture!.remove();
  // Another change on the way does not jump the scroller.
  drawFrame();
  const onTheWay = scrollTop;
  view.rerender(<Scrolled rows={["a", "c", "d"]} tick={1} />);
  expect(scrollTop).toBe(onTheWay);
  // At the end the scroller stands where the shorter list can, and nothing keeps the list taller.
  await endMoves();
  expect([scrollTop, list.style.minHeight]).toEqual([0, ""]);
  view.unmount();
  // Clamped by what stands after it getting shorter, the list, itself no shorter, is not kept taller.
  under = 30;
  scrollTop = 30;
  at(3000);
  const other = render(<Scrolled rows={["a", "b", "c"]} />);
  at(3500);
  under = 0;
  other.rerender(<Scrolled rows={["a", "b", "c"]} tick={1} />);
  expect([scrollTop, other.container.querySelector<HTMLElement>("[data-list]")!.style.minHeight]).toEqual([0, ""]);
  other.unmount();
  // An explicit scroll of a row, not clamped by the edge, is shown at once and none of the rows glides from its old place.
  moves.length = 0;
  scrollTop = 0;
  at(4000);
  const explicit = render(<Scrolled rows={["a", "b", "c", "d"]} />);
  scrollTop = 30;
  at(5000);
  explicit.rerender(<Scrolled rows={["a", "b", "c", "d"]} tick={1} />);
  expect(moves).toEqual([]);
  explicit.unmount();
  // A script scrolls to the top as the last row goes: the scroller is not at its end, so nothing was clamped off.
  scrollTop = 90;
  at(6000);
  const toTop = render(<Scrolled rows={["a", "b", "c", "d", "e", "f"]} />);
  at(7000);
  scrollTop = 0;
  toTop.rerender(<Scrolled rows={["a", "b", "c", "d", "e"]} />);
  expect(moves).toEqual([]);
  toTop.unmount();
  // A script scrolls in a task of its own, short of the new end, before the scroll event and before the last row goes.
  scrollTop = 90;
  at(8000);
  const nearEnd = render(<Scrolled rows={["a", "b", "c", "d", "e", "f"]} />);
  at(9000);
  scrollTop = 59;
  nearEnd.rerender(<Scrolled rows={["a", "b", "c", "d", "e"]} />);
  expect(moves).toEqual([]);
  nearEnd.unmount();
  // The same, after an earlier change in the same frame: the scroll between the two changes is shown at once too.
  scrollTop = 90;
  at(10000);
  const twice = render(<Scrolled rows={["a", "b", "c", "d", "e", "f"]} />);
  at(11000);
  twice.rerender(<Scrolled rows={["a", "b", "c", "d", "e", "f"]} tick={1} />);
  scrollTop = 59;
  twice.rerender(<Scrolled rows={["a", "b", "c", "d", "e"]} tick={1} />);
  expect(moves).toEqual([]);
  twice.unmount();
});

test("a list carried by a flow glide of the same frame goes on its clock and curve, one made before it does not; one in a disclosure starts with it", async () => {
  const { at } = stubMotion();
  // Animations are read back from the element they run on, as a browser does; one not yet drawn has no start time.
  const running = new Map<Element, Animation[]>(), moves: [string, string, string, unknown, unknown][] = [];
  const animate = Element.prototype.animate, getAnimations = Element.prototype.getAnimations;
  onTestFinished(() => { Element.prototype.getAnimations = getAnimations; });
  Element.prototype.getAnimations = function (this: Element) { return running.get(this) ?? []; };
  const made: { startTime: number | null }[] = [];
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    const animation = animate.call(this, frames, timing);
    if (frames[0]!.transform) made.push(animation as unknown as { startTime: number | null });
    running.set(this, [...running.get(this) ?? [], animation]);
    if (frames[0]!.transform) moves.push([this.dataset.motionKey ?? this.id ?? "",
      String(frames[0]!.transform), String(frames.at(-1)!.transform), timing.duration, timing.easing]);
    return animation;
  } as Element["animate"];
  const page = (rows: string[]) => <><div id="above" /><div id="carrier"><List rows={rows} /></div></>;
  const { container, rerender } = render(page(["a", "b", "c"]));
  at(2000);
  // The section above grows by the row that leaves the list for it.
  glideFlowAround(container.querySelector<HTMLElement>("#above")!, { from: -30, to: 0 }, { duration: 240, easing: "linear" });
  moves.splice(0);
  rerender(page(["a", "c"]));
  expect(moves).toEqual([["c", "translateY(30px)", "none", 240, "linear"]]);
  // Neither is drawn yet: the list's move takes the clock the glide is then given.
  await act(async () => { (made[0] as unknown as { drawn(time: number): void }).drawn(2016); });
  expect(made.map(({ startTime }) => startTime)).toEqual([2016, 2016]);
  // A glide made in an earlier frame only takes the list's box along: the row moves its own way, on its own clock.
  cleanup(); running.clear(); at(4000);
  const later = render(page(["a", "b", "c"]));
  at(6000);
  glideFlowAround(later.container.querySelector<HTMLElement>("#above")!, { from: -30, to: 0 }, { duration: 240, easing: "linear" });
  made.at(-1)!.startTime = 6000;
  at(6120);
  moves.splice(0); made.splice(0);
  later.rerender(page(["a", "c"]));
  expect(moves).toEqual([["c", "translateY(30px)", "none", 200, expect.not.stringMatching("^linear$")]]);
  expect(made.map(({ startTime }) => startTime)).toEqual([null]);
  // A card folding around the list still waits for its clock: the rows start on it once it has one, not a frame later.
  cleanup(); running.clear(); at(8000);
  const card = (rows: string[]) => <div id="clip"><List rows={rows} /></div>;
  const folding = render(card(["a", "b", "c"]));
  at(10000);
  const fold = Object.assign(folding.container.querySelector("#clip")!.animate([{ opacity: 1 }], {}), { id: "fold-clip" });
  made.splice(0);
  folding.rerender(card(["a", "c"]));
  await act(async () => { (fold as unknown as { drawn(time: number): void }).drawn(10016); });
  expect(made.map(({ startTime }) => startTime)).toEqual([10016]);
});

test("the row under a body that unfolds goes one way: not moved again for a fold not yet drawn, and on the fold's clock", () => {
  const { at } = stubMotion();
  // Rows are 30px unless told taller; "b" is drawn off its place by the fold's glide. Animations are read back under a box
  // as a browser does, on the element they run on.
  let glided = 0;
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    const tall = (each: Element) => Number(each.getAttribute("data-tall") ?? 30);
    const before = this.hasAttribute("data-motion-key") ? [...this.parentElement!.children].slice(0, [...this.parentElement!.children].indexOf(this)) : [];
    const top = before.reduce((sum, each) => sum + tall(each), 0) + (this.getAttribute("data-motion-key") === "b" ? glided : 0);
    return { top, bottom: top + tall(this), height: tall(this), left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  vi.stubGlobal("KeyframeEffect", class {});
  const running: { target: Element; id?: string }[] = [], moves: [string, unknown, unknown][] = [];
  const animate = Element.prototype.animate, getAnimations = Element.prototype.getAnimations;
  onTestFinished(() => { Element.prototype.animate = animate; Element.prototype.getAnimations = getAnimations; });
  Element.prototype.getAnimations = function (this: Element, options?: { subtree?: boolean }) {
    return running.filter(each => options?.subtree ? this.contains(each.target) : this === each.target) as unknown as Animation[];
  };
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    const animation = { target: this as Element, id: timing.id, startTime: null, pending: true, playState: "running", cancel() {},
      finished: new Promise(() => {}), ready: new Promise(() => {}),
      effect: { target: this, getTiming: () => timing, getComputedTiming: () => ({ progress: 0 }) } };
    running.push(animation);
    if (frames[0]!.transform && timing.id !== "fold-clip") moves.push([this.dataset.motionKey!, timing.duration, timing.easing]);
    return animation as unknown as Animation;
  } as unknown as Element["animate"];
  function Rows({ rows, tall }: { rows: string[]; tall: number }) {
    const box = useRef<HTMLDivElement>(null);
    useListMotion(box, [rows.join(), tall]);
    return <div ref={box}>{rows.map(row => <div key={row} data-motion-key={row} data-tall={row === "a" ? tall : 30} />)}</div>;
  }
  const { container, rerender } = render(<Rows rows={["a", "b"]} tall={30} />);
  at(4000);
  // "a" unfolds by 30px: the fold glides "b" down, and the list only hears of it a frame later, before it is drawn.
  glideFlowAround(container.querySelector<HTMLElement>('[data-motion-key="a"]')!, { from: -30, to: 0 }, { duration: 320, easing: "linear" });
  moves.splice(0);
  at(4016);
  glided = -30;
  rerender(<Rows rows={["a", "b"]} tall={60} />);
  expect(moves).toEqual([]);
  glided = 0;
  // A row leaving while a disclosure in the list waits to unfold: what moves up goes over its time and curve.
  running.length = 0; at(8000);
  rerender(<Rows rows={["a", "b", "c"]} tall={60} />);
  running.length = 0; moves.splice(0); at(9000);
  container.querySelector('[data-motion-key="a"]')!.animate([{ opacity: 1 }], { id: "fold-clip", duration: 320, easing: "linear" });
  rerender(<Rows rows={["a", "c"]} tall={60} />);
  expect(moves).toEqual([["c", 320, "linear"]]);
});

/** Cards of rows: a card is a 30px heading over its rows, 30px each, and both cards and rows are the list's items. */
function Cards({ cards }: { cards: Record<string, string[]> }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [JSON.stringify(cards)]);
  return <div ref={box}>{Object.entries(cards).map(([card, rows]) => <div key={card} data-motion-key={card}>
    {rows.map(row => <div key={row} data-motion-key={row} />)}
  </div>)}</div>;
}

function stubCards() {
  const stubbed = stubMotion();
  const height = (at: Element): number => at.parentElement?.closest("[data-motion-key]") ? 30 : 30 + at.children.length * 30;
  const top = (at: Element): number => {
    const holder = at.parentElement;
    if (!holder || !at.hasAttribute("data-motion-key")) return 0;
    const before = [...holder.children].slice(0, [...holder.children].indexOf(at)).reduce((sum, each) => sum + height(each), 0);
    return top(holder) + before + (holder.hasAttribute("data-motion-key") ? 30 : 0);
  };
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    const at = top(this), tall = height(this);
    return { top: at, bottom: at + tall, height: tall, left: 0, right: 0, width: 0, x: 0, y: at, toJSON() {} } as DOMRect;
  });
  const fades: string[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    if (frames[0]!.opacity === 0) fades.push(this.dataset.motionKey!);
    return animate.call(this, frames, timing);
  } as Element["animate"];
  return { ...stubbed, fades };
}

test("a row in a card that moves goes only the way its card does not take it", () => {
  const { moves, at } = stubCards();
  const { rerender } = render(<Cards cards={{ A: ["a"], B: ["b", "c"] }} />);
  at(2000);
  // A row arrives in the first card, so the second goes down a row; another arrives in that one, over its rows.
  rerender(<Cards cards={{ A: ["a", "new"], B: ["over", "b", "c"] }} />);
  expect(moves.filter(({ from }) => from !== "translateY(-6px)").map(({ key, from }) => [key, from]))
    .toEqual([["B", "translateY(-30px)"], ["b", "translateY(-30px)"], ["c", "translateY(-30px)"]]);
});

test("a card comes in and goes as one: its rows neither fade nor move by themselves", () => {
  const { moves, fades, at } = stubCards();
  const { rerender } = render(<Cards cards={{ A: ["a"] }} />);
  at(2000);
  rerender(<Cards cards={{ new: ["x", "y"], A: ["a"] }} />);
  expect(fades).toEqual(["new"]);
  expect(moves.map(({ key }) => key).sort()).toEqual(["A", "new"]);
  at(4000);
  rerender(<Cards cards={{ A: ["a"] }} />);
  expect(pictures()).toHaveLength(1);
  expect(pictures()[0]!.children).toHaveLength(2);
});

test("cards a hand lets go of move from where it left them, and none moves under one it holds", () => {
  const { moves, at } = stubCards();
  const { container, rerender } = render(<Cards cards={{ A: ["a"], B: ["b"] }} />);
  const card = (key: string) => container.querySelector<HTMLElement>(`[data-motion-key="${key}"]`)!;
  at(2000);
  card("A").setAttribute("data-dragged", "");
  rerender(<Cards cards={{ A: ["a"], B: ["b0", "b"] }} />);
  expect(moves).toEqual([]);
  at(2500);
  // Let go below the other, which had made room: the two trade places in the same change.
  card("A").removeAttribute("data-dragged");
  const tops = new Map([[card("A"), 95], [card("B"), 0]]);
  rerender(<Cards cards={{ B: ["b0", "b"], A: ["a"] }} />);
  moves.splice(0);
  letGo(tops);
  expect(moves.map(({ key, from }) => [key, from])).toEqual([["A", "translateY(5px)"]]);
});

test("a row arriving above a fold under way moves what the fold moves by its own way only, and adds to the fold", () => {
  const { at } = stubCards();
  const { container, rerender } = render(<Cards cards={{ A: ["a", "b"], B: [], C: [] }} />);
  at(2000);
  const made: { key: string; by: string; frames: Keyframe[] }[] = [], running: Animation[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    made.push({ key: this.dataset.motionKey!, by: "translate" in frames[0]! ? "translate" : "transform", frames });
    const animation = animate.call(this, frames, timing);
    Object.assign(animation.effect!, { target: this, getKeyframes: () => frames });
    running.push(animation);
    return animation;
  } as Element["animate"];
  container.firstElementChild!.getAnimations = () => running;
  // The second card closes, half way: the one after it is drawn 30px up on its way 60px up.
  const placed = vi.mocked(Element.prototype.getBoundingClientRect).getMockImplementation()!;
  glideFlowAround(container.querySelector<HTMLElement>('[data-motion-key="B"]')!, { from: 0, to: -60 }, { duration: 240, easing: "linear" });
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    const box = placed.call(this), up = this.matches('[data-motion-key="C"]') ? 30 : 0;
    return { ...box, top: box.top - up, bottom: box.bottom - up, y: box.y - up } as DOMRect;
  });
  at(2120);
  made.splice(0);
  rerender(<Cards cards={{ A: ["new", "a", "b"], B: [], C: [] }} />);
  expect(made.filter(({ key }) => key === "C").map(({ by, frames }) => [by, frames[0]![by]])).toEqual([["translate", "0px -30px"]]);
});
