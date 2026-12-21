import { useEffect, type RefObject } from "react";

const PRESS_SURFACE = [
  "[data-inbox-mode-bar] [data-seg]:not(:disabled)",
  "[data-inbox-header-status] [data-limits-trigger]:not(:disabled)",
  "[data-inbox-task-list] li[data-row]",
].join(", ");

/** Touch browsers may defer :active until the tap ends. Paint the held control without taking over its gesture. */
export function usePhoneTouchPress(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const page = root.current;
    if (!page) return;
    const listeners = new AbortController();
    const options = { capture: true, passive: true, signal: listeners.signal };
    let pressed: { element: HTMLElement; pointer: number } | null = null;
    const clear = () => {
      pressed?.element.removeAttribute("data-touch-press");
      pressed = null;
    };
    const start = (event: PointerEvent) => {
      if (event.pointerType !== "touch" || !event.isPrimary || !(event.target instanceof Element)) return;
      clear();
      const element = event.target.closest<HTMLElement>(PRESS_SURFACE);
      if (!element) return;
      element.dataset.touchPress = "";
      pressed = { element, pointer: event.pointerId };
    };
    const end = (event: PointerEvent) => {
      if (event.pointerId === pressed?.pointer) clear();
    };
    page.addEventListener("pointerdown", start, options);
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
      page.ownerDocument.addEventListener(name, end, options);
    }
    return () => { listeners.abort(); clear(); };
  }, [root]);
}
