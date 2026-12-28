import { useRef } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, expect, test, vi, onTestFinished } from "vitest";
import { DisclosureBody, registerFoldAnchor } from "@/components/ui/disclosure";
import { HandedLine, useHandOver } from "@/components/ui/hand-over";
import { keepReading } from "@/lib/keep-reading";
import { glideFlowAround, useListMotion } from "@/lib/motion";
import { afterDrawn, askedFor, carryScroll, flushFrame, takeOver } from "@/lib/scroll-hub";

type RecordedAnimation = {
  target: HTMLElement;
  frames: Keyframe[];
  options: KeyframeAnimationOptions;
  animation: Animation;
  finish: () => void;
};

/** Stubs Element.animate and Element.getAnimations so compositor fold tests run through the real WAAPI lifecycle. */
function installWaapiHarness(now = () => 0, { starts = 0, lag = 0 } = {}) {
  const active = new Map<Element, Set<Animation>>();
  const recorded: RecordedAnimation[] = [];

  HTMLElement.prototype.animate = function (
    this: HTMLElement,
    frames: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions,
  ) {
    const opts: KeyframeAnimationOptions = typeof options === "number" ? { duration: options } : { ...options };
    const startAt = now() + starts;
    let state: AnimationPlayState = "running", moved: CSSNumberish | null = null, told: CSSNumberish | null = null;
    let resolveFinished!: () => void;
    let rejectFinished!: (reason?: unknown) => void;
    const finished = new Promise<void>((resolve, reject) => {
      resolveFinished = resolve;
      rejectFinished = reject;
    });
    // Avoid unhandled rejection noise when an in-flight fold is retargeted/cancelled.
    finished.catch(() => {});

    const remove = () => { active.get(this)?.delete(animation); };
    const animation = {
      id: opts.id ?? "",
      effect: {
        getTiming: () => opts, getComputedTiming: () => ({}),
        setKeyframes: (next: Keyframe[]) => { recorded.find(entry => entry.animation === animation)!.frames = next; },
      },
      // The compositor starts it `starts` ms after it was asked for, unless it is told when it started.
      get startTime() { return told ?? (now() < startAt ? null : startAt); },
      set startTime(time) { told = time; },
      // The page reads a move at its last frame (`lag` ms ago), while the compositor goes on drawing.
      get currentTime() { return moved ?? Math.max(0, now() - lag - startAt); },
      set currentTime(time) { moved = time; },
      get playState() { return state; },
      finished,
      cancel() {
        if (state !== "running") return;
        state = "idle";
        remove();
        rejectFinished(new DOMException("aborted", "AbortError"));
      },
    } as unknown as Animation;

    let set = active.get(this);
    if (!set) { set = new Set(); active.set(this, set); }
    set.add(animation);

    const finish = () => {
      if (state !== "running") return;
      state = "finished";
      remove();
      resolveFinished();
    };

    recorded.push({
      target: this,
      frames: Array.isArray(frames) ? frames : [],
      options: opts,
      animation,
      finish,
    });
    return animation;
  };

  Element.prototype.getAnimations = function (this: Element, opts?: GetAnimationsOptions) {
    const out: Animation[] = [];
    for (const [el, set] of active) {
      if (el === this || (opts?.subtree && this.contains(el))) out.push(...set);
    }
    return out;
  };

  return { recorded, active };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
  Element.prototype.getAnimations = () => [];
});

/** Extracts the vertical travel distance and direction (`toY - fromY`) from a transform-animated disclosure clip. */
function verticalSpan(entry: RecordedAnimation): { startY: number; endY: number; distance: number } {
  const parseY = (frame: Keyframe | undefined) => {
    const value = String(frame?.transform ?? "");
    const match = /translate3d\(\s*[^,]+,\s*([-\d.]+)px/.exec(value) ?? /translateY\(\s*([-\d.]+)px/.exec(value);
    return match ? Number(match[1]) : Number.NaN;
  };
  const startY = parseY(entry.frames[0]);
  const endY = parseY(entry.frames.at(-1));
  return { startY, endY, distance: Math.abs(endY - startY) };
}

/** Draws what a press or a new height put on the page, and the frame after it, where a move under way turns or goes on. */
const drawFrame = () => { flushFrame(); flushFrame(); };

/** How far through its move a recorded move has carried it at `now`, by its own easing (one speed when not a curve). */
function carried(entry: RecordedAnimation, now: number): number {
  const x = Math.min(1, now / Number(entry.options.duration));
  const points = /linear\(([^)]+)\)/.exec(String(entry.options.easing))?.[1]!.split(",").map(Number);
  if (points) {
    const at = x * (points.length - 1), n = Math.min(points.length - 2, Math.floor(at));
    return points[n]! + (points[n + 1]! - points[n]!) * (at - n);
  }
  const curve = /cubic-bezier\(([^)]+)\)/.exec(String(entry.options.easing))?.[1]!.split(",").map(Number);
  if (!curve) return x;
  const [x1, y1, x2, y2] = curve as [number, number, number, number];
  const along = (a: number, b: number, t: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
  let low = 0, high = 1;
  for (let step = 0; step < 40; step++) { const t = (low + high) / 2; if (along(x1, x2, t) < x) low = t; else high = t; }
  return along(y1, y2, (low + high) / 2);
}

// Rows drawn only once in sight, or words measured for their cut, make the body taller after the press: the move goes
// on to that height from where it is drawn, instead of stopping short of it and jumping there once it ends. Drawn a while
// after it was asked for, the move is taken from when it started: taken from the press, the rows below leapt ahead.
test("unfolding, a disclosure goes on to its body's height as that height changes on the way", () => {
  let now = 0, height = 100;
  const { recorded } = installWaapiHarness(() => now, { starts: 80 });
  let resized = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { resized = tell; } observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    // The page's own reading: the clip at the move's first frame, its foot lower by what the body grew.
    if (this.hasAttribute("data-disclosure-clip")) return { top: 0, bottom: height - 100, height: height - 100 } as DOMRect;
    const h = this.style.height ? Number.parseFloat(this.style.height) || 0 : height;
    return { top: 0, bottom: h, height: h } as DOMRect;
  });
  const shown = (open: boolean) => <DisclosureBody open={open}><p>rows</p></DisclosureBody>;
  const view = render(shown(false));
  view.rerender(shown(true));
  const body = view.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  const clipMoves = () => recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip"));
  expect(clipMoves()).toHaveLength(1);
  expect(verticalSpan(clipMoves()[0]!)).toEqual({ startY: -100, endY: 0, distance: 100 });

  // The body grows by 160 before the move is on the screen: it is sent on once that has started.
  now = 60;
  height = 260;
  expect(body.getBoundingClientRect().height).toBe(100);
  act(() => { resized(); drawFrame(); });
  expect(clipMoves()).toHaveLength(1);
  now = 80 + Number(clipMoves()[0]!.options.duration) * 0.4;
  const drawn = 100 * carried(clipMoves()[0]!, now - 80);
  act(() => flushFrame());
  expect(body.getBoundingClientRect().height).toBe(260);
  expect(clipMoves()).toHaveLength(2);
  const { startY, endY } = verticalSpan(clipMoves()[1]!);
  expect(startY).toBeCloseTo(drawn - 260);
  expect(endY).toBe(0);
  // The last move is drawn on until this one is, some frames later: whenever that is, this one stands where that one does.
  expect(clipMoves()[1]!.animation.startTime).toBe(now);
  for (const late of [16, 40, 72]) {
    expect(startY + (endY - startY) * carried(clipMoves()[1]!, late)).toBeCloseTo(100 * carried(clipMoves()[0]!, now - 80 + late) - 260, 0);
  }
});

// Pressed again on the way, the compositor carries the last move on until the turned one is drawn: a turned one that
// starts back at once shows up behind it, and the row below jumps.
test("turned back on the way, a disclosure goes on as it went until the turned move is drawn", () => {
  let now = 0;
  const { recorded } = installWaapiHarness(() => now);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => 600);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 300, this.style.height ? Number.parseFloat(this.style.height) : 600);
  });
  const shown = (open: boolean) => <DisclosureBody open={open}><p>rows</p></DisclosureBody>;
  const view = render(shown(false));
  view.rerender(shown(true));
  now = 60;
  view.rerender(shown(false));
  act(drawFrame);
  const [opening, closing] = recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip"));
  const { startY, endY } = verticalSpan(closing!);
  const laidOut = -endY;
  for (const late of [0, 40, 80]) {
    expect(laidOut + startY + (endY - startY) * carried(closing!, late)).toBeCloseTo(600 * carried(opening!, now + late), 0);
  }
  expect(endY).toBeLessThan(startY);
});

// On a slow phone a move takes longer to show than the least time a turned one goes on along it: turned any sooner, it
// would be part of the way back by the time it showed, and the row would jump.
test("a move turned back goes on along the last one for as long as that one took to show", () => {
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const move = () => ({ playState: "running", startTime: null }) as unknown as Animation;
  const leadOver = (last: Animation) => {
    let given = 0;
    afterDrawn(lead => { given = lead; }, [last]);
    drawFrame();
    return given;
  };
  const quick = move(), slow = move(), turned = move();
  askedFor([quick, slow], now);
  quick.startTime = 1040;
  slow.startTime = 1300;
  expect(leadOver(quick)).toBe(100);
  expect(leadOver(slow)).toBe(300);
  takeOver([turned], now, 300);
  expect(leadOver(turned)).toBe(300);
});

// Unfolding, rows giving way to shorter ones (laid out once in sight): the move goes on from where it was drawn rather
// than pulling its edge, and the rows after it, back up the screen. The page, busy, last read the move a frame ago.
test.each([500, 50])("a disclosure shrinking to %ipx during opening continues from the moving edge", next => {
  let now = 0, height = 700;
  const { recorded } = installWaapiHarness(() => now, { lag: 17 });
  let resized = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { resized = tell; } observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    // As laid out: the clip, as tall as the body, ends that much higher once the body shrinks.
    if (this.hasAttribute("data-disclosure-clip")) return { top: 0, bottom: 100, height: 100 } as DOMRect;
    const h = this.style.height ? Number.parseFloat(this.style.height) || 0 : height;
    return { top: 0, bottom: h, height: h } as DOMRect;
  });
  const shown = (open: boolean) => <DisclosureBody open={open}><p>rows</p></DisclosureBody>;
  const view = render(shown(false));
  view.rerender(shown(true));
  const clipMoves = () => recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip"));

  // The new bottom can be ahead of the moving edge or behind it.
  now = Number(clipMoves()[0]!.options.duration) * 0.1;
  const drawn = 700 * carried(clipMoves()[0]!, now);
  height = next;
  act(() => { resized(); drawFrame(); });
  expect(clipMoves()).toHaveLength(2);
  const move = clipMoves()[1]!;
  const { startY, endY } = verticalSpan(move);
  const laidOut = view.container.querySelector("[data-disclosure-body]")!.getBoundingClientRect().height;
  expect(laidOut + startY + (endY - startY) * carried(move, 0)).toBeCloseTo(drawn, 0);
  expect(laidOut + endY).toBeCloseTo(next);
});

// Open, what it holds gives way to less (a placeholder to a short read): the box, still taller than its body, goes on
// down to the body's height rather than being held at the height it is drawn at, with a band of nothing under it.
test("a disclosure moving down to a shorter body is not held at the height it is drawn at", async () => {
  const { recorded } = installWaapiHarness();
  const told: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { told.push(tell); } observe() {} unobserve() {} disconnect() {} });
  let drawn = 383;
  let height = 383;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 300, this.classList.contains("flow-root") ? height : drawn);
  });
  const view = render(<DisclosureBody open swap="wait"><p>placeholder</p></DisclosureBody>);
  act(() => { for (const tell of told) tell(); });
  height = 237;
  view.rerender(<DisclosureBody open swap="read"><p>a short read</p></DisclosureBody>);
  const clipMoves = recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip"));
  expect(clipMoves).toHaveLength(1);
  const span = verticalSpan(clipMoves[0]!);
  expect(span.startY).toBe(0);
  expect(span.endY).toBe(-146);
  drawn = 237;
  await act(async () => { clipMoves[0]!.finish(); await Promise.resolve(); });
  expect(view.container.querySelector<HTMLElement>("[data-disclosure-body]")!.style.height).toBe("");
});

// A margin at the foot of what it holds (a read's box) is inside the box it stands in: the move goes to all of it, so
// the row does not grow by that margin once the move ends.
test("a disclosure unfolds to the height of what it holds, margins included", () => {
  const { recorded } = installWaapiHarness();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => 50);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("flow-root") ? 58 : 0; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 300, this.classList.contains("flow-root") ? 58.375 : 0);
  });
  const shown = (open: boolean) => <DisclosureBody open={open} className="overflow-clip"><p className="mb-2">words</p></DisclosureBody>;
  const view = render(shown(false));
  view.rerender(shown(true));
  const clipMove = recorded.find(entry => entry.target.hasAttribute("data-disclosure-clip"))!;
  expect(verticalSpan(clipMove)).toEqual({ startY: -58.375, endY: 0, distance: 58.375 });
});

test("disclosures finishing together restore the scrollport after both heights commit", async () => {
  const { recorded } = installWaapiHarness();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 300, this.classList.contains("flow-root") ? 58.375 : 0);
  });
  const shown = (open: boolean) => <section>
    <DisclosureBody open={open}><p>First</p></DisclosureBody>
    <DisclosureBody open={open}><p>Second</p></DisclosureBody>
  </section>;
  const view = render(shown(false));
  const scope = view.container.querySelector("section")!;
  const bodies = [...scope.querySelectorAll<HTMLElement>("[data-disclosure-body]")];
  const onHeightCommit = vi.fn(() => bodies.map(body => body.style.height));
  const unregister = registerFoldAnchor(scope, {
    pinnedRow: () => null, keepRow: () => {}, onHeightCommit, foldsWhereSeen: false,
  });
  view.rerender(shown(true));
  onHeightCommit.mockClear();

  const clips = recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip"));
  expect(clips).toHaveLength(2);
  await act(async () => { for (const clip of clips) clip.finish(); });

  expect(onHeightCommit.mock.results.map(result => result.value)).toEqual([["", ""]]);
  unregister();
});

// Its body growing just after the press (rows laid out once in sight), the move goes on from where it was drawn, at the
// speed it had: the clip is as tall as the body, so the rows that came would show at once ahead of the move, and
// starting again from rest stalled it for a frame between two faster ones.
test("a disclosure sent on to a taller body goes on from where it was drawn, at the speed it had", () => {
  let now = 0, height = 600;
  const { recorded } = installWaapiHarness(() => now);
  let resized = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { resized = tell; } observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const h = this.style.height ? Number.parseFloat(this.style.height) || 0 : height;
    return { top: 0, bottom: h, height: h } as DOMRect;
  });
  const shown = (open: boolean) => <DisclosureBody open={open}><p>rows</p></DisclosureBody>;
  const view = render(shown(false));
  view.rerender(shown(true));
  const clipMoves = () => recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip"));
  const initial = clipMoves()[0]!;

  now = 33; height = 700;
  act(() => { resized(); drawFrame(); });
  expect(clipMoves()).toHaveLength(2);
  // On from where it had got: not from its first frame, and not past the height it was going to.
  const retargeted = clipMoves()[1]!;
  const { distance } = verticalSpan(retargeted);
  expect(distance).toBeGreaterThan(100);
  expect(distance).toBeLessThan(700);
  const speedBefore = 600 * (carried(initial, now + 0.1) - carried(initial, now - 0.1)) / 0.2;
  expect(distance * carried(retargeted, 1)).toBeCloseTo(speedBefore, 1);
});

// Its body shrinking, on the way, to the height it is drawn at: it stops there, open, rather than going on to the old one.
test("a disclosure whose body shrinks to where its move has got stops there", () => {
  let now = 0, height = 700;
  const { recorded } = installWaapiHarness(() => now);
  let resized = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { resized = tell; } observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const h = this.style.height ? Number.parseFloat(this.style.height) || 0 : height;
    return { top: 0, bottom: h, height: h } as DOMRect;
  });
  const shown = (open: boolean) => <DisclosureBody open={open}><p>rows</p></DisclosureBody>;
  const view = render(shown(false));
  view.rerender(shown(true));
  const body = view.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  const clipMoves = recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip"));
  expect(clipMoves).toHaveLength(1);

  // Shrinks to where the move has got.
  now = Number(clipMoves[0]!.options.duration) * 0.2;
  height = Math.floor(700 * carried(clipMoves[0]!, now));
  act(() => { resized(); drawFrame(); });
  expect(body.style.height).toBe("");
  expect(body.getAnimations({ subtree: true })).toHaveLength(0);
});

// One standing open and still, a disclosure inside it unfolding on its own: only the inner one moves. The outer one
// grows as laid out, and does not move its own clip again from the height it last went to.
test("a disclosure standing open does not move when one it holds unfolds", async () => {
  const { recorded } = installWaapiHarness();
  const told: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { told.push(tell); } observe() {} unobserve() {} disconnect() {} });
  let height = 100;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const h = this.style.height ? Number.parseFloat(this.style.height) || 0 : height;
    return { top: 0, bottom: h, height: h } as DOMRect;
  });
  const shown = (outer: boolean, inner: boolean) => <DisclosureBody open={outer}><p>rows</p><DisclosureBody open={inner}><p>more rows</p></DisclosureBody></DisclosureBody>;
  const view = render(shown(false, false));
  view.rerender(shown(true, false));
  const [outerClip, innerClip] = view.container.querySelectorAll<HTMLElement>("[data-disclosure-clip]");
  const moves = (clip: HTMLElement | undefined) => recorded.filter(entry => entry.target === clip);
  expect(moves(outerClip)).toHaveLength(1);
  await act(async () => { moves(outerClip)[0]!.finish(); await Promise.resolve(); });

  height = 260;
  view.rerender(shown(true, true));
  act(() => { for (const tell of told) tell(); });
  expect(moves(innerClip)).toHaveLength(1);
  expect(moves(outerClip)).toHaveLength(1);
});

// A tall list folded from its foot ran most of its move out of sight: the screen emptied as what followed it went up
// and away, then jumped once it ended. Folded from its head, nothing came up under it until the end. Where the scroller's
// owner does not ask for that (History, a computer's side column), a fold still moves its whole height.
test("a tall disclosure closes only where it is seen where its scroller's owner asks, and otherwise moves its whole height with what follows it", () => {
  const { recorded } = installWaapiHarness();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  let top = 100;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => 1500);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const body = this.closest("section")!.querySelector<HTMLElement>("[data-disclosure-body]")!;
    const h = body.style.height ? Number.parseFloat(body.style.height) || 0 : 1500;
    const at = this.matches("button") ? top + h : top;
    const height = this.matches("button") ? 40 : this.matches("section") ? h + 40 : h;
    return { top: at, bottom: at + height, height } as DOMRect;
  });
  const shown = (open: boolean) => <section><DisclosureBody open={open}><p>rows</p></DisclosureBody><button type="button">close</button></section>;
  const clipMoves = () => recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip"));
  const kept: HTMLElement[] = [];
  const owned = (open: boolean) => {
    const view = render(shown(open));
    registerFoldAnchor(view.container.querySelector("section")!, {
      pinnedRow: () => null, keepRow: row => kept.push(row), onHeightCommit: () => {}, foldsWhereSeen: true,
    });
    return view;
  };

  // Head in sight, foot 832px under the screen (768 high): the edge starts at the screen's foot.
  const view = owned(true);
  view.rerender(shown(false));
  expect(clipMoves()).toHaveLength(1);
  expect(verticalSpan(clipMoves()[0]!)).toMatchObject({ startY: -832, endY: -1500 });
  view.unmount();

  // Scrolled down to its foot, its head 1200px above the screen: it folds at once, the row under it given to the owner.
  top = -1200;
  const deep = owned(true);
  deep.rerender(shown(false));
  expect(clipMoves()).toHaveLength(1);
  expect(kept).toEqual([deep.container.querySelector("button")]);
  deep.unmount();

  // No owner asking: the whole height moves, and the row laid out under the screen comes up with it rather than
  // showing only once the move ends.
  top = 100;
  const plain = render(shown(true));
  plain.rerender(shown(false));
  expect(clipMoves()).toHaveLength(2);
  expect(verticalSpan(clipMoves()[1]!)).toMatchObject({ startY: 0, endY: -1500 });
  const button = plain.container.querySelector("button")!;
  expect(recorded.filter(entry => entry.target === button).map(verticalSpan)).toEqual([{ startY: 0, endY: -1500, distance: 1500 }]);
});

// The height goes only once the move ends, or at once where the body is laid out shorter: without this the page
// stays where it was and then drops by what its scroller can no longer hold.
test("a close near the foot of its scroller scrolls back along the move rather than dropping at its end", () => {
  let now = 0;
  const frames: FrameRequestCallback[] = [];
  installWaapiHarness(() => now);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => 300);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 300, 300));
  let tall = 1000;
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => tall);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => 500);
  const shown = (open: boolean) => <section style={{ overflowY: "auto" }}><DisclosureBody open={open}><p>rows</p></DisclosureBody></section>;
  const view = render(shown(true));
  const scroller = view.container.querySelector("section")!;
  scroller.scrollTop = 500;
  view.rerender(shown(false));

  const at = (time: number) => { now = time; act(() => { for (const frame of frames.splice(0)) frame(time); }); return scroller.scrollTop; };
  // On its first frame the scroll is no further on than the move: written ahead of it, the pressed row would be drawn
  // going the wrong way.
  expect(at(1)).toBeGreaterThan(495);
  const midway = at(60);
  expect(midway).toBeLessThan(500);
  expect(midway).toBeGreaterThan(200);
  // What stands under it is laid out shorter on the way (a placeholder giving way to what it holds): 900 high less the
  // 300 that go, in 500, it can scroll 100.
  tall = 900;
  expect(at(1000)).toBe(100);
});

// A fold moves what follows it by a transform, which a column's keeper does not read: it put the rows back once the
// height went, all at once.
test("a disclosure turned or changed above what a kept column is read from does not jump as it ends", async () => {
  let scrollTop = 390;
  const { recorded } = installWaapiHarness();
  vi.stubGlobal("ResizeObserver", class {
    constructor(private tell: () => void) {}
    observe(element: Element) { if (element.hasAttribute("data-disclosure-body")) this.tell(); }
    unobserve() {}
    disconnect() {}
  });
  // 200px, then a body of 40px rows, then more rows, in a column 100px tall read below the body.
  let body: HTMLElement | null = null;
  const natural = () => 40 * (body?.querySelectorAll("p").length ?? 5);
  const tall = () => body?.style.height ? Number.parseFloat(body.style.height) || 0 : natural();
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => scrollTop);
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation((value: number) => { scrollTop = value; });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => tall() + 800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => 100);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => 200);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.tagName === "SECTION") return new DOMRect(0, 0, 300, 100);
    if (this.tagName === "HEADER") return new DOMRect(0, -scrollTop, 300, 200);
    if (this.tagName === "P") {
      const at = [...this.parentElement!.children].indexOf(this);
      const top = this.parentElement!.tagName === "SECTION" ? 200 + tall() + 40 * (at - 2) : 200 + 40 * at;
      return new DOMRect(0, top - scrollTop, 300, 40);
    }
    return new DOMRect(0, 200 - scrollTop, 300, this.hasAttribute("data-disclosure-body") ? tall() : natural());
  });
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => [{}] as unknown as DOMRectList);
  const page = (open: boolean, rows: number) => <section style={{ overflowY: "auto" }}><header />
    <DisclosureBody open={open} swap={`${rows}`}>{Array.from({ length: rows }, (_, at) => <p key={at}>row</p>)}</DisclosureBody>
    {Array.from({ length: 10 }, (_, at) => <p key={at}>after</p>)}</section>;
  const view = render(page(true, 5));
  body = view.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  const keeper = keepReading(view.container.querySelector("section")!);
  // A frame asked for here is run even when this fails, or the next test's would never come.
  onTestFinished(() => { act(() => { flushFrame(); }); keeper.release(); view.unmount(); });
  // What it holds changes by itself: it lands at once, and what is read is held as it is painted.
  view.rerender(page(true, 2));
  expect(recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip"))).toEqual([]);
  keeper.keep();
  expect(scrollTop).toBe(270);
  // A person closes it: what follows goes where the fold takes it, and nothing puts it back as the fold ends.
  view.rerender(page(false, 2));
  await act(async () => { for (const entry of recorded) entry.finish(); });
  expect(body.style.height).toBe("0px");
  keeper.keep();
  expect(scrollTop).toBe(270);
});

function Rows({ name, rows }: { name: string; rows: number }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [rows]);
  return <div ref={box} data-list={name}>{Array.from({ length: rows }, (_, at) => <div key={at} data-motion-key={`${name}/${at}`} />)}</div>;
}

// Each list keeping its own height, the one inside the disclosure hid its shrink from it, which then closed up after the
// rows had moved; and two moves each taking back the scroll as if alone left part of it to drop at the end.
test("lists shrinking at the foot of a scroller, one in a following disclosure, neither jump as they start nor drop at the end", async () => {
  let now = 0;
  const frames: FrameRequestCallback[] = [];
  const { recorded } = installWaapiHarness(() => now);
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("ResizeObserver", class {
    constructor(private tell: () => void) {}
    observe(element: Element) { if (element.hasAttribute("data-disclosure-body")) this.tell(); }
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  // 30px a row; a list is as tall as its rows or as it is kept, and a disclosure as its list unless told a height.
  // Layout clamps the scroller, 60px tall.
  const tall = (box: HTMLElement): number => Number.parseFloat(box.style.height)
    || (box.dataset.list ? Math.max(box.querySelectorAll(":scope > [data-motion-key]").length * 30, Number.parseFloat(box.style.minHeight) || 0)
      : tall(box.querySelector<HTMLElement>("[data-list]")!));
  const whole = (scroller: Element) => [...scroller.children].reduce((sum, child) => sum + tall(child as HTMLElement), 0);
  let scrollTop = 0, scroller: Element | undefined;
  const clamp = () => { if (scroller) scrollTop = Math.max(0, Math.min(scrollTop, whole(scroller) - 60)); };
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return this.tagName === "SECTION" ? scrollTop : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) {
    if (this.tagName === "SECTION") { scrollTop = value; clamp() }
  });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return this.tagName === "SECTION" ? whole(this) : 0; });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) { return this.tagName === "SECTION" ? 60 : 0; });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return tall(this); });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    clamp();
    return new DOMRect(0, 0, 300, this.hasAttribute("data-motion-key") ? 30 : tall(this as HTMLElement));
  });
  const page = (rows: number) => <section style={{ overflowY: "auto" }}>
    <DisclosureBody open swap={`${rows}`}><Rows name="in" rows={rows} /></DisclosureBody>
    <Rows name="under" rows={rows} />
  </section>;
  now = 2000;
  const view = render(page(3));
  scroller = view.container.querySelector("section")!;
  const kept = () => [...view.container.querySelectorAll<HTMLElement>("[data-list], [data-disclosure-body]")]
    .map(box => box.style.minHeight || box.style.height).filter(Boolean);
  scroller.scrollTop = 120;
  now = 3000;
  view.rerender(page(2));
  // Nothing has moved yet, and the disclosure closes up in step with its rows rather than after them.
  expect(scroller.scrollTop).toBe(120);
  expect(recorded.some(entry => entry.target.hasAttribute("data-disclosure-clip"))).toBe(true);
  now = 10000;
  act(() => { for (const frame of frames.splice(0)) frame(now); });
  for (const entry of recorded) entry.finish();
  act(() => { for (const frame of frames.splice(0)) frame(now); });
  expect(scroller.scrollTop).toBe(60);
  await act(async () => { await Promise.resolve(); });
  expect([scroller.scrollTop, kept()]).toEqual([60, []]);
});

test("a releasing disclosure awaits a started fold animation and releases on idle, or releases immediately when no animation starts", async () => {
  vi.useFakeTimers();
  try {
    const { recorded } = installWaapiHarness();
    let height = 240;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ top: 0, bottom: height, height } as DOMRect));
    const idleQueue: (() => void)[] = [];
    vi.stubGlobal("requestIdleCallback", (cb: () => void) => { idleQueue.push(cb); return idleQueue.length; });
    vi.stubGlobal("cancelIdleCallback", (id: number) => { idleQueue[id - 1] = () => {}; });

    const shown = (open: boolean) => <DisclosureBody open={open} release><p data-content>rows</p></DisclosureBody>;
    const view = render(shown(true));
    expect(view.container.querySelector("[data-content]")).not.toBeNull();

    // Case 1: fold animation starts -> kept until animation finishes AND idle fires.
    view.rerender(shown(false));
    act(() => { vi.advanceTimersToNextFrame(); });
    expect(view.container.querySelector("[data-content]")).not.toBeNull();

    const firstClip = recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip")).at(-1)!;
    await act(async () => { firstClip.finish(); await Promise.resolve(); });
    // Still mounted until idle runs so teardown stays off the animation's last frame.
    expect(view.container.querySelector("[data-content]")).not.toBeNull();
    expect(idleQueue).toHaveLength(1);
    act(() => { idleQueue.shift()?.(); });
    expect(view.container.querySelector("[data-content]")).toBeNull();

    // Case 2: reopening before idle cancels the scheduled release.
    view.rerender(shown(true));
    expect(view.container.querySelector("[data-content]")).not.toBeNull();
    view.rerender(shown(false));
    act(() => { vi.advanceTimersToNextFrame(); });
    const secondClip = recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip")).at(-1)!;
    await act(async () => { secondClip.finish(); await Promise.resolve(); });
    expect(idleQueue).toHaveLength(1);
    view.rerender(shown(true));
    act(() => { idleQueue.shift()?.(); });
    expect(view.container.querySelector("[data-content]")).not.toBeNull();

    // Case 3: fold again without any animation starting (zero height) -> releases immediately without transitionend.
    height = 0;
    view.rerender(shown(false));
    expect(view.container.querySelector("[data-content]")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("a handed line dissolves into the body that unfolds from its room, by compositor properties alone, and at once under reduced motion", async () => {
  const { recorded } = installWaapiHarness();
  let openHeight = 160;
  let previewHeight = 24;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-row-said-lines")) return previewHeight;
    if (this.classList.contains("flow-root")) return openHeight;
    return 0;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const h = this.style.height ? Number.parseFloat(this.style.height) || 0 : openHeight;
    return { top: 0, bottom: h, height: h } as DOMRect;
  });

  function HandedRow({ open }: { open: boolean }) {
    const hand = useHandOver(open);
    return <div>
      <HandedLine hand={hand}><span ref={hand.line} data-row-said-lines>First line preview</span></HandedLine>
      <DisclosureBody open={open} takes={hand}><p>Full instruction body</p></DisclosureBody>
    </div>;
  }

  const view = render(<HandedRow open={false} />);
  const body = view.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  expect(body.className).not.toContain("transition-[height]");

  // The line stays drawn while it fades, out of the flow, and the body unfolds once, from the line's height.
  const folds = () => recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip"));
  const line = () => view.container.querySelector("[data-row-said-lines]");
  view.rerender(<HandedRow open={true} />);
  expect(line()!.closest("[data-leaving]")).not.toBeNull();
  expect(folds()).toHaveLength(1);
  expect(verticalSpan(folds()[0]!)).toEqual({ startY: previewHeight - openHeight, endY: 0, distance: openHeight - previewHeight });
  // Their words differ, so they take turns: at half way neither is drawn.
  for (const part of [line(), body]) {
    const fade = recorded.find(entry => entry.target === part && "opacity" in entry.frames[0]!)!;
    expect(fade.frames.find(frame => frame.offset === 0.5)?.opacity).toBe("0");
  }

  const allowed = new Set(["transform", "clipPath", "opacity", "offset", "easing", "composite"]);
  for (const entry of recorded) {
    for (const frame of entry.frames) {
      for (const prop of Object.keys(frame)) {
        expect(allowed.has(prop), `unexpected non-composited animated property: ${prop}`).toBe(true);
      }
    }
  }

  // Let go before it is taken away, the faded line would be drawn once more over the open body.
  const leaving = recorded.find(entry => entry.target === line() && "opacity" in entry.frames[0]!)!;
  let drawnAgain = false;
  void leaving.animation.finished.catch(() => { drawnAgain = !!line(); });
  await act(async () => { folds()[0]!.finish(); await Promise.resolve(); });
  expect(line()).toBeNull();
  expect(drawnAgain).toBe(false);

  // Turned back open on the way closed, the fold and the line's fade go on from what is on screen once the press is
  // drawn: both go on while the page is busy drawing, and what was read at the press would be a jump by then.
  view.rerender(<HandedRow open={false} />);
  const closing = recorded.filter(entry => entry.target === line() && "opacity" in entry.frames[0]!).at(-1)!;
  recorded.length = 0;
  view.rerender(<HandedRow open={true} />);
  expect(line()!.closest("[data-leaving]")).not.toBeNull();
  expect(folds()).toHaveLength(0);
  (line() as HTMLElement).style.opacity = "0.4";
  const turned = await vi.waitFor(() => recorded.find(entry => entry.target === line() && "opacity" in entry.frames[0]!)
    ?? expect.fail("the fade has not turned"));
  // It draws the last fade on first, as the compositor does until this one shows: started back at once, it would jump.
  expect(Number(closing.animation.currentTime)).toBeGreaterThan(Number(turned.animation.startTime) + 60);
  expect(turned.frames[0]!.opacity).toBe("0.4");
  expect(folds()).toHaveLength(1);
  await act(async () => { folds()[0]!.finish(); await Promise.resolve(); });
  expect(line()).toBeNull();

  // Closing, the line stands in its room at once and the body folds back into it, drawn over it until it has.
  recorded.length = 0;
  view.rerender(<HandedRow open={false} />);
  expect(line()!.closest("[data-leaving]")).toBeNull();
  expect(folds()).toHaveLength(1);
  expect(body.style.marginTop).toBe(`${-previewHeight}px`);
  for (const entry of recorded) {
    for (const frame of entry.frames) {
      for (const prop of Object.keys(frame)) {
        expect(allowed.has(prop), `unexpected non-composited animated property on close: ${prop}`).toBe(true);
      }
    }
  }

  // Under prefers-reduced-motion, toggling runs zero animations and lands immediately.
  recorded.length = 0;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    onchange: null,
    dispatchEvent: () => false,
  }));
  view.rerender(<HandedRow open={true} />);
  expect(recorded).toHaveLength(0);
  expect(body.style.height).toBe("");
  expect(view.container.querySelector("[data-row-said-lines]")).toBeNull();
});

// Pressed as its fold ends, a row is drawn before the fold turns: the fold stands at its end until then, so nothing moves
// for the frames between, and a press that takes the turn back settles it as if neither press had come.
test("a fold that ends while it waits to turn stands at its end, and settles when the turn is taken back", async () => {
  const { recorded } = installWaapiHarness();
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-row-said-lines") ? 24 : 160;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const h = this.style.height ? Number.parseFloat(this.style.height) || 0 : 160;
    return { top: 0, bottom: h, height: h } as DOMRect;
  });
  vi.stubGlobal("requestIdleCallback", (run: () => void) => { run(); return 1; });
  function Row({ open }: { open: boolean }) {
    const hand = useHandOver(open);
    return <div>
      <HandedLine hand={hand}><span ref={hand.line} data-row-said-lines>First line preview</span></HandedLine>
      <DisclosureBody open={open} takes={hand} release><p>Full instruction body</p></DisclosureBody>
    </div>;
  }
  const view = render(<Row open />);
  const body = view.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  const folds = () => recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip"));

  view.rerender(<Row open={false} />);
  const closing = folds()[0]!;
  view.rerender(<Row open />);
  await act(async () => { closing.finish(); await Promise.resolve(); });
  expect(body.style.height).toBe("160px");

  view.rerender(<Row open={false} />);
  expect(body.style.height).toBe("0px");
  expect(body.style.marginTop).toBe("");
  expect(folds()).toHaveLength(1);
  await vi.waitFor(() => expect(body.textContent).toBe(""));
});

test("an open disclosure follows swaps through the end of a fold, even before a resize notification", async () => {
  let now = 0;
  const { recorded } = installWaapiHarness(() => now);
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const style = document.documentElement.style;
  for (const [step, ms] of [["base", 200], ["unfold", 240], ["slow", 320]]) style.setProperty(`--motion-${step}`, `${ms}ms`);
  onTestFinished(() => { for (const step of ["base", "unfold", "slow"]) style.removeProperty(`--motion-${step}`); });
  let height = 40;
  let observed: (() => void) | null = null;
  vi.stubGlobal("ResizeObserver", class {
    constructor(tell: () => void) { observed = tell; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const h = this.style.height ? Number.parseFloat(this.style.height) || 0 : height;
    return { top: 0, bottom: h, height: h } as DOMRect;
  });

  const view = render(<DisclosureBody open={false} swap="preview"><p>preview</p></DisclosureBody>);
  view.rerender(<DisclosureBody open={true} swap="preview"><p>preview</p></DisclosureBody>);
  // ResizeObserver fires during the opening fold (box already laid out at 40px) and is skipped while moving.
  act(() => { observed?.(); });
  const openClip = recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip")).at(-1)!;
  expect(verticalSpan(openClip).distance).toBe(40);
  // Opened by a press, it unfolds; grown with no press, it keeps step with the list's items (below).
  expect(openClip.options.duration).toBe(240);

  // Opening finishes without changing box layout height again; onFoldSettled records 40px as the settled height.
  await act(async () => { openClip.finish(); await Promise.resolve(); });

  // Full report arrives (swap changes and height grows 40 -> 140): animates the 100px delta instead of jumping.
  recorded.length = 0;
  height = 140;
  view.rerender(<DisclosureBody open={true} swap="full"><p>full report</p></DisclosureBody>);
  const swapClip = recorded.find(entry => entry.target.hasAttribute("data-disclosure-clip"));
  expect(swapClip).toBeDefined();
  expect(verticalSpan(swapClip!)).toEqual({ startY: -100, endY: 0, distance: 100 });
  expect(swapClip!.options.duration).toBe(200);

  // The preview returns one frame before the swap settles, before a resize can be observed.
  now = 190;
  height = 40;
  view.rerender(<DisclosureBody open swap="preview"><p>preview</p></DisclosureBody>);
  const reversed = recorded.filter(entry => entry.target.hasAttribute("data-disclosure-clip")).at(-1)!;
  const { startY, endY } = verticalSpan(reversed);
  expect(startY - endY).toBeCloseTo(100 * carried(swapClip!, now), 0);
});

test("a data-fold-surface's ground follows the fold's edge by transform alone, opening and closing", async () => {
  const { recorded } = installWaapiHarness();
  let height = 80;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-fold-surface") ? this.getBoundingClientRect().height : height;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => 300);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-fold-surface")) {
      const h = 40 + (this.querySelector<HTMLElement>("[data-disclosure-body]")?.style.height === "0px" ? 0 : height);
      return { left: 0, top: 0, right: 300, bottom: h, width: 300, height: h } as DOMRect;
    }
    const h = this.style.height ? Number.parseFloat(this.style.height) || 0 : height;
    return { left: 0, top: 0, right: 300, bottom: h, width: 300, height: h } as DOMRect;
  });
  const card = (open: boolean) => (
    <div data-fold-surface="" style={{ backgroundColor: "rgb(240, 240, 240)", borderRadius: "6px" }}>
      <p data-first-child="">header</p>
      <div>
        <DisclosureBody open={open}><p>details</p></DisclosureBody>
        <div data-surface-lining="" style={{ position: "absolute" }}><div /></div>
      </div>
    </div>
  );
  const view = render(card(false));
  const surface = view.container.querySelector<HTMLElement>("[data-fold-surface]")!;
  const lining = surface.querySelector<HTMLElement>("[data-surface-lining]")!;

  for (const open of [true, false]) {
    const from = recorded.length;
    view.rerender(card(open));
    const moves = recorded.slice(from);
    const frame = surface.querySelector<HTMLElement>("[data-surface-edge]");
    // A clip on the surface itself runs on the main thread and lags behind the rows gliding around it.
    expect(moves.some(entry => entry.target === surface)).toBe(false);
    expect(frame).not.toBeNull();
    expect(surface.firstElementChild?.hasAttribute("data-first-child")).toBe(true);
    const ground = moves.filter(entry => frame!.contains(entry.target));
    expect(ground.length).toBeGreaterThan(0);
    expect(ground.every(entry => entry.frames.every(keyframe => Object.keys(keyframe).every(key => ["transform", "offset", "easing", "composite"].includes(key))))).toBe(true);
    // The lining is cut by the same edge: its box moves as the frame's sliding clip does, and its drawing stays put.
    const framesOf = (target: Element) => moves.filter(entry => entry.target === target).map(entry => entry.frames);
    const reveal = frame!.firstElementChild!;
    expect(framesOf(lining)).toEqual(framesOf(reveal));
    expect(framesOf(lining.firstElementChild!)).toEqual(framesOf(reveal.firstElementChild!));

    const clip = moves.filter(entry => entry.target.hasAttribute("data-disclosure-clip")).at(-1)!;
    await act(async () => { clip.finish(); await Promise.resolve(); });
    expect(surface.querySelector("[data-surface-edge]")).toBeNull();
    expect(lining.getAnimations({ subtree: true })).toEqual([]);
    expect(surface.style.backgroundColor).toBe("rgb(240, 240, 240)");
  }
});

test("what a closing fold's edge pushes off is pushed less by as far as a hand scrolls, not by the scroll carried with it", () => {
  const { recorded } = installWaapiHarness();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const bottom = this.hasAttribute("data-fold-stuck") ? 60 : 100;
    return { left: 0, top: 0, right: 300, bottom, width: 300, height: bottom } as DOMRect;
  });
  const view = render(<div data-scroller="" style={{ overflowY: "auto" }}>
    <div data-fold-surface="" style={{ backgroundColor: "rgb(240, 240, 240)" }}><h2 data-fold-stuck="" /><div data-body /></div>
  </div>);
  const at = (name: string) => view.container.querySelector<HTMLElement>(`[${name}]`)!;
  const scroller = at("data-scroller");
  Object.defineProperty(scroller, "scrollTop", { value: 200, writable: true });
  const scrolled = () => { scroller.dispatchEvent(new Event("scroll")); flushFrame(); };
  glideFlowAround(at("data-body"), { from: 0, to: -60 }, { duration: 200, easing: "linear" });
  const pushedTo = () => recorded.find(entry => entry.target === at("data-fold-stuck"))!.frames.at(-1)!.translate;
  expect(pushedTo()).toBe("0px -20px");

  let gone = 0;
  carryScroll(scroller, scroller, { shrink: 6, progress: () => gone, left: () => 6, moveTo: top => { scroller.scrollTop = top; }, live: () => true });
  gone = 1;
  flushFrame();
  scrolled();
  expect([scroller.scrollTop, pushedTo()]).toEqual([194, "0px -20px"]);

  scroller.scrollTop -= 15;
  scrolled();
  expect(pushedTo()).toBe("0px -5px");
});

test.each(["short", "tall"])("a row that only the taller of two folds draws into sight moves with both, so it keeps its place under their surface (%s first)", first => {
  installWaapiHarness();
  const view = render(<div>
    <div data-fold-surface="" style={{ backgroundColor: "rgb(240, 240, 240)" }}><div data-short /><div data-tall /></div>
    <div data-next />
  </div>);
  const at = (name: string) => view.container.querySelector<HTMLElement>(`[${name}]`)!;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const [top, height] = this.hasAttribute("data-next") ? [3000, 40] : this.hasAttribute("data-tall") ? [40, 2960] : this.hasAttribute("data-short") ? [0, 40] : [0, 3000];
    return DOMRect.fromRect({ x: 0, y: top, width: 300, height });
  });
  const options = { duration: 240, easing: "linear", adds: true };
  const short = () => glideFlowAround(at("data-short"), { from: -22, to: 0 }, options);
  const tall = () => glideFlowAround(at("data-tall"), { from: 0, to: -2900 }, options);
  for (const flow of (first === "short" ? [short, tall] : [tall, short]).map(start => start())) expect(flow.siblingGlides.map(glide => glide.element)).toContain(at("data-next"));
});

test("DisclosureBody clips only vertically by default so horizontal rings stay intact, while callers can opt into overflow-clip", () => {
  const plain = render(<DisclosureBody open><p>choices</p></DisclosureBody>);
  const plainBody = plain.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  expect(plainBody.classList.contains("overflow-x-visible")).toBe(true);
  expect(plainBody.classList.contains("overflow-y-clip")).toBe(true);
  expect(plainBody.classList.contains("overflow-hidden")).toBe(false);
  expect(plainBody.classList.contains("-mr-3")).toBe(false);
  plain.unmount();

  const rounded = render(<DisclosureBody open className="overflow-clip rounded-b-[5px]"><p>tray</p></DisclosureBody>);
  const roundedBody = rounded.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  expect(roundedBody.classList.contains("overflow-clip")).toBe(true);
  expect(roundedBody.classList.contains("overflow-x-visible")).toBe(false);
});
