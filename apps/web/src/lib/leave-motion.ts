import { createElement, useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { departedCopy, duration, easing } from "./motion";
import { leaveSheet } from "./sheet-motion";

export type LeavingSurface = "dialog" | "dialog-scrim" | "drawer" | "drawer-scrim" | "popover" | "viewer";

/** The surfaces attached in the commit under way: one taking another's place swaps at once. */
const arrived = new Set<LeavingSurface>();

/**
 * A surface goes the way it came: where its picture moves as it fades, for each arrival it can be drawn with
 * (styles/motion.css). One drawn with none of these came without motion and goes without it.
 */
const WAY_BACK: Record<string, string | undefined> = {
  "motion-fade": "none",
  "motion-rise": "0 var(--motion-shift)",
  "motion-drop": "0 calc(-1 * var(--motion-shift))",
  "motion-drawer": "calc(-1 * var(--motion-shift-far)) 0",
  "motion-drawer-end": "var(--motion-shift-far) 0",
};

/** The picture is no surface: nothing that looks for the open one finds it. */
function unname(copy: HTMLElement) {
  for (const each of [copy, ...copy.querySelectorAll("[role]")]) each.removeAttribute("role");
  copy.removeAttribute("aria-modal");
}

/**
 * A surface the person closes goes with a short motion. The live one goes at once, so nothing waits for it and no
 * press is taken, and a still picture of it fades out where it stood (as a sheet sinks, lib/sheet-motion.ts).
 * The surface takes `ref` and renders `departure` as its first child: that child leaving is the surface leaving,
 * while a ref is also passed again on an ordinary render, and not every library hands a ref's cleanup on.
 */
export function useLeaveMotion(kind: LeavingSurface) {
  const seen = useRef<Seen | null>(null);
  const ref = useCallback((node: HTMLElement | null) => {
    if (node && seen.current?.surface !== node) seen.current = watch(node);
  }, []);
  // The same element from render to render, so the surface drawing again does not draw it again.
  const departure = useMemo(() => createElement(Departure, { kind, seen }), [kind]);
  return { ref, departure };
}

/** What is noted of a surface while it stands, so that nothing is read from styles or layout as it goes. */
type Seen = { surface: HTMLElement; arrival: string; scrolled: Map<Element, number> };

function watch(surface: HTMLElement): Seen {
  const seen: Seen = { surface, arrival: "", scrolled: new Map() };
  surface.addEventListener("animationstart", event => {
    if (event.target === surface) seen.arrival = (event as AnimationEvent).animationName;
  });
  surface.addEventListener("scroll", event => {
    if (event.target instanceof Element) seen.scrolled.set(event.target, event.target.scrollTop);
  }, { capture: true, passive: true });
  return seen;
}

function Departure({ kind, seen }: { kind: LeavingSurface; seen: RefObject<Seen | null> }) {
  useLayoutEffect(() => {
    arrived.add(kind);
    queueMicrotask(() => arrived.delete(kind));
    return () => { if (seen.current) leave(seen.current, kind); };
  }, [kind, seen]);
  return null;
}

function leave({ surface, arrival, scrolled }: Seen, kind: LeavingSurface) {
  // A popover is placed by the box round it: the picture is taken with that box.
  const box = surface.closest<HTMLElement>("[data-radix-popper-content-wrapper]") ?? surface;
  if (!box.isConnected || box.ownerDocument !== document || typeof box.animate !== "function" || document.hidden) return;
  // What plays or is framed inside is not in a still picture: such a surface goes at once.
  if (surface.querySelector("iframe, video, audio")) return;
  if (arrival === "motion-sheet") return leaveSheet(surface, undefined, unname);
  const way = WAY_BACK[arrival];
  if (way === undefined) return;
  const { copy, place, remove } = departedCopy(box, scrolled);
  unname(copy);
  queueMicrotask(() => {
    // Still on the page (effects run twice in development), or another of its kind stands in its place.
    if (surface.isConnected || arrived.has(kind)) return;
    place();
    const motion = copy.animate([{ opacity: 0, translate: way }],
      { duration: duration("fast"), easing: easing("in"), fill: "forwards" });
    void motion.finished.then(remove, remove);
  });
}
