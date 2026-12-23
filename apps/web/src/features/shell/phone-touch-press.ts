import { useEffect, type RefObject } from "react";
import { SLOP_PX } from "@/lib/long-press";

const PRESS_SURFACE = [
  "[data-inbox-mode-bar] [data-seg]:not(:disabled)",
  "[data-inbox-header-status] [data-limits-trigger]:not(:disabled)",
  "[data-inbox-list] li[data-row]",
].join(", ");

/** Touch browsers may defer :active until the tap ends. Paint the held control without taking over its gesture. */
export function usePhoneTouchPress(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const page = root.current;
    if (!page) return;
    const listeners = new AbortController();
    const options = { capture: true, passive: true, signal: listeners.signal };
    let pressed: { element: HTMLElement; pointer: number; x: number; y: number } | null = null;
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
      pressed = { element, pointer: event.pointerId, x: event.clientX, y: event.clientY };
    };
    const end = (event: PointerEvent) => {
      if (event.pointerId === pressed?.pointer) clear();
    };
    // A finger that has travelled is dragging (a pull to refresh, a sideways swipe), not pressing. Where the page takes
    // the drag itself the browser cancels no pointer, so the travel is what says so.
    const move = (event: PointerEvent) => {
      if (pressed && event.pointerId === pressed.pointer && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > SLOP_PX) clear();
    };
    page.addEventListener("pointerdown", start, options);
    page.ownerDocument.addEventListener("pointermove", move, options);
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
      page.ownerDocument.addEventListener(name, end, options);
    }
    return () => { listeners.abort(); clear(); };
  }, [root]);
}
