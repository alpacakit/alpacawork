import * as React from "react";
import { cn } from "@/lib/utils";

const hideCounts = new WeakMap<Element, number>();
const keptHidden = new WeakSet<Element>();
const modalStack: HTMLElement[] = [];

/**
 * Hides everything behind `surface` from assistive technologies using `aria-hidden="true"` without touching
 * `document.body.style.pointerEvents` or scroll locking. Preserves `surface`, live regions (`[aria-live]`,
 * including `[data-toaster]`), scripts, and styles, and restores only nodes that were not already hidden.
 */
function hideBehind(surface: Element): () => void {
  const body = surface.ownerDocument?.body;
  if (!body || !body.contains(surface)) return () => {};
  const keep = new Set<Element>();
  const markAncestors = (el: Element) => {
    for (let at: Element | null = el; at && at !== body; at = at.parentElement) {
      if (keep.has(at)) break;
      keep.add(at);
    }
  };
  markAncestors(surface);
  for (const live of body.querySelectorAll("[aria-live], script, style")) {
    markAncestors(live);
  }
  const hidden: Element[] = [];
  const walk = (parent: Element) => {
    for (const child of parent.children) {
      if (keep.has(child)) {
        if (child !== surface) walk(child);
        continue;
      }
      const count = (hideCounts.get(child) ?? 0) + 1;
      hideCounts.set(child, count);
      if (count === 1) {
        const current = child.getAttribute("aria-hidden");
        if (current !== null && current !== "false") {
          keptHidden.add(child);
        } else {
          child.setAttribute("aria-hidden", "true");
        }
      }
      hidden.push(child);
    }
  };
  walk(body);
  return () => {
    for (const child of hidden) {
      const next = (hideCounts.get(child) ?? 1) - 1;
      if (next <= 0) {
        hideCounts.delete(child);
        if (!keptHidden.has(child)) child.removeAttribute("aria-hidden");
        keptHidden.delete(child);
      } else {
        hideCounts.set(child, next);
      }
    }
  };
}

function attachModalSurface(surface: HTMLElement): () => void {
  const doc = surface.ownerDocument;
  const unhide = hideBehind(surface);
  modalStack.push(surface);
  let lastFocused: HTMLElement | null =
    doc.activeElement instanceof HTMLElement && surface.contains(doc.activeElement) ? doc.activeElement : null;

  const isAboveSurface = (target: Element) => {
    if (target.closest("[data-toaster]")) return true;
    const layer = target.closest('[role="dialog"], [data-slot="popover-content"]');
    return !!layer && layer !== surface && !!(surface.compareDocumentPosition(layer) & Node.DOCUMENT_POSITION_FOLLOWING);
  };

  const onFocusIn = (event: FocusEvent) => {
    if (modalStack[modalStack.length - 1] !== surface) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (surface.contains(target)) {
      lastFocused = target;
      return;
    }
    if (isAboveSurface(target)) return;
    const restore = lastFocused && surface.contains(lastFocused) ? lastFocused : surface;
    restore.focus({ preventScroll: true });
  };

  doc.addEventListener("focusin", onFocusIn, true);
  return () => {
    doc.removeEventListener("focusin", onFocusIn, true);
    const idx = modalStack.lastIndexOf(surface);
    if (idx !== -1) modalStack.splice(idx, 1);
    unhide();
  };
}

/**
 * Gives scrim-backed surfaces (`ModalSheet`, `Drawer`) modal semantics for assistive technology and focus
 * (hiding background subtrees with `aria-hidden`, setting `aria-modal="true"`, and keeping focus inside the surface)
 * without locking `document.body`, toggling `body.style.pointerEvents`, or triggering an extra render on mount.
 */
export function useModalSurface(enabled = true) {
  const active = React.useRef<{ node: HTMLElement; release: () => void } | null>(null);
  const detach = React.useCallback(() => {
    active.current?.release();
    active.current = null;
  }, []);

  const ref = React.useCallback((node: HTMLElement | null) => {
    if (!enabled) {
      detach();
      return;
    }
    if (active.current?.node === node) return;
    detach();
    if (node) active.current = { node, release: attachModalSurface(node) };
  }, [enabled, detach]);

  React.useLayoutEffect(() => {
    if (!enabled) detach();
    return detach;
  }, [enabled, detach]);

  const onFocusOutside = React.useCallback((event: Event) => {
    if (!enabled) return;
    const target = event.target;
    if (target instanceof Element && target.closest("[data-toaster]")) return;
    event.preventDefault();
  }, [enabled]);

  return enabled ? { ref, "aria-modal": true as const, onFocusOutside } : null;
}

/**
 * Shared backdrop layer that catches outside presses without toggling `document.body.style.pointerEvents`.
 * Clicking the scrim stops React synthetic propagation (so portaled surfaces mounted inside clickable rows never
 * trigger their ancestor's `onClick`) and closes the owning surface directly via `onDismiss`.
 * - With `blockScroll` (default, used by `ModalSheet` and `Drawer`), also fades in and blocks wheel/touch scrolling
 *   over the backdrop.
 * - With `blockScroll={false}` (used by press-opened `Tip`), acts as a transparent outside-press catcher so a press
 *   outside only dismisses the tip without activating elements underneath, while wheel/swipe dismissal keeps working.
 */
export function SurfaceScrim({
  slot,
  onDismiss,
  blockScroll = true,
  className,
}: {
  slot: string;
  onDismiss: () => void;
  blockScroll?: boolean;
  className?: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!blockScroll) return;
    const node = ref.current;
    if (!node) return;
    // Wheel listeners must be non-passive to stop scroll chaining over a non-scrollable fixed scrim.
    const stopWheel = (event: WheelEvent) => { event.preventDefault(); };
    node.addEventListener("wheel", stopWheel, { passive: false });
    return () => { node.removeEventListener("wheel", stopWheel); };
  }, [blockScroll]);
  return (
    <div
      ref={ref}
      data-slot={slot}
      aria-hidden="true"
      onClick={(event) => { event.stopPropagation(); onDismiss(); }}
      className={cn(
        "fixed inset-0 z-(--layer-dialog) pointer-events-auto",
        blockScroll && "animate-fade touch-none",
        className,
      )}
    />
  );
}
