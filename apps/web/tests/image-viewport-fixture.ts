import { vi } from "vitest";

/** Put observed images in view in jsdom, without changing visibility for other elements. */
export function showObservedImages() {
  vi.stubGlobal("IntersectionObserver", class extends IntersectionObserver {
    constructor(private notify: IntersectionObserverCallback) { super(notify); }

    override observe(target: Element) {
      if (!(target instanceof HTMLImageElement)) return;
      const rect = target.getBoundingClientRect();
      this.notify([{
        target,
        time: performance.now(),
        boundingClientRect: rect,
        intersectionRect: rect,
        intersectionRatio: 1,
        isIntersecting: true,
        rootBounds: null,
      }], this);
    }
  });
}
