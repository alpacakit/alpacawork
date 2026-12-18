import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { scrollMoreEdges, useScrollMore, watchScrollMore } from "../src/lib/scroll-more";

test("scrollMoreEdges marks only the edges with more than 1px beyond the viewport", () => {
  expect(scrollMoreEdges(0, 400, 400)).toBeUndefined();
  expect(scrollMoreEdges(0, 400, 401)).toBeUndefined();
  expect(scrollMoreEdges(0, 400, 600)).toBe("end");
  expect(scrollMoreEdges(1, 400, 600)).toBe("end");
  expect(scrollMoreEdges(2, 400, 600)).toBe("start end");
  expect(scrollMoreEdges(199, 400, 600)).toBe("start");
  expect(scrollMoreEdges(200, 400, 600)).toBe("start");
});

test("scroll edges are available before the first size notification", () => {
  // Contract inputs, not a jsdom layout measurement: the size observer has not delivered anything yet.
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const box = document.createElement("div");
  Object.defineProperties(box, { scrollWidth: { value: 240 }, clientWidth: { value: 120 } });
  const hook = renderHook(() => useScrollMore(box));
  try { expect(hook.result.current).toBe("end"); }
  finally { hook.unmount(); vi.unstubAllGlobals(); }
});

test("watchScrollMore updates target data-more along the vertical axis without extra state", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const frame = document.createElement("div");
  const scroller = document.createElement("div");
  frame.append(scroller);

  let top = 0;
  let total = 500;
  Object.defineProperties(scroller, {
    scrollTop: { get: () => top, set: (v: number) => { top = v; }, configurable: true },
    clientHeight: { value: 200, configurable: true },
    scrollHeight: { get: () => total, configurable: true },
  });

  const stop = watchScrollMore(scroller, frame, "y");
  try {
    expect(frame.getAttribute("data-more")).toBe("end");
    top = 120;
    scroller.dispatchEvent(new Event("scroll"));
    expect(frame.getAttribute("data-more")).toBe("start end");
    top = 300;
    scroller.dispatchEvent(new Event("scroll"));
    expect(frame.getAttribute("data-more")).toBe("start");
    top = 0;
    total = 200;
    scroller.dispatchEvent(new Event("scroll"));
    expect(frame.hasAttribute("data-more")).toBe(false);
  } finally {
    stop();
    vi.unstubAllGlobals();
  }
});
