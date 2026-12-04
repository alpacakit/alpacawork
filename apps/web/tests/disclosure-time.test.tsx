import { act, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { DisclosureBody, unfoldTime } from "@/components/ui/disclosure";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); Element.prototype.getAnimations = () => []; });

test("a disclosure moves a few lines in the base step and a window's height in the slow one, in proportion between", () => {
  expect(unfoldTime(40, 200, 320)).toBe(200);
  expect(unfoldTime(400, 200, 320)).toBe(260);
  expect(unfoldTime(1900, 200, 320)).toBe(320);
});

// Rows drawn only once in sight, or words measured for their cut, make the body taller after the press: the move goes
// on to that height instead of stopping short of it and jumping there once it ends.
test("unfolding, a disclosure goes on to its body's height as that height changes on the way", () => {
  let resized = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { resized = tell; } observe() {} unobserve() {} disconnect() {} });
  let height = 100;
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => height);
  // Its height moves from the press on (jsdom runs no transition).
  Element.prototype.getAnimations = function (this: Element) { return this.matches("[data-disclosure-body]") ? [{ playState: "running" } as Animation] : []; };
  const shown = (open: boolean) => <DisclosureBody open={open}><p>rows</p></DisclosureBody>;
  const view = render(shown(false));
  view.rerender(shown(true));
  const body = view.container.querySelector<HTMLElement>("[data-disclosure-body]")!;
  expect(body.style.height).toBe("100px");
  height = 260;
  act(() => resized());
  expect(body.style.height).toBe("260px");
});
