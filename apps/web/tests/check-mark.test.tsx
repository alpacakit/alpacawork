import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CheckMark } from "../src/components/ui/check-mark";

type Move = { of: string; frames: Keyframe[]; finish: () => void; cancelled: boolean };
let moves: Move[] = [], reduced = false;
beforeEach(() => {
  moves = []; reduced = false;
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.stubGlobal("matchMedia", () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const move: Move = { of: this.hasAttribute("aria-hidden") ? "going" : "coming", frames, finish, cancelled: false };
    moves.push(move);
    return { finished, cancel: () => { move.cancelled = true; } } as unknown as Animation;
  } as typeof Element.prototype.animate;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); Reflect.deleteProperty(Element.prototype, "animate"); });
/** The marks drawn in the box: the old one lies over the new while they change. */
const drawn = (root: Element) => root.querySelector("[data-check-mark]")!.children.length;
const scaled = () => moves.filter(({ frames }) => frames.some(({ transform }) => String(transform).includes("scale"))).map(({ of }) => of);

test("a mark first drawn stands still, and one that changes gives way on the same spot, then is gone", async () => {
  const { container, rerender } = render(<CheckMark look="unchecked" />);
  expect([drawn(container), moves.length]).toEqual([1, 0]);
  rerender(<CheckMark look="checking" />);
  expect(drawn(container)).toBe(2);
  expect(container.querySelector("[data-check-mark]")!.firstElementChild!.className).toContain("absolute");
  // The two circles are one shape: neither grows.
  expect(scaled()).toEqual([]);
  await act(async () => { for (const move of moves) move.finish(); });
  expect(drawn(container)).toBe(1);
  moves = [];
  rerender(<CheckMark look="ok" />);
  expect(scaled()).toEqual(["coming"]);
});

test("the mark of a check under way stands still and is no ring cut open, which would read as a stuck load", () => {
  const { container } = render(<CheckMark look="checking" />);
  expect(container.querySelector("[data-icon]")!.getAttribute("data-icon")).toBe("underway");
  expect(container.querySelector("[class*=animate-]")).toBeNull();
});

test("a change cut short by another leaves two marks at most", async () => {
  const { container, rerender } = render(<CheckMark look="unchecked" />);
  rerender(<CheckMark look="checking" />);
  const first = [...moves];
  rerender(<CheckMark look="ok" />);
  expect(drawn(container)).toBe(2);
  expect(first.every(({ cancelled }) => cancelled)).toBe(true);
  await act(async () => { for (const move of moves) move.finish(); });
  expect(drawn(container)).toBe(1);
  expect(container.querySelector("[data-verdict-square=ok]")).not.toBeNull();
});

test("with less motion the marks only fade; unseen, the new one is there at once", () => {
  reduced = true;
  const { container, rerender } = render(<CheckMark look="unchecked" />);
  rerender(<CheckMark look="ng" />);
  expect([moves.length, scaled()]).toEqual([2, []]);
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  moves = [];
  rerender(<CheckMark look="ok" />);
  expect([drawn(container), moves.length]).toEqual([1, 0]);
});
