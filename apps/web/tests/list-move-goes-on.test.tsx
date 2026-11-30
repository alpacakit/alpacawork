import { useRef } from "react";
import { render } from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { useListMotion } from "../src/lib/motion";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function List({ rows }: { rows: string[] }) {
  const box = useRef<HTMLDivElement>(null);
  useListMotion(box, [rows.join()]);
  return <div ref={box}>{rows.map(row => <div key={row} data-motion-key={row} />)}</div>;
}

test("a row on its way keeps its one move when another change leaves where it lands; a change of where it lands starts another", () => {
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
    return Object.assign(move, { playState: "running", cancel() {}, finished: new Promise(() => {}),
      effect: { getTiming: () => timing, getComputedTiming: () => ({ progress: 0.5 }) } }) as unknown as Animation;
  } as unknown as Element["animate"];
  const { rerender } = render(<List rows={["a", "b", "c", "d"]} />);
  now = 2000;
  rerender(<List rows={["b", "c", "d"]} />);
  const first = moves.splice(0);
  expect(first.map(({ key, from }) => [key, from])).toEqual([["b", "translateY(30px)"], ["c", "translateY(30px)"], ["d", "translateY(30px)"]]);
  for (const move of first) move.startTime = 2000;
  // Halfway, a row arrives at the end and "c" leaves: "b" lands where it did, "d" a row higher.
  rerender(<List rows={["b", "d", "e"]} />);
  expect(moves.find(({ key }) => key === "b")).toMatchObject({ from: "translateY(30px)", startTime: 2000 });
  expect(moves.find(({ key }) => key === "d")).toMatchObject({ from: "translateY(45px)", startTime: null });
});
