// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { flipBox, growBack, growOut, shapeOf } from "@/lib/motion";

const ALLOWED_ANIMATED_PROPS = new Set(["transform", "opacity", "offset", "easing", "composite"]);

type RecordedCall = { target: Element; frames: Keyframe[]; finish: () => void; cancel: ReturnType<typeof vi.fn> };

function installAnimateSpy(reduced = false) {
  const calls: RecordedCall[] = [];
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const orig = Element.prototype.animate;
  Element.prototype.animate = function (this: Element, rawFrames: Keyframe[] | PropertyIndexedKeyframes | null) {
    const frames = Array.isArray(rawFrames) ? rawFrames : [];
    let resolveFinished!: () => void;
    let rejectFinished!: (reason?: unknown) => void;
    const finished = new Promise<Animation>((res, rej) => {
      resolveFinished = () => res(animation);
      rejectFinished = rej;
    });
    const cancel = vi.fn(() => rejectFinished(new DOMException("aborted", "AbortError")));
    const animation = {
      playState: "running",
      finished,
      cancel,
      finish: resolveFinished,
    } as unknown as Animation;
    calls.push({ target: this, frames, finish: resolveFinished, cancel });
    return animation;
  } as Element["animate"];
  return {
    calls,
    restore() {
      Element.prototype.animate = orig;
      vi.unstubAllGlobals();
    },
  };
}

function setBox(el: Element, rect: { left: number; top: number; width: number; height: number }) {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(rect.left, rect.top, rect.width, rect.height));
}

describe("composited motion", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  test("growOut, growBack, and flipBox animate only transform/opacity, keep button face outside transformed ghost, and respect reduced motion", async () => {
    const spy = installAnimateSpy(false);
    try {
      const parent = document.createElement("div");
      const surface = document.createElement("div");
      const content = document.createElement("div");
      const button = document.createElement("button");
      button.textContent = "3 queued";
      parent.append(surface, content);
      document.body.append(parent, button);

      setBox(parent, { left: 20, top: 40, width: 320, height: 220 });
      setBox(surface, { left: 20, top: 40, width: 320, height: 220 });
      setBox(content, { left: 20, top: 40, width: 320, height: 220 });
      setBox(button, { left: 24, top: 230, width: 80, height: 28 });

      // 1. growOut uses compositor properties only (no layout/clip-path).
      growOut(surface, content, button);
      expect(spy.calls.length).toBe(3);
      for (const call of spy.calls) {
        for (const frame of call.frames) {
          for (const key of Object.keys(frame)) expect(ALLOWED_ANIMATED_PROPS.has(key)).toBe(true);
        }
      }
      expect(spy.calls[0]!.target).toBe(surface);
      expect(spy.calls[0]!.frames[0]!.transform).toContain("scale(");

      // 2. growBack mounts face on body (outside scaled ghost) and cleans both on finish.
      const was = shapeOf(button, surface);
      spy.calls.length = 0;
      growBack(was, surface, button);
      const ghost = document.querySelector("[data-grow-back]");
      expect(ghost).not.toBeNull();
      expect(ghost!.children.length).toBe(0);
      expect(spy.calls.length).toBe(2);
      for (const call of spy.calls) {
        for (const frame of call.frames) {
          for (const key of Object.keys(frame)) expect(ALLOWED_ANIMATED_PROPS.has(key)).toBe(true);
        }
      }
      expect(button.style.opacity).toBe("0");

      // Interrupting a fold with growOut removes both ghost and detached face cleanly.
      growOut(surface, content, button);
      expect(document.querySelector("[data-grow-back]")).toBeNull();
      expect(button.style.opacity).toBe("");

      // 3. flipBox skips travel under reduced motion.
      spy.restore();
      const reducedSpy = installAnimateSpy(true);
      try {
        const ring = document.createElement("div");
        document.body.append(ring);
        const anim = flipBox(ring, { left: 0, top: 0, width: 40, height: 20 }, { left: 100, top: 50, width: 80, height: 40 }, { duration: 120, easing: "ease" });
        expect(anim).toBeNull();
        expect(reducedSpy.calls).toEqual([]);
      } finally {
        reducedSpy.restore();
      }
    } finally {
      spy.restore();
    }
  });
});
