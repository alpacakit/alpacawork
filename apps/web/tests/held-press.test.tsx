import { cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { heldAs, useHeldPress } from "@/lib/held-press";
import { keepReading } from "@/lib/keep-reading";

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

test("a column whose reading is kept is moved once for a new width, and a short one lends the room to hold what was pressed", () => {
  const resizes = new Set<() => void>();
  vi.stubGlobal("ResizeObserver", class { run: () => void; constructor(run: () => void) { this.run = run; } observe() { resizes.add(this.run); } disconnect() { resizes.delete(this.run); } });
  function Box() {
    const [box, setBox] = useState<HTMLElement | null>(null);
    useHeldPress(box);
    return <div ref={setBox} data-box=""><div><button type="button">row</button></div></div>;
  }
  render(<Box />);
  const box = document.querySelector<HTMLElement>("[data-box]")!, content = box.querySelector("div")!, row = box.querySelector("button")!;
  let above = 400, scrolled = 0;
  const room = () => Math.max(0, 700 + (above - 400) + Number.parseFloat(content.style.marginBottom || "0") - 850);
  Object.defineProperty(box, "clientHeight", { value: 850 });
  Object.defineProperty(box, "scrollTop", { get: () => scrolled, set: (to: number) => { scrolled = Math.max(0, Math.min(to, room())); } });
  box.getBoundingClientRect = () => new DOMRect(0, 0, 500, 850);
  content.getBoundingClientRect = () => new DOMRect(0, -scrolled, 500, 700 + above - 400);
  row.getBoundingClientRect = () => new DOMRect(0, above - scrolled, 20, 20);
  const resize = () => { for (const run of resizes) run(); };

  row.click();
  above = 476;
  resize();
  expect(row.getBoundingClientRect().top).toBe(400);
  above = 400;
  resize();
  expect([row.getBoundingClientRect().top, content.style.marginBottom]).toEqual([400, ""]);

  // Below its top the keeper holds what is read, and nothing else moves the column.
  content.style.marginBottom = "400px";
  scrolled = 100;
  const keeper = keepReading(box);
  row.click();
  above = 476;
  resize();
  expect(scrolled).toBe(100);
  keeper.release();
});
