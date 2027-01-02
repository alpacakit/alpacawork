import { atReadingEnd, followReading, viewTop } from "./reading-scroll";
import { keepScroll, type ScrollSource } from "./scroll-hub";

/** Keep the controls within reach when reading reaches the end. */
export const SCROLL_AWAY_END_ROOM = 24;

/**
 * Tells `measured` a layer's laid-out height now and whenever it changes, for the room kept for it under it. The height
 * is the layout's own, never rounded to whole pixels (offsetHeight): a rounded room leaves up to half a pixel between
 * the layer and what stands under it, a seam a phone's fractional pixel ratio draws as a line of screen pixels.
 * Nor is it as drawn: a layer inside something scaled for a moment (a card arriving) keeps its room. `kept` is the room
 * already kept for it, if any: the same height is not told again, since writing a room restyles all that stands under
 * it.
 */
export function watchLayerHeight(layer: HTMLElement, measured: (height: number) => void, kept?: number) {
  let last = kept;
  const tell = (height: number) => {
    // Within a layout unit (1/64px) it is the same height, however it was read.
    if (last !== undefined && Math.abs(height - last) < 0.01) return;
    last = height;
    measured(height);
  };
  // A room already kept lets the observer report the layer's first laid-out height after layout, without reading its
  // style here: reading right after a commit would lay the new content out before the frame that paints it.
  if (kept === undefined) tell(layoutHeight(layer));
  const resized = new ResizeObserver(([entry]) => tell(entry!.borderBoxSize[0]!.blockSize));
  resized.observe(layer, { box: "border-box" });
  return () => resized.disconnect();
}

/** A box's border-box height as laid out, before any transform on it or around it (as a ResizeObserver reads it). */
export function layoutHeight(box: HTMLElement) {
  const style = getComputedStyle(box), height = Number.parseFloat(style.height);
  if (!Number.isFinite(height)) return box.getBoundingClientRect().height;
  if (style.boxSizing === "border-box") return height;
  const sides = ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"] as const;
  return sides.reduce((sum, side) => sum + Number.parseFloat(style[side]), height);
}

/**
 * Puts `element` back at `y` on the screen after a press changed what is under it. The reader has not read on, so the
 * phone panel's header stays as it is, unless this leaves `area` at an end, where it comes back. It is never left under
 * a header that stands or comes back there. `from` is where `area` stood at the press.
 */
export function standAt(area: HTMLElement, element: Element, y: number, from = area.scrollTop) {
  keepScroll(area, area.scrollTop + element.getBoundingClientRect().top - y, from);
  const sheet = area.closest<HTMLElement>("[data-panel-chrome-away]");
  if (!sheet) return;
  const top = viewTop(area), max = area.scrollHeight - area.clientHeight;
  const away = sheet.dataset.panelChromeAway === "hidden" && !atReadingEnd(area.scrollTop, max, top - area.getBoundingClientRect().top, SCROLL_AWAY_END_ROOM);
  const covered = top - element.getBoundingClientRect().top;
  if (!away && covered > 0) keepScroll(area, area.scrollTop - covered);
}

type ControlRegion = ParentNode | readonly ParentNode[];

/** The bar and reader header share visibility policy; reading-scroll alone owns direction, thresholds and baselines. */
export function watchScrollAway({ source, accepts, height, bottomRoom, hidden, setHidden, controls, isProtected }: {
  source: ScrollSource;
  accepts: (element: HTMLElement) => boolean;
  height: () => number;
  bottomRoom?: () => number;
  hidden: () => boolean;
  setHidden: (hidden: boolean) => void;
  controls: () => ControlRegion | null;
  isProtected?: () => boolean;
}) {
  const regions = (): ParentNode[] => {
    const value = controls();
    return !value ? [] : Array.isArray(value) ? [...value] : [value as ParentNode];
  };
  const protectedControl = () =>
    Boolean(isProtected?.() || regions().some(region => region.querySelector('[aria-expanded="true"], :focus-visible, form')));
  const tracking = followReading({
    source,
    accepts,
    topRoom: height,
    bottomRoom,
    // Reserved space can anchor the position; report text growing while the person reads is still reading.
    // Runs in scroll-hub's read phase (before any DOM writes) so reading computed padding never forces layout,
    // while keeping scroll-anchoring order ahead of ResizeObserver intact.
    layoutSize: (list, viewportHeight) => {
      const style = getComputedStyle(list);
      // Its own foot padding changes the content box while a coordinator is resized, even if it does not scroll.
      // The header's room, instead, must survive until its following anchoring scroll has been excluded.
      return { size: [viewportHeight, Number.parseFloat(style.paddingBottom) || 0],
        room: [height(), Number.parseFloat(style.paddingTop) || 0] };
    },
    turn: way => {
      if (way === "down") {
        // Hidden controls are recalled by focus/expansion observers. Only a transition to hidden needs this check.
        if (hidden()) return;
        if (protectedControl()) tracking.reset();
        else setHidden(true);
      } else if (hidden()) setHidden(false);
    },
  });
  const reveal = () => { tracking.reset(); if (hidden()) setHidden(false); };
  const keepVisible = () => { if (protectedControl()) reveal(); };
  const guards = regions();
  const opened = new MutationObserver(keepVisible);
  for (const guard of guards) {
    opened.observe(guard, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-expanded"] });
    guard.addEventListener("focusin", keepVisible);
  }
  keepVisible();
  return {
    rebase: tracking.reset,
    reveal,
    reset: (list: HTMLElement) => { tracking.reset(list); if (hidden()) setHidden(false); },
    stop: () => {
      tracking.stop(); opened.disconnect();
      for (const guard of guards) guard.removeEventListener("focusin", keepVisible);
    },
  };
}
