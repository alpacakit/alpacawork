import { cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { heldAs, useHeldPress } from "@/lib/held-press";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("a chart pressed in the analysis stays where it was when a tab beside it makes the analysis narrower", () => {
  let resize = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(run: () => void) { resize = run; } observe() {} disconnect() {} });
  function Box() {
    const [box, setBox] = useState<HTMLElement | null>(null);
    useHeldPress(box);
    return <div ref={setBox} data-box=""><button type="button">◆</button></div>;
  }
  render(<Box />);
  const box = document.querySelector<HTMLElement>("[data-box]")!, mark = box.querySelector("button")!;
  // The mark's place in the content: 814px down, and 1548px once the parts above it stand in one column.
  let above = 814;
  Object.defineProperty(box, "clientHeight", { value: 850 });
  mark.getBoundingClientRect = () => new DOMRect(0, above - box.scrollTop, 20, 20);
  const top = () => mark.getBoundingClientRect().top;

  mark.click();
  let width = 502;
  Object.defineProperty(box, "clientWidth", { get: () => width });
  above = 1548;
  // The browser's own move for the new width is not the person's.
  box.scrollTop = 166;
  box.dispatchEvent(new Event("scroll"));
  resize();
  expect(top()).toBe(814);
  // Moved by the person since, it is held where they left it; the tab closed again brings the wide layout back.
  box.scrollTop -= 14;
  box.dispatchEvent(new Event("scroll"));
  width = 790;
  above = 914;
  resize();
  expect(top()).toBe(828);
});

test("what stands for the same once the content is laid out anew takes the place of what was pressed, and gives it back", () => {
  let resize = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(run: () => void) { resize = run; } observe() {} disconnect() {} });
  const tops = { cell: 700, row: 1100 };
  let box!: HTMLElement;
  const at = (top: number) => (element: HTMLElement | null) => { if (element) element.getBoundingClientRect = () => new DOMRect(0, top - box.scrollTop, 20, 20); };
  function Box({ narrow }: { narrow: boolean }) {
    const [element, setBox] = useState<HTMLElement | null>(null);
    useHeldPress(element);
    return <div ref={setBox} data-box="">{narrow
      ? <p><button key="row" type="button" {...heldAs("A1:2")} ref={at(tops.row)}>row</button></p>
      : <button key="cell" type="button" {...heldAs("A1:2")} ref={at(tops.cell)}>cell</button>}</div>;
  }
  const { rerender } = render(<Box narrow={false} />);
  box = document.querySelector<HTMLElement>("[data-box]")!;
  Object.defineProperty(box, "clientHeight", { value: 850 });
  const top = () => box.querySelector("button")!.getBoundingClientRect().top, moved = () => { resize(); box.dispatchEvent(new Event("scroll")); };

  box.querySelector("button")!.click();
  rerender(<Box narrow />);
  moved();
  expect(top()).toBe(700);
  rerender(<Box narrow={false} />);
  moved();
  expect(top()).toBe(700);
  expect(box.scrollTop).toBe(0);
});
