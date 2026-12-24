import { afterEach, expect, test, vi } from "vitest";
import { measureScrollGutter } from "../src/lib/scroll-gutter";

afterEach(() => {
  document.documentElement.style.removeProperty("--thin-gutter");
  document.body.replaceChildren();
});

test("a part that keeps no room for a bar leaves the page's thin bar width standing", () => {
  const part = (gutter: "stable" | "auto", bar: number) => {
    const box = document.body.appendChild(document.createElement("div"));
    Object.defineProperties(box, { offsetWidth: { value: 300 }, clientWidth: { value: 300 - bar } });
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(element => element === box
      ? { scrollbarGutter: gutter, scrollbarWidth: "thin" } as CSSStyleDeclaration : real(element));
    return box;
  };
  measureScrollGutter(part("stable", 10))?.();
  const padded = part("auto", 0);
  padded.style.setProperty("--scroll-gutter", "10px");
  measureScrollGutter(padded)?.();

  expect(document.documentElement.style.getPropertyValue("--thin-gutter")).toBe("10px");
  expect(padded.style.getPropertyValue("--scroll-gutter")).toBe("");
});
