import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { arise, drawnShape, duration, reshape, rise, surfaceShape, sink, type Shape } from "@/lib/motion";
import { pinchZoomed } from "@/lib/pinch-zoom";
import { useCurrentReader } from "@/state/view-store";
import { leastHeight } from "./foot";

export const BETWEEN = 8;
/**
 * How much of the screen's foot the coordinator stands over, published on the page for what keeps room there: all of it,
 * its open conversation included (--coordinator-dock, a task's report), and what always stands there, the input and the
 * row over it (--coordinator-foot, the list).
 */
const FOOT_LENGTHS = ["--coordinator-dock", "--coordinator-foot"];
const VIEWPORT_FOOT = "--coordinator-viewport-foot";

/**
 * What stands at the foot as the coordinator's input, of the two that take each other's place reshaped: its one line,
 * or its input brought up (the input's frame). The conversation is a surface of its own over it (`arise`, `sink`).
 */
function footSurface(card: HTMLElement | null): { kind: "line" | "input"; element: HTMLElement } | null {
  const element = card?.querySelector<HTMLElement>("[data-coordinator-capsule], [data-composer-frame]");
  return element ? { kind: element.hasAttribute("data-coordinator-capsule") ? "line" : "input", element } : null;
}

/** Publishing an unchanged custom property still needlessly touches its inline declaration. */
function setLength(style: CSSStyleDeclaration, name: string, value: number) {
  const px = `${value}px`;
  if (style.getPropertyValue(name) !== px) style.setProperty(name, px);
}

/** An element's left edge and width in the window before any reshape transforms are applied. */
function laidOutAcross(element: HTMLElement) {
  let left = 0;
  for (let at: HTMLElement | null = element; at; at = at.offsetParent as HTMLElement | null) left += at.offsetLeft;
  return { left, width: element.offsetWidth };
}

/** Placement mode: "flow" renders inside LeftColumn's CSS grid; "viewport" docks fixed surfaces to a phone viewport. */
export type PlacementMode = "flow" | "viewport";

/**
 * Single placement owner for the coordinator surfaces:
 * - "flow" (desktop column): CSS Grid in LeftColumn owns geometry; JS handles transitions (`arise`, `sink`, `reshape`)
 *   and measures the folded row, whose height the list keeps room for (`surfaces.room`).
 * - "viewport" (phone): fixed surfaces docked to the viewport, measured by ResizeObserver and published via `--coordinator-*`.
 */
export function useFramePlacement({ mode, surfaces, open, expanded, ceiling }: {
  mode: PlacementMode;
  surfaces: { card: RefObject<HTMLDivElement | null>; panel: RefObject<HTMLDivElement | null>; entrance: RefObject<HTMLDivElement | null>;
    room?: RefObject<HTMLDivElement | null> };
  open: boolean; expanded: boolean; ceiling: number;
}) {
  const { card, panel, entrance, room } = surfaces;
  // The selected task or automation (phone only: changing it can change the foot's controls or ground).
  const selectedTask = useCurrentReader(reader => mode === "flow" ? null : reader.task ?? (reader.automation ? `automation:${reader.automation.id}` : null));
  const cappedEditor = useRef<HTMLElement | null>(null);
  // The sheet keeps the room taken by the input separately from the portion of the viewport covered beneath it.
  const [footSize, setFootSize] = useState(() => ({ below: BETWEEN, offset: 0, room: innerHeight }));
  // Folded, the conversation sinks away (`sink`) before it is taken away; opened again meanwhile, it stays and rises.
  const [shown, setShown] = useState(expanded);
  if (expanded && !shown) setShown(true);
  // The line and input take each other's place from the last rendered shape (or, taken away while it still reshaped,
  // from what it was drawn as as it went), keeping the edge it stands by, the row over it riding on its top. The
  // conversation rises separately.
  const shape = useRef<{ kind: string; element: HTMLElement; shape: Shape | null } | null>(null);
  useLayoutEffect(() => {
    const now = footSurface(card.current), was = shape.current;
    if (now && was && now.kind !== was.kind) {
      const from = drawnShape(was.element) ?? was.shape;
      if (from) reshape(now.element, from, { anchor: "bottom",
        riders: [entrance.current?.querySelector("[data-coordinator-fold-row]") ?? null] });
    }
    if (mode !== "flow") return;
    if (!now) { shape.current = null; return; }
    // Defer flow-mode shape capture to the next animation frame so initial mount never forces a synchronous layout.
    const entry: { kind: string; element: HTMLElement; shape: Shape | null } = { ...now, shape: null };
    shape.current = entry;
    const frame = requestAnimationFrame(() => {
      if (shape.current === entry && entry.element.isConnected) entry.shape = surfaceShape(entry.element);
    });
    return () => cancelAnimationFrame(frame);
  }, [mode, open, expanded]);
  useLayoutEffect(() => {
    if (expanded) { arise(panel.current); return; }
    if (!shown) return;
    // Phone sheets depart with the same inert copy as the task sheet.
    if (mode === "viewport") { setShown(false); return; }
    // Not cancelled here: opened again on the way, `arise` takes it over from where it is drawn (a cancelled sink never
    // takes the conversation away).
    const move = sink(panel.current);
    if (!move) { setShown(false); return; }
    void move.finished.then(() => setShown(false), () => {});
  }, [expanded, mode]);

  // Flow mode: the room under the list is as tall as the folded row stands (a way back on a line of its own makes it
  // two, useRowWords). Hidden by the open conversation the row measures nothing and the room stays, as on a phone, so
  // opening moves nothing under it.
  useEffect(() => {
    const row = entrance.current?.querySelector<HTMLElement>("[data-coordinator-fold-row]"), under = room?.current;
    if (!row || !under) return;
    const observer = new ResizeObserver(([entry]) => {
      const height = entry?.borderBoxSize[0]?.blockSize;
      if (height) setLength(under.style, "--layout-fold-row-h", height);
    });
    observer.observe(row, { box: "border-box" });
    return () => { observer.disconnect(); under.style.removeProperty("--layout-fold-row-h"); };
  }, [entrance, room]);

  // Viewport mode (phone): one owner measures the fixed surfaces and publishes all geometry derived from them.
  const placementFrame = useRef<number | null>(null);
  const placeViewport = useEffectEvent(() => {
    const element = card.current, root = document.documentElement.style;
    if (!element) {
      cappedEditor.current?.style.removeProperty("--coordinator-editor-room");
      cappedEditor.current = null;
      for (const name of FOOT_LENGTHS) root.removeProperty(name);
      for (const name of ["--coordinator-input-top", "--coordinator-left", "--coordinator-width"]) entrance.current?.style.removeProperty(name);
      panel.current?.style.removeProperty("--coordinator-panel-room");
      shape.current = null;
      return;
    }
    // Read the shared headroom rule from surfaces.css (--coordinator-head-room). Viewport mode still measures
    // max-height and editor room in JS because the phone composer floats over the screen and must fit inside
    // visualViewport and the auto-hiding bar ceiling when a virtual keyboard opens.
    const head = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--coordinator-head-room")) || 0;
    // The entrance keeps the same measured room while hidden by the open conversation. Opening it therefore
    // changes neither the frame's upper bound nor the input's position. Its actual type size sets that room.
    const notice = entrance.current?.querySelector<HTMLElement>("[data-coordinator-fold-row]");
    if (notice) watch.current?.observe(notice);
    // The row has a CSS height of its own. Its used height is still readable with display:none, keeping
    // hidden controls out of both hit testing and the reader's calculations of what covers its choices.
    const noticeHeight = notice ? notice.getBoundingClientRect().height || Number.parseFloat(getComputedStyle(notice).height) || 0 : 0;
    const noticeRoom = noticeHeight ? noticeHeight + BETWEEN : 0;
    const fitInput = (space: number) => {
      const editor = element.querySelector<HTMLElement>("[data-label-editor]");
      if (cappedEditor.current !== editor) cappedEditor.current?.style.removeProperty("--coordinator-editor-room");
      cappedEditor.current = editor;
      const least = editor ? leastHeight(element, editor, part => watch.current?.observe(part)) : 0;
      const inputRoom = Math.min(space, Math.max(least, space - Math.max(head + BETWEEN, noticeRoom)));
      const maxHeight = `${inputRoom}px`;
      if (element.style.maxHeight !== maxHeight) element.style.maxHeight = maxHeight;
      if (editor) {
        const line = Number.parseFloat(getComputedStyle(editor).minHeight) || 0;
        setLength(editor.style, "--coordinator-editor-room", Math.round(Math.max(line, inputRoom - least + line)));
      }
    };

    // Fixed surfaces use layout coordinates. Use only the part that the visual viewport still obscures there.
    const viewport = window.visualViewport;
    const layoutHeight = innerHeight;
    const visible = viewport && !pinchZoomed(window) ? viewport : null;
    const top = Math.max(ceiling, visible?.offsetTop ?? 0);
    const bottom = visible ? Math.min(layoutHeight, visible.offsetTop + visible.height) : layoutHeight;
    const offset = layoutHeight - bottom;
    setLength(element.style, VIEWPORT_FOOT, offset);
    fitInput(Math.max(0, bottom - top));
    const surface = footSurface(element);
    shape.current = surface && { ...surface, shape: surfaceShape(surface.element) };
    const inputBox = laidOutAcross(surface?.element ?? element);
    // The card sits at the visual viewport's bottom. Its transform changes only what is drawn.
    const inputHeight = element.offsetHeight;
    const below = inputHeight + BETWEEN;
    const room = Math.max(0, bottom - top - below);
    setFootSize(was => was.below === below && was.offset === offset && was.room === room ? was : { below, offset, room });
    const foot = offset + inputHeight;
    // Reserve room at the phone sheet's resting height, so dragging it never restyles the page behind it.
    const sheet = panel.current;
    const over = expanded ? offset + below + (Number(sheet?.dataset.sheetRest) || 0) : 0;
    setLength(root, "--coordinator-dock", Math.max(foot + (expanded ? 0 : noticeRoom), over));
    // The list keeps room only for what always stands at the foot, the input and the row over it: the open conversation
    // lies over the list, which stays as it is laid out under it.
    setLength(root, "--coordinator-foot", foot + noticeRoom);
    if (entrance.current) {
      setLength(entrance.current.style, "--coordinator-input-top", foot);
      setLength(entrance.current.style, "--coordinator-left", inputBox.left);
      setLength(entrance.current.style, "--coordinator-width", inputBox.width);
    }
    if (sheet) setLength(sheet.style, "--coordinator-panel-room", room);
  });
  const cancelPlacement = () => {
    if (placementFrame.current !== null) cancelAnimationFrame(placementFrame.current);
    placementFrame.current = null;
  };
  // What the foot is: the conversation open over it or not, its line or its input. When that
  // changes and what stands over the foot is put somewhere else at once (not carried there by a reshape under way), it
  // rises in where it now stands as the conversation has mostly come or gone: never shown over what is leaving, nor
  // jumping in sight. One rule for opening and folding, the input up and down, and reduced motion.
  const footState = `${open}|${expanded}`, wasFootState = useRef(footState);
  useLayoutEffect(() => {
    if (mode !== "viewport") return;
    const root = document.documentElement.style;
    const before = root.getPropertyValue("--coordinator-dock");
    cancelPlacement();
    placeViewport();
    if (wasFootState.current === footState) return;
    wasFootState.current = footState;
    const after = root.getPropertyValue("--coordinator-dock");
    const moved = after !== before && !(Math.abs(Number.parseFloat(after) - Number.parseFloat(before)) <= 2);
    const surface = footSurface(card.current)?.element;
    if (moved && !(surface && drawnShape(surface))) rise(entrance.current?.querySelector("[data-coordinator-fold-row]") ?? null, duration("base") / 2);
  }, [mode, footState, ceiling, selectedTask, shown]);
  // What placeViewport measures, watched: the viewport surface and (added as placeViewport reads them) the parts the
  // input's least is made of.
  const watch = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    if (mode !== "viewport") return;
    const element = card.current;
    if (!element) return;
    // A window resize listener would schedule a pass before layout and force it during the first geometry read.
    const viewportBox = document.createElement("div");
    viewportBox.setAttribute("aria-hidden", "true");
    viewportBox.style.cssText = "position:fixed;inset:0;visibility:hidden;pointer-events:none;contain:strict";
    document.body.append(viewportBox);
    let windowSize = `${innerWidth}x${innerHeight}`;
    // Placing from outside a render: what it hands React (where the sheet stands) is drawn in this frame too, with the
    // lengths it writes itself, so the sheet never trails the input by a frame.
    const place = () => flushSync(placeViewport);
    // Keep the input and its neighbors clear in the same frame when their dimensions change. The conversation's surface is
    // not among them: sized by the hand on a phone, its size is never what placement starts from.
    const observer = watch.current = new ResizeObserver(() => {
      windowSize = `${innerWidth}x${innerHeight}`;
      cancelPlacement();
      place();
    });
    observer.observe(element); observer.observe(viewportBox);
    // The phone sheet's resting height, which the dock keeps room for: read where the sheet publishes it. Its drawn size is
    // not watched, as the hand draws it at every move. Heard after the commit that changed it, so placing never runs ahead
    // of that commit's own reshaping and rising above.
    const rest = new MutationObserver(() => { cancelPlacement(); place(); });
    if (panel.current) rest.observe(panel.current, { attributeFilter: ["data-sheet-rest"] });
    // A keyboard can shrink or pan only the visual viewport. Coalesce those changes into one placement.
    // A layout resize is already covered by the observer.
    const viewportMoved = () => {
      if (`${innerWidth}x${innerHeight}` !== windowSize || placementFrame.current !== null) return;
      placementFrame.current = requestAnimationFrame(() => {
        placementFrame.current = null;
        place();
      });
    };
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", viewportMoved);
    viewport?.addEventListener("scroll", viewportMoved);
    return () => {
      cancelPlacement();
      observer.disconnect();
      rest.disconnect();
      viewportBox.remove();
      watch.current = null;
      viewport?.removeEventListener("resize", viewportMoved);
      viewport?.removeEventListener("scroll", viewportMoved);
    };
    // These values change which elements exist or count, not the dimensions that should trigger a measurement.
  }, [mode, shown, expanded, selectedTask, ceiling]);
  useEffect(() => {
    if (mode !== "viewport") return;
    const element = card.current;
    return () => {
      element?.style.removeProperty(VIEWPORT_FOOT);
      cappedEditor.current?.style.removeProperty("--coordinator-editor-room");
      for (const name of FOOT_LENGTHS) document.documentElement.style.removeProperty(name);
    };
  }, [mode]);
  return { shown, footSize };
}
