import { afterEach, expect, test } from "vitest";
import { followKeyboard } from "../src/state/keyboard-up";

/** A phone's window: its layout viewport (innerWidth, innerHeight) and the visual viewport the keyboard and a pinch shrink. */
function phone(width: number, height: number) {
  const viewport = Object.assign(new EventTarget(), { height, scale: 1 });
  const view = Object.assign(new EventTarget(), { innerWidth: width, innerHeight: height, visualViewport: viewport, document }) as unknown as Window & { innerWidth: number; innerHeight: number };
  const resize = (next: { width?: number; layout?: number; seen?: number; scale?: number }) => {
    view.innerWidth = next.width ?? view.innerWidth;
    view.innerHeight = next.layout ?? view.innerHeight;
    viewport.height = next.seen ?? viewport.height;
    viewport.scale = next.scale ?? viewport.scale;
    viewport.dispatchEvent(new Event("resize"));
  };
  return { view, resize };
}
const up = () => document.documentElement.hasAttribute("data-keyboard-up");

/** A field written in, as a keyboard comes up for. */
function write() {
  const field = document.body.appendChild(document.createElement("textarea"));
  field.focus();
  return field;
}

let stop = () => {};
afterEach(() => { stop(); document.body.replaceChildren(); });

test("a keyboard covering the page (Safari) or shrinking it (Android) is up; the browser's bars and a pinch are not", () => {
  const { view, resize } = phone(393, 760);
  stop = followKeyboard(view);
  write();
  resize({ seen: 680 });
  expect(up()).toBe(false);
  resize({ seen: 420 });
  expect(up()).toBe(true);
  resize({ seen: 760 });
  expect(up()).toBe(false);
  resize({ layout: 430, seen: 430 });
  expect(up()).toBe(true);
  resize({ layout: 760, seen: 760 });
  resize({ seen: 304, scale: 2.5 });
  expect(up()).toBe(false);
});

test("a window made lower with nothing written in is not a keyboard, and leaving the field takes the mark away", () => {
  const { view, resize } = phone(1280, 900);
  stop = followKeyboard(view);
  resize({ layout: 600, seen: 600 });
  expect(up()).toBe(false);
  const field = write();
  expect(up()).toBe(true);
  field.blur();
  expect(up()).toBe(false);
});

test("a turn of the phone measures the new width afresh, and leaving takes the mark away", () => {
  const { view, resize } = phone(393, 760);
  stop = followKeyboard(view);
  write();
  resize({ width: 852, layout: 360, seen: 360 });
  expect(up()).toBe(false);
  stop();
  resize({ width: 393, layout: 760, seen: 300 });
  expect(up()).toBe(false);
});
