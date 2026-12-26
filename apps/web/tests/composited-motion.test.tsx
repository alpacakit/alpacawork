import { useRef } from "react";
import { act, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { clipFramedBox, flipTranslateY, glideFlowAround, glideFramedBox, growBack, growOut, shapeOf, useListMotion, useWidthMove } from "@/lib/motion";
import { flushFrame } from "@/lib/scroll-hub";

const LAYOUT_PROPS = new Set(["left", "top", "right", "bottom", "width", "height", "maxHeight", "marginBottom", "borderRadius"]);

type Recorded = {
  target: Element;
  frames: Keyframe[];
  options: KeyframeAnimationOptions | number | undefined;
  progress: number;
  playState: AnimationPlayState;
  finish: () => void;
};

function installAnimateSpy(reduced: boolean) {
  const calls: Recorded[] = [];
  const originalAnimate = Element.prototype.animate;
  const originalMatchMedia = window.matchMedia;
  const originalGetAnimations = Element.prototype.getAnimations;
  const byElement = new WeakMap<Element, Animation[]>();

  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reduced : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));

  Element.prototype.animate = function (this: Element, keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: KeyframeAnimationOptions | number) {
    const frames = Array.isArray(keyframes) ? keyframes : [];
    let resolveFinished!: () => void;
    const finished = new Promise<Animation>((resolve) => { resolveFinished = () => resolve(animation); });
    const record: Recorded = { target: this, frames, options, progress: 0, playState: "running", finish: () => {} };
    const animation = {
      get playState() { return record.playState; },
      finished,
      effect: {
        getComputedTiming: () => ({ progress: record.progress }),
        getKeyframes: () => frames,
      },
      cancel: () => { record.playState = "idle"; },
      finish: () => { record.playState = "finished"; record.progress = 1; resolveFinished(); },
      pause: () => { record.playState = "paused"; },
      play: () => { record.playState = "running"; },
    } as unknown as Animation;
    record.finish = () => animation.finish();
    calls.push(record);
    const list = byElement.get(this) ?? [];
    list.push(animation);
    byElement.set(this, list);
    return animation;
  };
  Element.prototype.getAnimations = function (this: Element) {
    return (byElement.get(this) ?? []).filter(anim => anim.playState === "running");
  };

  return {
    calls,
    restore: () => {
      Element.prototype.animate = originalAnimate;
      Element.prototype.getAnimations = originalGetAnimations;
      window.matchMedia = originalMatchMedia;
    },
  };
}

function setBox(element: HTMLElement, rect: { left: number; top: number; width: number; height: number }) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(rect.left, rect.top, rect.width, rect.height));
}

function expectNoLayoutAnimations(calls: readonly Recorded[]) {
  for (const call of calls) {
    for (const frame of call.frames) {
      for (const key of Object.keys(frame)) expect(LAYOUT_PROPS.has(key)).toBe(false);
    }
  }
}

/** Extracts the outer and inner bounding boxes from a `path(evenodd, "M ... Z M ... Z")` ring clip-path. */
function parseRingBounds(clipPath: string) {
  const match = /^path\(evenodd,\s*"([^"]+)"\)$/.exec(clipPath.trim());
  if (!match) return null;
  const subpaths = match[1]!.split("Z").map(s => s.trim()).filter(Boolean);
  if (subpaths.length !== 2) return null;
  const boundsOf = (sub: string) => {
    const nums = sub.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const x = nums[i]!, y = nums[i + 1]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { left: minX, top: minY, right: maxX, bottom: maxY, width: maxX - minX, height: maxY - minY };
  };
  return { outer: boundsOf(subpaths[0]!), inner: boundsOf(subpaths[1]!) };
}

function parseTranslateY(transform: unknown): number | null {
  if (typeof transform !== "string") return null;
  const match = /translateY\((-?\d+(?:\.\d+)?)px\)/.exec(transform);
  return match ? Number(match[1]) : null;
}

describe("motion rules", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  test("growOut and growBack keep borders and content unscaled, avoid filter drop-shadow repaints, and continue cleanly when reversed mid-flight", () => {
    const spy = installAnimateSpy(false);
    try {
      const sheet = document.createElement("style");
      sheet.textContent = ".test-surface { border: 1px solid rgb(200, 200, 200); border-radius: 24px; background-color: rgb(255, 255, 255); box-shadow: rgba(0, 0, 0, 0.14) 0px 2px 6px 2px; }";
      document.head.append(sheet);
      const parent = document.createElement("div");
      const surface = document.createElement("div");
      const content = document.createElement("div");
      const button = document.createElement("button");
      surface.className = "test-surface";
      button.textContent = "3 queued";
      parent.append(surface, content);
      document.body.append(parent, button);

      setBox(parent, { left: 20, top: 40, width: 360, height: 220 });
      setBox(surface, { left: 20, top: 40, width: 360, height: 220 });
      setBox(content, { left: 20, top: 40, width: 360, height: 220 });
      setBox(button, { left: 24, top: 230, width: 80, height: 28 });

      growOut(surface, content, button);
      expectNoLayoutAnimations(spy.calls);

      // Border, fill, and content layers never scale; shadow uses a static box-shadow layer rather than filter: drop-shadow.
      const frame = surface.querySelector<HTMLElement>("[data-clip-frame]");
      expect(frame).not.toBeNull();
      expect(frame!.style.filter).toBe("");
      expect(frame!.querySelector("[data-clip-shadow]")).not.toBeNull();
      for (const call of spy.calls) {
        if (call.target.hasAttribute("data-clip-shadow")) continue;
        for (const keyframe of call.frames) {
          if (typeof keyframe.transform === "string") expect(keyframe.transform).not.toContain("scale(");
        }
      }

      // Content is clipped on the same duration as the clipped surface so controls never spill outside the edge.
      const clipCalls = spy.calls.filter(call => call.frames.some(keyframe => typeof keyframe.clipPath === "string"));
      const contentCall = spy.calls.find(call => call.target === content);
      expect(contentCall?.frames.some(keyframe => typeof keyframe.clipPath === "string")).toBe(true);
      const durations = new Set(clipCalls.map(call => typeof call.options === "object" ? call.options?.duration : call.options));
      expect(durations.size).toBe(1);

      // Mid-flight reversal starts from the interpolated visible box and radius, not from the resting endpoints.
      for (const call of clipCalls) call.progress = 0.5;
      const mid = shapeOf(button, surface);
      expect(mid.rect.width).toBeCloseTo((80 + 360) / 2, 1);
      expect(mid.rect.height).toBeCloseTo((28 + 220) / 2, 1);
      expect(Number.parseFloat(mid.radius)).toBeCloseTo((14 + 24) / 2, 1);

      spy.calls.length = 0;
      growBack(mid, surface, button);
      expect(document.querySelector("[data-grow-back]")).not.toBeNull();
      expectNoLayoutAnimations(spy.calls);
      for (const call of spy.calls) {
        if (call.target.hasAttribute("data-clip-shadow")) continue;
        for (const keyframe of call.frames) {
          if (typeof keyframe.transform === "string") expect(keyframe.transform).not.toContain("scale(");
        }
      }

      // Re-opening while folding back removes the fold ghost cleanly.
      growOut(surface, content, button);
      expect(document.querySelector("[data-grow-back]")).toBeNull();
      sheet.remove();
    } finally {
      spy.restore();
    }
  });

  test("clipFramedBox animates hollow rings with uniform stroke thickness, continues smoothly when retargeted, and restores static styles on finish", async () => {
    const spy = installAnimateSpy(false);
    try {
      const ring = document.createElement("div");
      const staticShadow = "rgb(255, 255, 255) 0px 0px 0px 2px, rgb(0, 120, 255) 0px 0px 0px 4px";
      ring.style.borderRadius = "6px";
      ring.style.backgroundColor = "transparent";
      ring.style.boxShadow = staticShadow;
      document.body.append(ring);

      // Extreme aspect-ratio change (e.g. narrow list row -> tall detail pane) must keep 2px uniform stroke on all sides.
      const rowRect = { left: 16, top: 200, width: 320, height: 32 };
      const detailRect = { left: 360, top: 60, width: 700, height: 780 };
      setBox(ring, detailRect);

      const first = clipFramedBox(ring, rowRect, detailRect, { fromRadius: "6px", toRadius: "6px", duration: 120, easing: "ease-in-out" });
      expect(first).not.toBeNull();
      expectNoLayoutAnimations(spy.calls);
      for (const call of spy.calls) {
        for (const keyframe of call.frames) {
          if (typeof keyframe.transform === "string") expect(keyframe.transform).not.toContain("scale(");
        }
      }

      const ringCalls = spy.calls.filter(call => call.target.hasAttribute("data-clip-ring"));
      expect(ringCalls.length).toBe(2);
      for (const call of ringCalls) {
        for (const keyframe of call.frames) {
          const parsed = parseRingBounds(String(keyframe.clipPath));
          expect(parsed).not.toBeNull();
          // Every side of each ring band maintains its exact 2px thickness regardless of aspect ratio.
          expect(parsed!.inner.left - parsed!.outer.left).toBeCloseTo(2, 1);
          expect(parsed!.outer.right - parsed!.inner.right).toBeCloseTo(2, 1);
          expect(parsed!.inner.top - parsed!.outer.top).toBeCloseTo(2, 1);
          expect(parsed!.outer.bottom - parsed!.inner.bottom).toBeCloseTo(2, 1);
        }
      }

      // Retarget mid-flight while passing stale destination `detailRect`: must start from the halfway painted rect, not snap to `detailRect`.
      for (const call of ringCalls) call.progress = 0.5;
      spy.calls.length = 0;
      const resizedRect = { left: 360, top: 60, width: 520, height: 780 };
      setBox(ring, resizedRect);
      const second = clipFramedBox(ring, detailRect, resizedRect, { fromRadius: "6px", toRadius: "6px", duration: 120, easing: "ease-in-out" });
      expect(second).not.toBeNull();

      const outerBand = spy.calls.filter(call => call.target.hasAttribute("data-clip-ring")).at(-1)!;
      const startBounds = parseRingBounds(String(outerBand.frames[0]!.clipPath))!;
      const endBounds = parseRingBounds(String(outerBand.frames[1]!.clipPath))!;
      const expectedMidWidth = (rowRect.width + detailRect.width) / 2;
      // Outer band spans +4px on each side of the box, so outer width = box width + 8.
      expect(startBounds.outer.width - 8).toBeCloseTo(expectedMidWidth, 1);
      expect(endBounds.outer.width - 8).toBeCloseTo(resizedRect.width, 1);

      // Finishing restores the host's static box-shadow and removes the clip overlay.
      for (const call of spy.calls) call.finish();
      await second!.finished;
      expect(ring.querySelector("[data-clip-frame]")).toBeNull();
      expect(ring.style.boxShadow).toBe(staticShadow);
    } finally {
      spy.restore();
    }
  });

  test("less motion asked for: a frame round shorter words stays as wide as the longer ones until they have faded, then is narrow at once", () => {
    const spy = installAnimateSpy(true);
    try {
      const line = document.createElement("div");
      line.style.border = "1px solid rgb(0, 0, 0)";
      document.body.append(line);
      const place = { current: line };
      const { rerender } = renderHook(({ words }) => useWidthMove(place, words), { initialProps: { words: "a long notice" } });
      // Its width is read before the change is drawn, and again after it.
      const widths = [300];
      line.getBoundingClientRect = () => new DOMRect(0, 0, widths.shift() ?? 100, 32);
      rerender({ words: "work" });
      expect(spy.calls).toHaveLength(1);
      expect(parseRingBounds(String(spy.calls[0]!.frames[0]!.clipPath))!.outer.right).toBeCloseTo(300, 0);
      expect(spy.calls[0]!.options).toMatchObject({ easing: "step-end" });
      // Longer words have their room at once.
      spy.calls.length = 0;
      line.getBoundingClientRect = () => new DOMRect(0, 0, 400, 32);
      rerender({ words: "a longer notice" });
      expect(spy.calls).toHaveLength(0);
      expect(line.querySelector("[data-clip-frame]")).toBeNull();
      line.remove();
    } finally {
      spy.restore();
    }
  });

  test("words changing again while their line is carried elsewhere keep the frame on the line, from the width it was seen at", () => {
    const spy = installAnimateSpy(true);
    try {
      const line = document.createElement("div");
      line.style.border = "1px solid rgb(0, 0, 0)";
      document.body.append(line);
      const { rerender } = renderHook(({ words }) => useWidthMove({ current: line }, words), { initialProps: { words: "a long notice" } });
      const boxes = [new DOMRect(0, 600, 300, 32)];
      line.getBoundingClientRect = () => boxes.shift() ?? new DOMRect(0, 600, 200, 32);
      rerender({ words: "a notice" });
      // The keyboard came up meanwhile, and the line stands higher.
      line.getBoundingClientRect = () => new DOMRect(0, 250, 100, 32);
      spy.calls.length = 0;
      rerender({ words: "work" });
      expect(spy.calls.length).toBeGreaterThan(0);
      expect(line.querySelector<HTMLElement>("[data-clip-frame]")!.style.height).toBe("32px");
      line.remove();
    } finally {
      spy.restore();
    }
  });

  test("clipFramedBox hands an easing ground to its frame and back at once, so the ground never fades out and in", async () => {
    const spy = installAnimateSpy(false);
    try {
      const card = document.createElement("div");
      card.style.backgroundColor = "rgb(80, 60, 40)";
      card.style.transition = "background-color 150ms";
      document.body.append(card);
      const to = { left: 0, top: 0, width: 300, height: 240 };
      setBox(card, to);
      const grow = clipFramedBox(card, { ...to, height: 120 }, to, { fromRadius: "6px", toRadius: "6px", duration: 120, easing: "ease-out" });
      expect(grow).not.toBeNull();
      expect([card.style.backgroundColor, card.style.transition]).toEqual(["transparent", "none"]);
      for (const call of spy.calls) call.finish();
      await grow!.finished;
      // It eases again only once it has been drawn with its ground back.
      expect([card.style.backgroundColor, card.style.transition]).toEqual(["rgb(80, 60, 40)", "none"]);
      // Handed over once more before that, it keeps the easing it had.
      const again = clipFramedBox(card, { ...to, height: 120 }, to, { fromRadius: "6px", toRadius: "6px", duration: 120, easing: "ease-out" });
      for (const call of spy.calls) call.finish();
      await again!.finished;
      flushFrame();
      flushFrame();
      expect(card.style.transition).toBe("background-color 150ms");
    } finally {
      spy.restore();
    }
  });

  test("glides that stack on one row run on the compositor, each by a property of its own, until none is free", () => {
    const spy = installAnimateSpy(false);
    try {
      const row = document.createElement("div");
      document.body.append(row);
      const timing: KeyframeAnimationOptions = { duration: 120, composite: "add" };
      flipTranslateY(row, -40, timing);
      flipTranslateY(row, -20, timing);
      flipTranslateY(row, -10, timing);
      expect(spy.calls.map(call => [Object.keys((call.frames as Keyframe[])[0]!)[0], (call.options as KeyframeAnimationOptions).composite]))
        .toEqual([["transform", "replace"], ["translate", "replace"], ["transform", "add"]]);
    } finally {
      spy.restore();
    }
  });

  test("glideFramedBox smoothly glides open and closed without layout properties, eliminates end-of-close scroll jumps, and cleans up on finish", async () => {
    const spy = installAnimateSpy(false);
    try {
      const card = document.createElement("div");
      card.style.backgroundColor = "rgb(240, 240, 240)";
      card.style.borderRadius = "8px";
      const shell = document.createElement("div");
      shell.style.border = "1px solid rgb(200, 200, 200)";
      shell.style.borderRadius = "6px";
      shell.style.backgroundColor = "rgb(250, 250, 250)";
      const scroller = document.createElement("div");
      const list = document.createElement("ol");
      const below = document.createElement("div");
      scroller.append(list);
      shell.append(scroller);
      card.append(shell, below);
      document.body.append(card);

      let naturalHeight = 300;
      let contentScrollHeight = 298;
      vi.spyOn(shell, "offsetHeight", "get").mockImplementation(() => naturalHeight);
      vi.spyOn(scroller, "scrollHeight", "get").mockImplementation(() => contentScrollHeight);
      setBox(shell, { left: 20, top: 40, width: 320, height: 300 });
      setBox(below, { left: 20, top: 360, width: 320, height: 40 });

      // Unchanged height runs no animations.
      expect(glideFramedBox(shell, scroller, 300).animation).toBeNull();
      expect(spy.calls).toEqual([]);

      // Opening glides border, fill, clipped scroller, and following sibling on one clock with zero layout properties.
      naturalHeight = 512;
      contentScrollHeight = 552;
      setBox(shell, { left: 20, top: 40, width: 320, height: 512 });
      const opened = glideFramedBox(shell, scroller, 300, { duration: 200, easing: "ease-in-out" });
      expect(opened.height).toBe(512);
      expect(opened.animation).not.toBeNull();
      expectNoLayoutAnimations(spy.calls);
      expect(spy.calls.some(call => call.target === scroller && call.frames.some(frame => typeof frame.clipPath === "string"))).toBe(true);
      expect(spy.calls.some(call => call.target === below && (parseTranslateY(call.frames[0]?.transform) ?? 0) < 0)).toBe(true);

      // Reversing mid-close: closing settles scrollTop immediately to final clamped max (0) and glides the list from -40px to 0
      // so there is zero end-of-animation scrollTop jump.
      for (const call of spy.calls) call.finish();
      await opened.animation!.finished;
      spy.calls.length = 0;

      naturalHeight = 304;
      // 254px belongs to the closing step inside the scroller; after close, finalScrollHeight = 298 <= finalClientHeight = 298.
      contentScrollHeight = 552;
      setBox(shell, { left: 20, top: 40, width: 320, height: 512 });
      scroller.scrollTop = 40;
      let finishedCalled = false;
      const closed = glideFramedBox(shell, scroller, 512, {
        duration: 210,
        easing: "ease-in-out",
        scrollTop: 40,
        closingContentHeight: 254,
        onFinish: () => { finishedCalled = true; },
      });
      expect(closed.height).toBe(300);
      expect(closed.animation).not.toBeNull();
      expectNoLayoutAnimations(spy.calls);
      // scrollTop is already at its final clamped position (0), while the inner list glides down from -40px to 0px.
      expect(scroller.scrollTop).toBe(0);
      const listCall = spy.calls.find(call => call.target === list);
      expect(listCall).toBeDefined();
      expect(parseTranslateY(listCall!.frames[0]?.transform)).toBeCloseTo(-40, 1);
      expect(listCall!.frames[1]?.transform).toBe("none");
      // Following sibling glides upward to close the gap.
      const belowCall = spy.calls.find(call => call.target === below);
      expect(belowCall).toBeDefined();
      expect(parseTranslateY(belowCall!.frames[1]?.transform)).toBeLessThan(0);

      for (const call of spy.calls) {
        if (call.target.parentElement?.hasAttribute("data-clip-frame")) call.finish();
      }
      await closed.animation!.finished;
      expect(finishedCalled).toBe(true);
      expect(shell.style.height).toBe("");
      expect(shell.style.maxHeight).toBe("");
      expect(shell.querySelector("[data-clip-frame]")).toBeNull();
    } finally {
      spy.restore();
    }

    // Reduced motion suppresses both ring and framed-box animations.
    const reducedSpy = installAnimateSpy(true);
    try {
      const shell = document.createElement("div");
      const scroller = document.createElement("div");
      shell.style.boxShadow = "rgb(0, 120, 255) 0px 0px 0px 4px";
      shell.append(scroller);
      document.body.append(shell);
      vi.spyOn(shell, "offsetHeight", "get").mockReturnValue(512);
      setBox(shell, { left: 0, top: 0, width: 320, height: 512 });
      expect(clipFramedBox(
        shell,
        { left: 0, top: 0, width: 40, height: 20 },
        { left: 100, top: 50, width: 80, height: 40 },
        { fromRadius: "6px", toRadius: "6px", duration: 120, easing: "ease" },
      )).toBeNull();
      expect(glideFramedBox(shell, scroller, 300).animation).toBeNull();
      expect(reducedSpy.calls).toEqual([]);
    } finally {
      reducedSpy.restore();
    }
  });

  test("useListMotion moves following siblings and the surface edge with compositor transform instead of marginBottom when content grows", () => {
    const spy = installAnimateSpy(false);
    try {
      let bodyHeight = 60;
      function Card({ version }: { version: number }) {
        const list = useRef<HTMLDivElement>(null);
        useListMotion(list, [version], undefined, undefined, { watchesDrawing: true });
        return <div ref={list}>
          <div data-motion-key="working">
            <div data-motion-ground data-fold-surface="" style={{ backgroundColor: "rgb(240, 240, 240)", borderRadius: "6px" }}>
              <div data-motion-content><div data-body>{version}</div></div>
              <div data-below>controls</div>
            </div>
          </div>
        </div>;
      }
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.hasAttribute("data-body") || this.hasAttribute("data-motion-content")) {
          return new DOMRect(0, 0, 320, bodyHeight);
        }
        if (this.hasAttribute("data-below")) return new DOMRect(0, bodyHeight, 320, 32);
        return new DOMRect(0, 0, 320, bodyHeight + 32);
      });
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => 320);
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return this.getBoundingClientRect().height;
      });

      const view = render(<Card version={1} />);
      spy.calls.length = 0;

      bodyHeight = 110;
      view.rerender(<Card version={2} />);
      const below = view.container.querySelector("[data-below]")!;
      const belowCall = spy.calls.find(call => call.target === below);
      expect(belowCall).toBeDefined();
      expect(parseTranslateY(belowCall!.frames[0]?.transform)).toBeCloseTo(-50, 1);
      const endTransform = belowCall!.frames[1]?.transform;
      expect(endTransform === "none" || parseTranslateY(endTransform) === 0).toBe(true);
      // The card's own edge rides with the rows; a clip on the card would run on the main thread and lag behind them.
      const surface = view.container.querySelector<HTMLElement>("[data-fold-surface]")!;
      expect(spy.calls.some(call => call.target === surface)).toBe(false);
      const edge = spy.calls.filter(call => call.target.closest("[data-surface-edge]"));
      expect(edge.length).toBeGreaterThan(0);
      expect(edge.every(call => call.frames.every(keyframe => typeof keyframe.clipPath !== "string"))).toBe(true);
      expectNoLayoutAnimations(spy.calls);
    } finally {
      spy.restore();
    }
  });

  test("useListMotion stops a surface's glide of what stands after it once the surface leaves, so it is not moved twice", async () => {
    const spy = installAnimateSpy(false);
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      let bodyHeight = 110;
      function Feed({ version, working }: { version: number; working: boolean }) {
        const list = useRef<HTMLDivElement>(null);
        useListMotion(list, [version], undefined, undefined, { watchesDrawing: true });
        return <div ref={list}>
          {working && <div key="working" data-motion-key="working">
            <div data-fold-surface="">
              <div data-motion-content><div data-body>{version}</div></div>
            </div>
          </div>}
          <div key="next" data-motion-key="next">next</div>
        </div>;
      }
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("data-motion-key") === "next") return new DOMRect(0, bodyHeight, 320, 32);
        return new DOMRect(0, 0, 320, bodyHeight);
      });
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => 320);
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return this.getBoundingClientRect().height;
      });

      const view = render(<Feed version={1} working />);
      spy.calls.length = 0;
      bodyHeight = 60;
      view.rerender(<Feed version={2} working />);
      const next = view.container.querySelector('[data-motion-key="next"]')!;
      const glide = spy.calls.find(call => call.target === next && call.frames.some(frame => "translate" in frame))!;
      expect(glide.playState).toBe("running");

      // The surface leaves with nothing the list is told of: only the change to what it holds says so.
      now += 2000;
      await act(async () => view.rerender(<Feed version={2} working={false} />));
      expect(glide.playState).toBe("idle");
    } finally {
      spy.restore();
    }
  });

  test("glideSurfaceEdge skips transparent top-divider surfaces and copies per-side borders on filled top-divider trays", () => {
    const spy = installAnimateSpy(false);
    try {
      const card = document.createElement("div");
      card.setAttribute("data-fold-surface", "");
      Object.assign(card.style, { backgroundColor: "rgb(240, 240, 240)", border: "1px solid rgb(180, 190, 200)", borderRadius: "6px" });

      const tray = document.createElement("div");
      tray.setAttribute("data-fold-surface", "");
      Object.assign(tray.style, {
        backgroundColor: "rgb(230, 234, 240)",
        borderTop: "1px solid rgb(190, 196, 204)",
        borderBottomLeftRadius: "5px",
        borderBottomRightRadius: "5px",
      });

      const transparent = document.createElement("div");
      transparent.setAttribute("data-fold-surface", "");
      Object.assign(transparent.style, { backgroundColor: "transparent", borderTop: "1px solid rgb(190, 196, 204)" });

      const body = document.createElement("div");
      transparent.append(body);
      tray.append(transparent);
      card.append(tray);
      document.body.append(card);

      for (const el of [card, tray, transparent, body]) {
        setBox(el, { left: 0, top: 0, width: 320, height: 120 });
        vi.spyOn(el, "offsetWidth", "get").mockReturnValue(320);
        vi.spyOn(el, "offsetHeight", "get").mockReturnValue(120);
      }

      const flow = glideFlowAround(body, { from: -60, to: 0 }, { duration: 180, easing: "ease-out" });

      // Transparent top-border-only element never creates a phantom box overlay.
      expect(transparent.querySelector(":scope > [data-surface-edge]")).toBeNull();

      // Filled top-border-only tray copies only its real top border (no fabricated left/right/bottom strokes).
      const trayEdge = tray.querySelector<HTMLElement>(":scope > [data-surface-edge]");
      expect(trayEdge).not.toBeNull();
      const trayBox = trayEdge!.firstElementChild!.firstElementChild as HTMLElement;
      expect(trayBox.style.borderTopWidth).toBe("1px");
      expect(trayBox.style.borderRightWidth).toBe("0px");
      expect(trayBox.style.borderBottomWidth).toBe("0px");
      expect(trayBox.style.borderLeftWidth).toBe("0px");

      // Enclosing 4-sided card keeps all four 1px borders.
      const cardEdge = card.querySelector<HTMLElement>(":scope > [data-surface-edge]");
      expect(cardEdge).not.toBeNull();
      const cardBox = cardEdge!.firstElementChild!.firstElementChild as HTMLElement;
      expect(cardBox.style.borderTopWidth).toBe("1px");
      expect(cardBox.style.borderRightWidth).toBe("1px");
      expect(cardBox.style.borderBottomWidth).toBe("1px");
      expect(cardBox.style.borderLeftWidth).toBe("1px");

      flow.cleanup();
      expect(tray.querySelector(":scope > [data-surface-edge]")).toBeNull();

      // An outline drawn inside the box stops at the moving edge too: it is drawn by its own frame, over the content.
      Object.assign(tray.style, { outlineStyle: "solid", outlineWidth: "1px", outlineOffset: "-1px", outlineColor: "rgb(100, 110, 120)" });
      const outlined = glideFlowAround(body, { from: -60, to: 0 }, { duration: 180, easing: "ease-out" });
      const rim = [...tray.querySelectorAll<HTMLElement>(":scope > [data-surface-edge]")].find(edge => Number(edge.style.zIndex) > 0);
      expect((rim?.firstElementChild?.firstElementChild as HTMLElement | undefined)?.style.borderBottomWidth).toBe("1px");
      expect(tray.style.outlineColor).toBe("transparent");
      outlined.cleanup();
      expect(tray.querySelector(":scope > [data-surface-edge]")).toBeNull();
      expect(tray.style.outlineColor).toBe("rgb(100, 110, 120)");
      expect(card.querySelector(":scope > [data-surface-edge]")).toBeNull();
      expectNoLayoutAnimations(spy.calls);
    } finally {
      spy.restore();
    }
  });

  test("glideFlowAround skips siblings placed above or beside the folding element and glides only flow below it", () => {
    const spy = installAnimateSpy(false);
    try {
      const card = document.createElement("div");
      const head = document.createElement("div");
      head.style.display = "grid";
      const foot = document.createElement("div");
      const turnTrigger = document.createElement("button");
      const thumb = document.createElement("div");
      const body = document.createElement("div");
      head.append(foot, turnTrigger, thumb);
      card.append(head, body);
      document.body.append(card);

      setBox(card, { left: 0, top: 100, width: 400, height: 300 });
      setBox(head, { left: 0, top: 100, width: 400, height: 90 });
      setBox(foot, { left: 0, top: 170, width: 400, height: 20 });
      setBox(turnTrigger, { left: 300, top: 108, width: 64, height: 18 });
      setBox(thumb, { left: 320, top: 140, width: 48, height: 32 });
      setBox(body, { left: 0, top: 190, width: 400, height: 210 });

      const flow = glideFlowAround(foot, { from: 0, to: -20 }, { duration: 180, easing: "ease-out" });

      expect(flow.siblingGlides.map(glide => glide.element)).toEqual([body]);
      expect(spy.calls.some(call => call.target === turnTrigger)).toBe(false);
      expect(spy.calls.some(call => call.target === thumb)).toBe(false);
      flow.cleanup();
      expectNoLayoutAnimations(spy.calls);
    } finally {
      spy.restore();
    }
  });
});
