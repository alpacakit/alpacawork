import { afterEach, expect, test, vi } from "vitest";
import { guardPinchZoom } from "../src/lib/pinch-zoom";

const viewport = Object.assign(new EventTarget(), { scale: 1 });
Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
const zoom = (scale: number) => { viewport.scale = scale; viewport.dispatchEvent(new Event("resize")); };

let unguard = () => {};
afterEach(() => { unguard(); zoom(1); document.body.replaceChildren(); });

/** Which of the events reach a listener on an element under the guard. */
function reaching(events: Event[]) {
  const area = document.body.appendChild(document.createElement("div"));
  const seen: string[] = [];
  for (const type of new Set(events.map(event => event.type))) area.addEventListener(type, (event) => seen.push(name(event)));
  for (const event of events) area.dispatchEvent(event);
  return seen;
}
const pointer = (type: string, pointerType: string) => Object.assign(new MouseEvent(type, { bubbles: true }), { pointerType });
const name = (event: Event) => "pointerType" in event ? `${event.type}:${event.pointerType as string}` : event.type;
const all = () => [
  new Event("touchstart", { bubbles: true }), new Event("touchmove", { bubbles: true }), new Event("touchend", { bubbles: true }),
  new Event("gesturestart", { bubbles: true }), new Event("gesturechange", { bubbles: true }), new Event("wheel", { bubbles: true }),
  pointer("pointerdown", "touch"), pointer("pointermove", "touch"), pointer("pointerup", "touch"), pointer("pointercancel", "touch"),
  pointer("pointermove", "mouse"), pointer("contextmenu", "touch"), pointer("contextmenu", "mouse"), new MouseEvent("click", { bubbles: true }),
];

test("pinch-zoomed, the app's gestures start nowhere, while presses, lifts, a mouse and a tap still arrive", () => {
  unguard = guardPinchZoom(window);
  zoom(2.5);
  expect(document.body.hasAttribute("data-pinch-zoomed")).toBe(true);
  expect(reaching(all())).toEqual(["touchend", "pointerdown:touch", "pointerup:touch", "pointercancel:touch",
    "pointermove:mouse", "contextmenu:mouse", "click"]);
});

test("back at normal scale the gestures are the app's again, and a lifted guard leaves nothing behind", () => {
  unguard = guardPinchZoom(window);
  zoom(2.5);
  zoom(1);
  expect(document.body.hasAttribute("data-pinch-zoomed")).toBe(false);
  expect(reaching(all())).toHaveLength(all().length);
  zoom(2.5);
  unguard();
  expect(document.body.hasAttribute("data-pinch-zoomed")).toBe(false);
  expect(reaching(all())).toHaveLength(all().length);
});

test("a zoom too slight to see is no zoom: the gestures stay the app's until the page is visibly zoomed", () => {
  unguard = guardPinchZoom(window);
  zoom(1.05);
  expect(document.body.hasAttribute("data-pinch-zoomed")).toBe(false);
  expect(reaching(all())).toHaveLength(all().length);
  zoom(1.2);
  expect(document.body.hasAttribute("data-pinch-zoomed")).toBe(true);
  expect(reaching(all())).not.toContain("pointermove:touch");
});

test("registers no capture gesture listeners at normal scale, detaches them when zoom returns, and preserves handle drags started before zoom", () => {
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  const captureOf = (calls: readonly (readonly unknown[])[]) =>
    calls.filter(([, , options]) => options === true || (typeof options === "object" && options !== null && (options as AddEventListenerOptions).capture === true))
      .map(([type]) => String(type));
  unguard = guardPinchZoom(window);
  // Only pointerdown/pointerup/pointercancel are registered at 1x to track handle press ownership; hot gesture listeners stay off.
  expect(captureOf(add.mock.calls).sort()).toEqual(["pointercancel", "pointerdown", "pointerup"]);
  const handle = document.createElement("div");
  handle.setAttribute("data-sheet-handle", "");
  document.body.append(handle);
  let moved = 0;
  handle.addEventListener("pointermove", () => { moved++; });
  // Start dragging the handle at 1x scale, then pinch-zoom mid-drag: the handle's pointer must keep moving.
  handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 7, pointerType: "touch" }));
  add.mockClear();
  zoom(2.5);
  const attached = captureOf(add.mock.calls).sort();
  expect(attached).toContain("pointermove");
  expect(attached).toContain("wheel");
  handle.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 7, pointerType: "touch" }));
  expect(moved).toBe(1);
  handle.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 7, pointerType: "touch" }));
  zoom(1);
  expect(captureOf(remove.mock.calls).sort()).toEqual(attached);
  handle.remove();
  vi.restoreAllMocks();
});
