import { useRef } from "react";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { flipBox, glideFramedBox, growBack, growOut, shapeOf, useListMotion } from "@/lib/motion";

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

describe("motion rules", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  test("growOut and growBack avoid layout and scale distortion, keep content clipped on the same clock, and preserve mid-flight shape", () => {
    const spy = installAnimateSpy(false);
    try {
      const parent = document.createElement("div");
      const surface = document.createElement("div");
      const content = document.createElement("div");
      const button = document.createElement("button");
      surface.style.border = "1px solid rgb(200, 200, 200)";
      surface.style.borderRadius = "24px";
      surface.style.backgroundColor = "rgb(255, 255, 255)";
      button.textContent = "3 queued";
      parent.append(surface, content);
      document.body.append(parent, button);

      setBox(parent, { left: 20, top: 40, width: 360, height: 220 });
      setBox(surface, { left: 20, top: 40, width: 360, height: 220 });
      setBox(content, { left: 20, top: 40, width: 360, height: 220 });
      setBox(button, { left: 24, top: 230, width: 80, height: 28 });

      growOut(surface, content, button);
      for (const call of spy.calls) {
        for (const frame of call.frames) {
          for (const key of Object.keys(frame)) expect(LAYOUT_PROPS.has(key)).toBe(false);
          if (typeof frame.transform === "string") expect(frame.transform).not.toContain("scale(");
        }
      }
      const clipCalls = spy.calls.filter(call => call.frames.some(frame => typeof frame.clipPath === "string"));
      const contentCall = spy.calls.find(call => call.target === content);
      expect(clipCalls.length).toBeGreaterThanOrEqual(2);
      expect(contentCall?.frames.some(frame => typeof frame.clipPath === "string")).toBe(true);
      // Surface and content share the same duration so content stays clipped inside the surface edge.
      const durations = new Set(clipCalls.map(call => typeof call.options === "object" ? call.options?.duration : call.options));
      expect(durations.size).toBe(1);

      // Mid-flight shapeOf reflects the interpolated visible rect and radius rather than the resting box.
      for (const call of clipCalls) call.progress = 0.5;
      const mid = shapeOf(button, surface);
      expect(mid.rect.width).toBeCloseTo((80 + 360) / 2, 1);
      expect(mid.rect.height).toBeCloseTo((28 + 220) / 2, 1);
      expect(Number.parseFloat(mid.radius)).toBeCloseTo((14 + 24) / 2, 1);

      // Folding back avoids layout and scale distortion, and interrupting cleans up the fold ghost.
      spy.calls.length = 0;
      growBack(mid, surface, button);
      expect(document.querySelector("[data-grow-back]")).not.toBeNull();
      for (const call of spy.calls) {
        for (const frame of call.frames) {
          for (const key of Object.keys(frame)) expect(LAYOUT_PROPS.has(key)).toBe(false);
          if (typeof frame.transform === "string") expect(frame.transform).not.toContain("scale(");
        }
      }
      growOut(surface, content, button);
      expect(document.querySelector("[data-grow-back]")).toBeNull();
    } finally {
      spy.restore();
    }
  });

  test("flipBox continues from the current painted rect when retargeted mid-flight", () => {
    const spy = installAnimateSpy(false);
    try {
      const ring = document.createElement("div");
      document.body.append(ring);
      const rectA = { left: 600, top: 280, width: 400, height: 160 };
      const rectB = { left: 400, top: 320, width: 300, height: 160 };
      const rectC = { left: 400, top: 320, width: 320, height: 160 };

      flipBox(ring, rectA, rectB, { duration: 120, easing: "ease-in-out" });
      expect(spy.calls.length).toBe(1);
      // Simulate being halfway through the move from A to B (visually at left=500, top=300, width=350).
      spy.calls[0]!.progress = 0.5;

      // Retarget to C while passing stale destination B as `from`.
      flipBox(ring, rectB, rectC, { duration: 120, easing: "ease-in-out" });
      expect(spy.calls.length).toBe(2);
      const startTransform = String(spy.calls[1]!.frames[0]!.transform);
      // Visual delta from painted left=500 to layout left=400 is +100px (not 0px from stale B).
      expect(startTransform).toContain("translate3d(100px, -20px, 0)");
    } finally {
      spy.restore();
    }
  });

  test("glideFramedBox animates border, inner content, and following siblings with compositor properties only, preserves scrollTop on close, and cleans up on finish", async () => {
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
      const below = document.createElement("div");
      shell.append(scroller);
      card.append(shell, below);
      document.body.append(card);

      let naturalHeight = 304;
      vi.spyOn(shell, "offsetHeight", "get").mockImplementation(() => naturalHeight);
      setBox(shell, { left: 20, top: 40, width: 320, height: 304 });
      setBox(below, { left: 20, top: 360, width: 320, height: 40 });

      // Unchanged height runs zero animations.
      expect(glideFramedBox(shell, scroller, 304).animation).toBeNull();
      expect(spy.calls).toEqual([]);

      // Closing holds layout height at `from`, restores `scrollTop`, and uses only compositor properties (no height/maxHeight).
      naturalHeight = 304;
      setBox(shell, { left: 20, top: 40, width: 320, height: 512 });
      scroller.scrollTop = 0; // simulate browser clamping scrollTop when max-height shrank
      const closed = glideFramedBox(shell, scroller, 512, { duration: 200, easing: "ease-in-out", scrollTop: 96 });
      expect(closed.height).toBe(304);
      expect(closed.animation).not.toBeNull();
      expect(shell.style.height).toBe("512px");
      expect(shell.style.maxHeight).toBe("512px");
      expect(scroller.scrollTop).toBe(96);
      // Clip frame is prepended behind inner scroller so border/fill never cover log lines.
      expect(shell.firstElementChild?.hasAttribute("data-clip-frame")).toBe(true);
      expect(spy.calls.length).toBeGreaterThanOrEqual(4); // outer border + inner fill + scroller clip + sibling/surface
      for (const call of spy.calls) {
        for (const frame of call.frames) {
          for (const key of Object.keys(frame)) expect(LAYOUT_PROPS.has(key)).toBe(false);
        }
      }
      expect(spy.calls.some(call => call.target === scroller && call.frames.some(frame => typeof frame.clipPath === "string"))).toBe(true);
      expect(spy.calls.some(call => call.target === below && call.frames.some(frame => frame.transform === "translateY(-208px)"))).toBe(true);

      // Finishing cancels forwards animations and clears inline height holds in the same turn.
      const frameCall = spy.calls.find(call => call.target.parentElement?.hasAttribute("data-clip-frame") && call.frames.some(f => typeof f.clipPath === "string"))!;
      for (const call of spy.calls) {
        if (call.target.parentElement?.hasAttribute("data-clip-frame")) call.finish();
      }
      expect(frameCall).toBeDefined();
      await closed.animation!.finished;
      expect(shell.style.height).toBe("");
      expect(shell.style.maxHeight).toBe("");
      expect(shell.querySelector("[data-clip-frame]")).toBeNull();
    } finally {
      spy.restore();
    }

    const reducedSpy = installAnimateSpy(true);
    try {
      const shell = document.createElement("div");
      const scroller = document.createElement("div");
      shell.append(scroller);
      document.body.append(shell);
      vi.spyOn(shell, "offsetHeight", "get").mockReturnValue(512);
      setBox(shell, { left: 0, top: 0, width: 320, height: 512 });
      expect(flipBox(shell, { left: 0, top: 0, width: 40, height: 20 }, { left: 100, top: 50, width: 80, height: 40 }, { duration: 120, easing: "ease" })).toBeNull();
      expect(glideFramedBox(shell, scroller, 304).animation).toBeNull();
      expect(reducedSpy.calls).toEqual([]);
    } finally {
      reducedSpy.restore();
    }
  });

  test("useListMotion animates data-motion-content changes with compositor sibling FLIP instead of marginBottom", () => {
    const spy = installAnimateSpy(false);
    try {
      let bodyHeight = 60;
      function Card({ version }: { version: number }) {
        const list = useRef<HTMLDivElement>(null);
        useListMotion(list, [version], undefined, undefined, { watchesDrawing: true });
        return <div ref={list}>
          <div data-motion-key="working">
            <div data-motion-ground style={{ backgroundColor: "rgb(240, 240, 240)" }}>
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

      const view = render(<Card version={1} />);
      spy.calls.length = 0;

      // Growing content moves following sibling via transform and clips room bottom — never marginBottom.
      bodyHeight = 110;
      view.rerender(<Card version={2} />);
      const below = view.container.querySelector("[data-below]")!;
      expect(spy.calls.some(call => call.target === below && call.frames[0]?.transform === "translateY(-50px)")).toBe(true);
      for (const call of spy.calls) {
        for (const frame of call.frames) {
          for (const key of Object.keys(frame)) expect(LAYOUT_PROPS.has(key)).toBe(false);
        }
      }
    } finally {
      spy.restore();
    }
  });
});
