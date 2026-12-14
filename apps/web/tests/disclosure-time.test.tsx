import { act, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { DisclosureBody, unfoldTime } from "@/components/ui/disclosure";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); Element.prototype.getAnimations = () => []; });

test("a disclosure moves a few lines in the base step and a window's height in the slow one, in proportion between", () => {
  expect(unfoldTime(40, 200, 320)).toBe(200);
  expect(unfoldTime(400, 200, 320)).toBe(260);
  expect(unfoldTime(1900, 200, 320)).toBe(320);
});

// Rows drawn only once in sight, or words measured for their cut, make the body taller after the press: the move goes
// on to that height instead of stopping short of it and jumping there once it ends.
test("unfolding, a disclosure goes on to its body's height as that height changes on the way", () => {
  let resized = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { resized = tell; } observe() {} unobserve() {} disconnect() {} });
  let height = 100;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  // Its height moves from the press on (jsdom runs no transition).
  Element.prototype.getAnimations = function (this: Element) { return this.matches("[data-disclosure-body]") ? [{ playState: "running" } as Animation] : []; };
  const shown = (open: boolean) => <DisclosureBody open={open}><p>rows</p></DisclosureBody>;
  const view = render(shown(false));
  view.rerender(shown(true));
  const body = view.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  expect(body.style.height).toBe("100px");
  height = 260;
  act(() => resized());
  expect(body.style.height).toBe("260px");
});

// Open, what it holds gives way to less (a placeholder to a short read): the box, still taller than its body, goes on
// down to the body's height rather than being held at the height it is drawn at, with a band of nothing under it.
test("a disclosure moving down to a shorter body is not held at the height it is drawn at", () => {
  const told: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { told.push(tell); } observe() {} unobserve() {} disconnect() {} });
  const drawn = 383;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => 237);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ height: drawn } as DOMRect));
  Element.prototype.getAnimations = function (this: Element) { return this.matches("[data-disclosure-body]") ? [{ playState: "running" } as Animation] : []; };
  const view = render(<DisclosureBody open swap="read"><p>a short read</p></DisclosureBody>);
  const body = view.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  // On its way from the placeholder's 383px down to the read's 237px.
  body.style.height = "237px";
  act(() => { for (const tell of told) tell(); });
  expect(body.style.height).toBe("237px");
});

// A margin at the foot of what it holds (a read's box) is inside the box it stands in: the move goes to all of it, so
// the row does not grow by that margin once the move ends.
test("a disclosure unfolds to the height of what it holds, margins included", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => 50);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("flow-root") ? 58 : 0; });
  Element.prototype.getAnimations = function (this: Element) { return this.matches("[data-disclosure-body]") ? [{ playState: "running" } as Animation] : []; };
  const shown = (open: boolean) => <DisclosureBody open={open} className="overflow-clip"><p className="mb-2">words</p></DisclosureBody>;
  const view = render(shown(false));
  view.rerender(shown(true));
  expect(view.container.querySelector<HTMLElement>("[data-disclosure-body]")!.style.height).toBe("58px");
});

// Its body growing just after the press (rows laid out once in sight), the move goes on at the speed it had: starting
// again from rest stalled it for a frame between two faster ones.
test("a disclosure sent on to a taller body goes on at the speed it had", () => {
  let resized = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { resized = tell; } observe() {} unobserve() {} disconnect() {} });
  document.documentElement.style.setProperty("--ease-unfold", "cubic-bezier(0.2, 0, 0, 1)");
  let now = 0, height = 600;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ height: now ? 60 : 0 } as DOMRect));
  Element.prototype.getAnimations = function (this: Element) { return this.matches("[data-disclosure-body]") ? [{ playState: "running" } as Animation] : []; };
  const shown = (open: boolean) => <DisclosureBody open={open}><p>rows</p></DisclosureBody>;
  const view = render(shown(false));
  view.rerender(shown(true));
  const body = view.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  expect(body.style.transitionTimingFunction).toBe("cubic-bezier(0.2, 0, 0, 1)");
  now = 33; height = 700;
  act(() => resized());
  expect(body.style.height).toBe("700px");
  const [, speed] = /cubic-bezier\(([^)]+)\)/.exec(body.style.transitionTimingFunction)![1]!.split(",").map(Number);
  expect(speed).toBeGreaterThan(0);
  document.documentElement.style.removeProperty("--ease-unfold");
});

// Its body shrinking, on the way, to the height it is drawn at: it stops there, open, rather than going on to the old one.
test("a disclosure whose body shrinks to where its move has got stops there", () => {
  let resized = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { resized = tell; } observe() {} unobserve() {} disconnect() {} });
  let height = 700;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ height: 272 } as DOMRect));
  Element.prototype.getAnimations = function (this: Element) { return this.matches("[data-disclosure-body]") ? [{ playState: "running" } as Animation] : []; };
  const shown = (open: boolean) => <DisclosureBody open={open}><p>rows</p></DisclosureBody>;
  const view = render(shown(false));
  view.rerender(shown(true));
  const body = view.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  expect(body.style.height).toBe("700px");
  height = 272;
  act(() => resized());
  expect(body.style.height).toBe("");
});

test("a releasing disclosure awaits a started fold animation and releases on idle, or releases immediately when no animation starts", async () => {
  vi.useFakeTimers();
  try {
    let height = 240;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ height } as DOMRect));
    const idleQueue: (() => void)[] = [];
    vi.stubGlobal("requestIdleCallback", (cb: () => void) => { idleQueue.push(cb); return idleQueue.length; });
    vi.stubGlobal("cancelIdleCallback", (id: number) => { idleQueue[id - 1] = () => {}; });

    let finishFold!: () => void;
    let running = false;
    const animation = {
      get playState() { return running ? "running" : "finished"; },
      transitionProperty: "height",
      finished: new Promise<void>(resolve => { finishFold = resolve; }),
    } as unknown as Animation;
    Element.prototype.getAnimations = function (this: Element) {
      return running && this.matches("[data-disclosure-body]") ? [animation] : [];
    };

    const shown = (open: boolean) => <DisclosureBody open={open} release><p data-content>rows</p></DisclosureBody>;
    const view = render(shown(true));
    expect(view.container.querySelector("[data-content]")).not.toBeNull();

    // Case 1: fold animation starts -> kept until animation finishes AND idle fires.
    running = true;
    view.rerender(shown(false));
    act(() => { vi.advanceTimersToNextFrame(); });
    expect(view.container.querySelector("[data-content]")).not.toBeNull();

    running = false;
    await act(async () => { finishFold(); await Promise.resolve(); });
    // Still mounted until idle runs so teardown stays off the animation's last frame.
    expect(view.container.querySelector("[data-content]")).not.toBeNull();
    expect(idleQueue).toHaveLength(1);
    act(() => { idleQueue.shift()?.(); });
    expect(view.container.querySelector("[data-content]")).toBeNull();

    // Case 2: reopening before idle cancels the scheduled release.
    let finishSecond!: () => void;
    const secondAnimation = {
      get playState() { return running ? "running" : "finished"; },
      transitionProperty: "height",
      finished: new Promise<void>(resolve => { finishSecond = resolve; }),
    } as unknown as Animation;
    Element.prototype.getAnimations = function (this: Element) {
      return running && this.matches("[data-disclosure-body]") ? [secondAnimation] : [];
    };
    view.rerender(shown(true));
    expect(view.container.querySelector("[data-content]")).not.toBeNull();
    running = true;
    view.rerender(shown(false));
    act(() => { vi.advanceTimersToNextFrame(); });
    running = false;
    await act(async () => { finishSecond(); await Promise.resolve(); });
    expect(idleQueue).toHaveLength(1);
    view.rerender(shown(true));
    act(() => { idleQueue.shift()?.(); });
    expect(view.container.querySelector("[data-content]")).not.toBeNull();

    // Case 3: fold again without any animation starting -> releases on the first checked frame without transitionend.
    view.rerender(shown(false));
    act(() => { vi.advanceTimersToNextFrame(); });
    expect(view.container.querySelector("[data-content]")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
