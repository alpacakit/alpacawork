import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useGivenUp } from "../src/lib/line-room";

let room = 0;
let resized = () => {};
// Three parts of 100px each, of which the line may give up two; the last one is cut where it does not fit.
function Line({ said = "a", cut }: { said?: string; cut: string }) {
  const line = useRef<HTMLDivElement>(null);
  const given = useGivenUp(line, 2, said);
  return <div ref={line} data-line={given}><span className={cut} /></div>;
}
const asked = () => (3 - Number(document.querySelector<HTMLElement>("[data-line]")!.dataset.line)) * 100;

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(["truncate", "cap-truncate"])("gives up only as many parts as do not fit, and takes them back with the room (%s)", cut => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
    return this.matches(`.${cut}`) ? Math.min(100, 100 + room - asked()) : room;
  });
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(100);
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { resized = tell; } observe() {} disconnect() {} });
  const given = () => document.querySelector<HTMLElement>("[data-line]")!.dataset.line;
  const at = (width: number) => { room = width; act(() => resized()); return given(); };

  room = 300;
  const { rerender } = render(<Line cut={cut} />);
  expect(given()).toBe("0");
  expect([299, 200, 199, 90, 199, 200, 299, 300].map(at)).toEqual(["1", "1", "2", "2", "2", "1", "1", "0"]);

  at(250);
  rerender(<Line said="b" cut={cut} />);
  expect(given()).toBe("1");
});
