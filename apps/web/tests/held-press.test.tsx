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

  let content = 2000, width = 0;
  Object.defineProperty(box, "scrollHeight", { get: () => content });
  Object.defineProperty(box, "clientWidth", { get: () => width });

  mark.click();
  [content, width] = [2734, 502];
  above = 1548;
  // The browser's own move for the new width is not the person's.
  box.scrollTop = 166;
  box.dispatchEvent(new Event("scroll"));
  resize();
  expect(top()).toBe(814);
  // Moved by the person since, it is held where they left it; the tab closed again brings the wide layout back.
  box.scrollTop -= 14;
  box.dispatchEvent(new Event("scroll"));
  [content, width] = [2100, 790];
  above = 914;
  resize();
  expect(top()).toBe(828);
  // More shown over it in the same width is what the press asked for: what is read stays, and it goes down.
  mark.click();
  const read = box.scrollTop;
  above += 700;
  resize();
  expect(box.scrollTop).toBe(read);
  // Fewer again, it comes back to where it was pressed.
  box.scrollTop += 700;
  mark.click();
  above -= 700;
  resize();
  expect(box.scrollTop).toBe(read);
  // Put elsewhere by the screen itself, as a tab is where it was left, the box stays there.
  mark.click();
  box.scrollTop = 500;
  content = 3000;
  resize();
  expect(box.scrollTop).toBe(500);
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
  let scrolled = 200, room = 400, width = 0;
  Object.defineProperty(box, "clientWidth", { get: () => width });
  Object.defineProperty(box, "scrollHeight", { get: () => 850 + room });
  Object.defineProperty(box, "scrollTop", { get: () => scrolled, set: (to: number) => { scrolled = Math.max(0, Math.min(to, room)); } });
  const top = () => box.querySelector("button")!.getBoundingClientRect().top, moved = () => { resize(); box.dispatchEvent(new Event("scroll")); };

  box.querySelector("button")!.click();
  [room, width] = [500, 500];
  rerender(<Box narrow />);
  moved();
  // At the end of the content, what stands for it is lower than what was pressed; the person moves on from there.
  expect(top()).toBe(600);
  scrolled -= 10;
  box.dispatchEvent(new Event("scroll"));
  // Closed again, the content is too short to hold it before it is drawn anew: that is no move of the person's.
  [room, width] = [0, 0];
  moved();
  expect(scrolled).toBe(0);
  room = 400;
  rerender(<Box narrow={false} />);
  moved();
  expect([top(), scrolled]).toEqual([510, 190]);
});

test("a short column lends the room to hold what was pressed, and one whose reading is kept is moved once for a new width", () => {
  const resizes = new Set<() => void>();
  vi.stubGlobal("ResizeObserver", class { run: () => void; constructor(run: () => void) { this.run = run; } observe() { resizes.add(this.run); } disconnect() { resizes.delete(this.run); } });
  function Box() {
    const [box, setBox] = useState<HTMLElement | null>(null);
    useHeldPress(box);
    return <div ref={setBox} data-box=""><div><button type="button">row</button></div></div>;
  }
  render(<Box />);
  const box = document.querySelector<HTMLElement>("[data-box]")!, content = box.querySelector("div")!, row = box.querySelector("button")!;
  let above = 400, scrolled = 0, height = 700;
  const room = () => Math.max(0, height + (above - 400) + Number.parseFloat(content.style.marginBottom || "0") - 850);
  Object.defineProperty(box, "clientHeight", { value: 850 });
  Object.defineProperty(box, "scrollTop", { get: () => scrolled, set: (to: number) => { scrolled = Math.max(0, Math.min(to, room())); } });
  Object.defineProperty(box, "clientWidth", { get: () => above });
  box.getBoundingClientRect = () => new DOMRect(0, 0, 500, 850);
  content.getBoundingClientRect = () => new DOMRect(0, -scrolled, 500, height + above - 400);
  row.getBoundingClientRect = () => new DOMRect(0, above - scrolled, 20, 20);
  const resize = () => { for (const run of resizes) run(); };

  row.click();
  above = 476;
  resize();
  expect(row.getBoundingClientRect().top).toBe(400);
  above = 400;
  resize();
  expect([row.getBoundingClientRect().top, content.style.marginBottom]).toEqual([400, ""]);

  // Below its top the keeper answers the same new width, by what is read first; what was pressed stands all the same.
  const read = document.createElement("p");
  read.textContent = "first";
  read.getBoundingClientRect = () => new DOMRect(0, 120 + (above - 400) / 2 - scrolled, 500, 20);
  content.prepend(read);
  box.getClientRects = () => [box.getBoundingClientRect()] as unknown as DOMRectList;
  height = 1700;
  scrolled = 100;
  const keeper = keepReading(box);
  row.click();
  above = 476;
  resize();
  expect(row.getBoundingClientRect().top).toBe(300);
  keeper.release();
});

test("a button in the head of a phone's panel lets the shorter content it asked for start at its top, under the header that came back", () => {
  let resize = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(run: () => void) { resize = run; } observe() {} disconnect() {} });
  function Panel() {
    const [box, setBox] = useState<HTMLElement | null>(null);
    useHeldPress(box);
    return <div data-panel-chrome-away="hidden"><div data-phone-panel=""><div ref={setBox} data-box="">
      <div><div data-panel-sticky=""><button type="button">Month</button></div></div>
    </div></div></div>;
  }
  render(<Panel />);
  const box = document.querySelector<HTMLElement>("[data-box]")!, button = box.querySelector("button")!;
  // The head's own place is under the header's 116px; read on with the header away, it is stuck to the top.
  button.getBoundingClientRect = () => new DOMRect(0, Math.max(0, 116 - box.scrollTop) + 12, 20, 20);
  let scrolled = 400, room = 600;
  const lent = () => Number.parseFloat((box.lastElementChild as HTMLElement).style.marginBottom) || 0;
  Object.defineProperty(box, "clientHeight", { value: 700 });
  Object.defineProperty(box, "scrollHeight", { get: () => 700 + room + lent() });
  Object.defineProperty(box, "scrollTop", { get: () => scrolled, set: (to: number) => { scrolled = Math.max(0, Math.min(to, room + lent())); } });

  button.click();
  [scrolled, room] = [0, 0];
  resize();
  expect([box.scrollTop, lent()]).toEqual([0, 0]);
});
