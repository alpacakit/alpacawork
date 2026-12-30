import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { checkShares, ShareBar } from "@/features/reader/ShareBar";

const WIDTH = 300;
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.documentElement.removeAttribute("style"); });

/** Lays the parts out by their shares, and keeps each part's latest glide. */
function drawBar() {
  const glides = new Map<string, { frames: Keyframe[]; time: number; animation: { playState: string; currentTime: number; startTime: unknown; cancel: () => void } }>();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  document.documentElement.style.setProperty("--motion-rise", "600ms");
  Object.defineProperty(document, "timeline", { configurable: true, value: { currentTime: 1234 } });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const share = (part: Element) => part instanceof HTMLElement ? Number(part.style.flexGrow) : 0;
    if (!this.matches("[data-part]")) return new DOMRect(0, 0, WIDTH, 4);
    const parts = [...this.parentElement!.children], sum = parts.reduce((all, part) => all + share(part), 0);
    const before = parts.slice(0, parts.indexOf(this)).reduce((all, part) => all + share(part), 0);
    return new DOMRect(before / sum * WIDTH, 0, share(this) / sum * WIDTH, 4);
  });
  Element.prototype.animate = function (this: Element, frames: Keyframe[], time: number) {
    const animation = { playState: "running", currentTime: 0, startTime: null as unknown, cancel() { this.playState = "idle"; } };
    glides.set(this.getAttribute("data-part")!, { frames, time, animation });
    return animation as unknown as Animation;
  } as typeof Element.prototype.animate;
  const bar = (ok: number, ng: number, unchecked: number) => <ShareBar parts={checkShares({ ok, ng, checking: 0, unchecked })} />;
  return { bar, glides };
}
/** Where each part begins and ends in its glide's frame `at`, in px, from the box it is laid out in. */
const edges = ({ frames }: { frames: Keyframe[] }, at: number, laid: { left: number; width: number }) => {
  const [, shift, scale] = /translateX\((.+)%\) scaleX\((.+)\)/.exec(String(frames[at]!.transform))!.map(Number);
  const left = laid.left + shift! / 100 * laid.width;
  return { left, right: left + scale! * laid.width };
};
/** How wide the passed part is seen in each frame of its glide, in px; `laid` is the width it has at rest. */
const widths = (frames: Keyframe[], laid: number) => frames.map(({ transform }) => Number(/scaleX\((.+)\)/.exec(String(transform))![1]) * laid);

it("sets off and settles gently, and a verdict on the way carries the bar on from where it is at the pace it has", () => {
  const { bar, glides } = drawBar();
  const { rerender } = render(bar(2, 0, 8));
  expect(glides.size).toBe(0);

  rerender(bar(3, 0, 7));
  const first = glides.get("ok")!, one = widths(first.frames, 90), step = (path: number[], at: number) => path[at + 1]! - path[at]!;
  const fastest = Math.max(...one.slice(1).map((_, at) => step(one, at)));
  expect([one[0], one.at(-1)].map((width) => width!.toFixed(1))).toEqual(["60.0", "90.0"]);
  expect(step(one, 0)).toBeLessThan(fastest / 5 * 2);
  expect(step(one, one.length - 2)).toBeLessThan(fastest / 50);

  const at = 12;
  first.animation.currentTime = at / (first.frames.length - 1) * first.time;
  rerender(bar(4, 0, 6));
  const next = glides.get("ok")!, two = widths(next.frames, 120);
  expect(first.animation.playState).toBe("idle");
  expect(two[0]).toBeCloseTo(one[at]!, 3);
  expect(Math.abs(step(two, 0) - step(one, at - 1))).toBeLessThan(fastest / 5 * 2);
  expect(two.at(-1)).toBeCloseTo(120, 1);
  // The parts keep one time, so no gap opens between them.
  expect([...glides.values()].map(({ animation }) => animation.startTime)).toEqual([1234, 1234, 1234, 1234]);
});

it("keeps a part that has no share yet at the end of the part before it, so it comes to be there", () => {
  const { bar, glides } = drawBar();
  const { rerender } = render(bar(4, 0, 8));
  rerender(bar(8, 0, 4));
  for (const { animation } of glides.values()) animation.currentTime = 150;
  rerender(bar(8, 1, 3));
  const [ok, ng, unchecked] = [{ left: 0, width: 200 }, { left: 200, width: 25 }, { left: 225, width: 75 }].map((laid, at) => ({ laid, glide: glides.get(["ok", "ng", "unchecked"][at]!)! }));
  expect(edges(ok!.glide, 0, ok!.laid).right).toBeLessThan(180);
  for (const at of [0, 5, 20]) {
    const passed = edges(ok!.glide, at, ok!.laid), failed = edges(ng!.glide, at, ng!.laid);
    expect(failed.left).toBeCloseTo(passed.right, 3);
    expect(edges(unchecked!.glide, at, unchecked!.laid).left).toBeCloseTo(failed.right, 3);
  }
});
