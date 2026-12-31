import { useLayoutEffect, useRef } from "react";
import { isComposingKey } from "@/components/ui/composing";
import { markKeyboardInput } from "@/state/input-mode";

/**
 * Escape has one listener; open surfaces only register their close action, and a key closes the top one.
 */
export const ESCAPE_LAYER = {
  // A toast the focus is in (components/ui/toaster.tsx): the person is there, over whatever is open.
  toast: 110,
  image: 100,
  input: 90,
  popup: 80,
  dialog: 80,
  face: 70,
  // Under task cards and dialogs, as it is drawn (--layer-coordinator).
  coordinator: 65,
} as const;

type Layer = { priority: number; order: number; close: (event: KeyboardEvent) => boolean | void };
const layers = new Map<symbol, Layer>();
// Of surfaces at one priority, the one opened last is over the others: it closes first.
let opened = 0;

export function useEscapeLayer(open: boolean, priority: number, close: (event: KeyboardEvent) => boolean | void) {
  const latest = useRef(close);
  latest.current = close;
  // Register and release with the DOM commit: a card is already reachable by
  // keyboard before passive effects run, and Esc must see the same top surface.
  useLayoutEffect(() => {
    if (!open) return;
    const key = Symbol("escape layer");
    layers.set(key, { priority, order: ++opened, close: (event) => latest.current(event) });
    return () => { layers.delete(key); };
  }, [open, priority]);
}

/** Whether a surface over `priority` is open now (Esc, or a press outside, would close that one first). */
export function escapeLayerOver(priority: number) {
  for (const layer of layers.values()) if (layer.priority > priority) return true;
  return false;
}

/** Whether a popup, a sheet of its own or a dialog lies over the page. */
export function windowOver() {
  for (const layer of layers.values()) if (layer.priority > ESCAPE_LAYER.face && layer.priority <= ESCAPE_LAYER.popup) return true;
  return false;
}

/** Whether the app itself is out of reach under a page over it (How to use): what the app hears on the whole document or window (a key, a dropped file) does nothing. */
export const appCovered = () => !!document.getElementById("main")?.hasAttribute("inert");

function closeTopEscape(event: KeyboardEvent): boolean {
  const ordered = [...layers.values()].sort((a, b) => b.priority - a.priority || b.order - a.order);
  for (const layer of ordered) if (layer.close(event) !== false) return true;
  return false;
}

// The only Escape listener. It works for the whole screen and for a surface tested on its own, without a second Radix or
// component key handler.
if (typeof document !== "undefined") document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  if (isComposingKey(event)) { event.stopImmediatePropagation(); return; }
  if (closeTopEscape(event)) {
    markKeyboardInput();
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);
