import * as React from "react";
import { hideOthers } from "aria-hidden";
import { DismissableLayer, FocusScope, useComposedRefs } from "radix-ui/internal";
import { cn } from "@/lib/utils";

/** Stops Radix `DismissableLayer` from closing a modal surface when focus moves onto a toast or outside the surface. */
export function keepFocusInSurface(event: Event) {
  const target = event.target;
  if (target instanceof Element && target.closest("[data-toaster]")) return;
  event.preventDefault();
}

/**
 * Gives scrim-backed surfaces (`ModalSheet`, `Drawer`) modal semantics for assistive technology (`hideOthers` from
 * `aria-hidden`) and focus containment (Radix `FocusScope` with looping and stack-based pausing when another surface
 * opens above it) without locking `document.body` or toggling `body.style.pointerEvents`.
 *
 * Renders its own wrapper element (rather than `asChild`) so this outer `FocusScope`'s `autoFocusOnMount` /
 * `autoFocusOnUnmount` events never collide with the inner non-modal `FocusScope` inside `DialogPrimitive.Content`.
 * Callers set `aria-modal="true"` on the `role="dialog"` element and pass `preventAutoFocus` to the inner
 * `DialogPrimitive.Content` so this outer `FocusScope` owns mount/unmount autofocus and records the initially focused
 * element as its trap restore target.
 */
export function ModalSurface({
  enabled = true,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onFocus,
  children,
}: {
  enabled?: boolean;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onFocus?: React.FocusEventHandler<HTMLDivElement>;
  children: React.ReactElement;
}) {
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
    if (node) active.current = { node, release: hideOthers(node) };
  }, [enabled, detach]);

  React.useLayoutEffect(() => {
    if (!enabled) detach();
    return detach;
  }, [enabled, detach]);

  if (!enabled) return children;
  return (
    <FocusScope.FocusScope
      ref={ref}
      trapped
      loop
      className="outline-none"
      onFocus={onFocus}
      onMountAutoFocus={onOpenAutoFocus}
      onUnmountAutoFocus={onCloseAutoFocus}
    >
      {children}
    </FocusScope.FocusScope>
  );
}

/**
 * Shared backdrop layer that catches outside pointer events without toggling `document.body.style.pointerEvents`.
 * Dismissal itself is owned solely by Radix `DismissableLayer` on the surface content; this scrim keeps clicks from
 * reaching elements underneath and stops React synthetic propagation into portaled ancestors (such as clickable rows).
 * - With `blockScroll` (default, used by `ModalSheet` and `Drawer`), also fades in and blocks wheel/touch scrolling
 *   over the backdrop.
 * - With `blockScroll={false}` (used by press-opened `Tip`), acts as a transparent outside-press catcher while letting
 *   wheel/swipe dismissal continue to work.
 */
export function SurfaceScrim({
  slot,
  blockScroll = true,
  className,
}: {
  slot: string;
  blockScroll?: boolean;
  className?: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const dismissableSurface = DismissableLayer.useDismissableLayerSurface();
  const composedRef = useComposedRefs(ref, dismissableSurface);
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
      ref={composedRef}
      data-slot={slot}
      aria-hidden="true"
      onClick={(event) => { event.stopPropagation(); }}
      className={cn(
        "fixed inset-0 z-(--layer-dialog) pointer-events-auto",
        blockScroll && "animate-fade touch-none",
        className,
      )}
    />
  );
}
