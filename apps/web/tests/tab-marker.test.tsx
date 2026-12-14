import { afterEach, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TabMarker } from "../src/components/ui/tabs";
import { flushFrame } from "../src/lib/scroll-hub";

const original = globalThis.ResizeObserver;
afterEach(() => { globalThis.ResizeObserver = original; });

function setBox(el: HTMLElement, box: { left: number; top: number; width: number; height: number }) {
  for (const [key, value] of [
    ["offsetLeft", box.left],
    ["offsetTop", box.top],
    ["offsetWidth", box.width],
    ["offsetHeight", box.height],
  ] as const) {
    Object.defineProperty(el, key, { configurable: true, value });
  }
}

test("the chosen tab's ground follows the tab when it only grows taller (a phone's larger tabs)", async () => {
  let resized: (() => void) | null = null;
  globalThis.ResizeObserver = class { constructor(done: () => void) { resized = done; } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<div><TabMarker current='[aria-current="true"]' /><button type="button" aria-current="true">a</button></div>));
  const tab = host.querySelector("button")!, marker = host.querySelector<HTMLElement>("[data-tab-marker]")!;
  setBox(tab, { left: 0, top: 0, width: 60, height: 28 });
  await act(async () => { resized!(); flushFrame(); });
  expect(marker.style.height).toBe("28px");
  setBox(tab, { left: 0, top: 0, width: 60, height: 40 });
  await act(async () => { resized!(); flushFrame(); });
  expect(marker.style.height).toBe("40px");
  await act(async () => root.unmount());
  host.remove();
});

test("switching the chosen tab moves the ground to the new tab and glides from the previous tab", async () => {
  let resized: (() => void) | null = null;
  globalThis.ResizeObserver = class { constructor(done: () => void) { resized = done; } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const renderTabs = (active: "a" | "b") => (
    <div>
      <TabMarker current='[aria-selected="true"]' />
      <button type="button" data-tab="a" aria-selected={active === "a" ? "true" : "false"}>History</button>
      <button type="button" data-tab="b" aria-selected={active === "b" ? "true" : "false"}>Context</button>
    </div>
  );
  await act(async () => root.render(renderTabs("a")));
  const tabA = host.querySelector<HTMLElement>('[data-tab="a"]')!;
  const tabB = host.querySelector<HTMLElement>('[data-tab="b"]')!;
  const marker = host.querySelector<HTMLElement>("[data-tab-marker]")!;
  setBox(tabA, { left: 4, top: 0, width: 80, height: 28 });
  setBox(tabB, { left: 92, top: 0, width: 100, height: 28 });
  const animate = vi.fn<HTMLElement["animate"]>(() => ({ playState: "running", cancel: vi.fn() }) as unknown as Animation);
  marker.animate = animate;

  await act(async () => { resized!(); flushFrame(); });
  expect(marker.hidden).toBe(false);
  expect(marker.style.width).toBe("80px");
  expect(marker.style.transform).toBe("translate(4px, 0px)");
  expect(animate).not.toHaveBeenCalled();

  await act(async () => root.render(renderTabs("b")));
  await act(async () => { flushFrame(); });
  expect(marker.style.width).toBe("100px");
  expect(marker.style.transform).toBe("translate(92px, 0px)");
  expect(animate).toHaveBeenCalledTimes(1);
  expect(animate.mock.calls[0]?.[0]).toEqual([
    { transform: "translate(4px, 0px) scaleX(0.8)" },
    { transform: "translate(92px, 0px)" },
  ]);

  await act(async () => root.unmount());
  host.remove();
});

test("the chosen tab's ground appears and resizes immediately on ResizeObserver without waiting for another animation frame", async () => {
  let resized: (() => void) | null = null;
  globalThis.ResizeObserver = class { constructor(done: () => void) { resized = done; } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <div>
      <TabMarker current='[aria-selected="true"]' />
      <button type="button" aria-selected="true">History</button>
    </div>,
  ));
  const tab = host.querySelector("button")!;
  const marker = host.querySelector<HTMLElement>("[data-tab-marker]")!;
  setBox(tab, { left: 8, top: 2, width: 72, height: 28 });

  // No flushFrame(): ResizeObserver fires after layout and after rAF, so the ground must already be visible in this frame.
  await act(async () => { resized!(); });
  expect(marker.hidden).toBe(false);
  expect(marker.style.width).toBe("72px");
  expect(marker.style.height).toBe("28px");
  expect(marker.style.transform).toBe("translate(8px, 2px)");

  // Subsequent layout resize also updates in place without deferring a frame.
  setBox(tab, { left: 12, top: 2, width: 96, height: 32 });
  await act(async () => { resized!(); });
  expect(marker.hidden).toBe(false);
  expect(marker.style.width).toBe("96px");
  expect(marker.style.height).toBe("32px");
  expect(marker.style.transform).toBe("translate(12px, 2px)");

  await act(async () => root.unmount());
  host.remove();
});
