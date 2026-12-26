import { expect, test, vi } from "vitest";
import { listenSheetPress, pullsFrom } from "../src/lib/sheet-press";

/** A sheet, a thread in it, and a message in the thread, every part panning by finger. */
function sheet() {
  document.body.innerHTML = `<div id="sheet" style="touch-action: auto"><ol id="thread" style="touch-action: auto"><li id="row" style="touch-action: auto">words</li></ol></div>`;
  return { sheet: document.getElementById("sheet")!, thread: document.getElementById("thread")!, row: document.getElementById("row")! };
}
const touch = { pointerType: "touch" } as PointerEvent;

test("a finger at the top of what a sheet shows pulls it, but not while that part is still reading in what comes above it", () => {
  const { sheet: surface, thread, row } = sheet();
  expect(pullsFrom(touch, row, surface)).toBe(true);
  // Something only being read (a task's history, a placeholder) is no reason to hold the sheet.
  thread.setAttribute("aria-busy", "true");
  expect(pullsFrom(touch, row, surface)).toBe(true);
  thread.setAttribute("data-reading-above", "");
  expect(pullsFrom(touch, row, surface)).toBe(false);
});

test("the click a sheet's drag ends in presses nothing, and the next press clicks even before any timer has run", () => {
  vi.useFakeTimers();
  document.body.innerHTML = `<div id="sheet"><button>row</button></div>`;
  const surface = document.getElementById("sheet")!, button = surface.querySelector("button")!;
  surface.setPointerCapture = () => {};
  surface.hasPointerCapture = () => false;
  const stop = listenSheetPress(surface, () => ({ pull: false, take: () => ({ follow: () => {}, release: () => {} }) }));
  const pointer = (type: string, y: number) => {
    const event = new Event(type, { bubbles: true });
    Object.assign(event, { pointerId: 1, clientX: 0, clientY: y, isPrimary: true, button: 0 });
    button.dispatchEvent(event);
  };
  const click = () => button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  const clicked = vi.fn();
  button.addEventListener("click", clicked);
  const drag = () => { pointer("pointerdown", 0); pointer("pointermove", 100); pointer("pointerup", 100); };
  try {
    // A finger's drag makes no click of its own: what follows is the next press's.
    drag();
    pointer("pointerdown", 100); pointer("pointerup", 100);
    click();
    expect(clicked).toHaveBeenCalledOnce();
    // A mouse's drag does.
    drag();
    click();
    expect(clicked).toHaveBeenCalledOnce();
  } finally { stop(); vi.useRealTimers(); }
});
