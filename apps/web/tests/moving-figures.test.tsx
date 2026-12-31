import { useRef } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Rising } from "@/components/ui/rising";
import { TurningNumber, useMovingBars } from "@/features/tree/moving-figures";

const { animate } = Element.prototype;
let ends: (() => void)[] = [];
beforeEach(() => {
  ends = [];
  Element.prototype.animate = vi.fn(() => ({ playState: "finished", cancel() {}, finished: new Promise<void>(end => ends.push(end)) })) as unknown as Element["animate"];
});
afterEach(() => { Element.prototype.animate = animate; });
const moved = () => vi.mocked(Element.prototype.animate).mock.instances as unknown as Element[];

test("only the digits that changed turn over, and a number that changes meanwhile turns to its latest once after", async () => {
  const { container, rerender } = render(<TurningNumber value={120} text="120" />);
  const turning = () => container.querySelector('[aria-hidden="true"]');
  expect(moved()).toEqual([]);

  rerender(<TurningNumber value={125} text="125" />);
  expect(moved().filter(each => turning()!.contains(each)).map(each => each.textContent)).toEqual(["0", "5"]);

  rerender(<TurningNumber value={130} text="130" />);
  rerender(<TurningNumber value={95} text="95" />);
  const first = turning();
  await act(async () => { ends.forEach(end => end()); });
  expect(first!.isConnected).toBe(false);
  expect(turning()!.textContent).toBe("1295");

  await act(async () => { ends.forEach(end => end()); });
  expect(container.textContent).toBe("95");
});

test("a total counts from what it said to what it says now, and one that changes on its way goes on from where it is", () => {
  let now = 0, frame: FrameRequestCallback | undefined;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => { frame = next; return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => { frame = undefined; });
  const pass = (ms: number) => { now += ms; frame?.(now); };
  try {
    const { container, rerender } = render(<Rising value={125} />);
    expect(frame).toBeUndefined();

    rerender(<Rising value={245} />);
    expect(container.textContent).toBe("125");
    pass(100);
    const way = Number(container.textContent);
    expect(way).toBeGreaterThan(125);
    expect(way).toBeLessThan(245);

    rerender(<Rising value={90} />);
    expect(container.textContent).toBe(String(way));
    pass(10_000);
    expect(container.textContent).toBe("90");
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

function Chart({ values, slot }: { values: number[]; slot: number }) {
  const chart = useRef<SVGSVGElement>(null);
  useMovingBars(chart, values, slot);
  return <svg ref={chart}>{values.map((value, i) => value > 0 && <rect key={slot + i} data-bar={slot - values.length + 1 + i} x={i * 4} height={value} opacity={i === values.length - 1 ? 1 : 0.45} />)}</svg>;
}

test("the bars stand as first drawn and while nothing changed, move one place on with the clock, and simply show the latest after a longer absence", () => {
  const { container, rerender } = render(<Chart values={[3, 4, 5]} slot={10} />);
  rerender(<Chart values={[3, 4, 5]} slot={10} />);
  expect(moved()).toEqual([]);

  rerender(<Chart values={[4, 5, 2]} slot={11} />);
  expect(new Set(moved().map(bar => bar.getAttribute("data-bar")))).toEqual(new Set(["9", "10", "11", null]));

  vi.mocked(Element.prototype.animate).mockClear();
  rerender(<Chart values={[4, 6, 2]} slot={11} />);
  expect(new Set(moved().map(bar => bar.getAttribute("data-bar")))).toEqual(new Set(["10"]));

  vi.mocked(Element.prototype.animate).mockClear();
  rerender(<Chart values={[7, 8, 9]} slot={20} />);
  expect(moved()).toEqual([]);
  expect(container.querySelectorAll("rect[data-bar]")).toHaveLength(3);
});

test("the first bar after a silence of any length grows from the empty chart", () => {
  const { rerender } = render(<Chart values={[0, 0, 0]} slot={10} />);
  rerender(<Chart values={[0, 0, 5]} slot={40} />);
  expect(moved().map(bar => bar.getAttribute("data-bar"))).toEqual(["40"]);
});
