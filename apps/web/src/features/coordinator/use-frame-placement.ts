import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { arise, drawnShape, duration, reshape, rise, surfaceShape, sink, type Shape } from "@/lib/motion";
import { shownInReader, useViewStore } from "@/state/view-store";
import { leastHeight } from "./foot";

export const BETWEEN = 8;
/**
 * How much of the screen's foot the coordinator stands over, published on the page for what keeps room there: all of it,
 * its open conversation included (--coordinator-dock, a task's report), and what always stands there, the input and the
 * row over it (--coordinator-foot, the list).
 */
const FOOT_LENGTHS = ["--coordinator-dock", "--coordinator-foot"];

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
/** A column that reserves slots for the coordinator's composer and conversation on desktop. */
export type CoordinatorColumn = {
  host: RefObject<HTMLElement | null>;
  main: RefObject<HTMLElement | null>;
  input: RefObject<HTMLElement | null>;
  chat: RefObject<HTMLElement | null>;
  ready: boolean;
  maximize: { maximized: boolean; toggle: () => void };
};

/** Measures the coordinator surfaces and positions them over the desktop slots or the phone's foot. */
export function useFramePlacement({ column, surfaces, open, expanded, own, ceiling }: {
  column?: CoordinatorColumn;
  surfaces: { card: RefObject<HTMLDivElement | null>; panel: RefObject<HTMLDivElement | null>; entrance: RefObject<HTMLDivElement | null> };
  open: boolean; expanded: boolean; own: Window | null; ceiling: number;
}) {
  const { card, panel, entrance } = surfaces;
  // The selected task or automation.
  const selectedTask = useViewStore((state) => column ? null : shownInReader(state) ?? (state.automation ? `automation:${state.automation.id}` : null));
  const cappedEditor = useRef<HTMLElement | null>(null);
  // A phone's open conversation stands `below` px over the screen's foot, clear of the input, with `room` above that.
  const [footSize, setFootSize] = useState(() => ({ below: BETWEEN, room: innerHeight }));
  // Folded, the conversation sinks away (`sink`) before it is taken away; opened again meanwhile, it stays and rises.
  const [shown, setShown] = useState(expanded);
  if (expanded && !shown) setShown(true);
  // The line and input take each other's place from the last rendered shape (or, taken away while it still reshaped,
  // from what it was drawn as as it went), keeping the edge it stands by, the row over it riding on its top. The
  // conversation rises separately.
  const shape = useRef<{ kind: string; element: HTMLElement; shape: Shape } | null>(null);
  useLayoutEffect(() => {
    const now = footSurface(card.current), was = shape.current;
    if (now && was && now.kind !== was.kind)
      reshape(now.element, drawnShape(was.element) ?? was.shape, { anchor: "bottom",
        riders: [entrance.current?.querySelector("[data-coordinator-fold-row]") ?? null] });
  }, [open, expanded, own]);
  useLayoutEffect(() => {
    if (expanded) { arise(panel.current); return; }
    if (!shown) return;
    // Phone sheets depart with the same inert copy as the task sheet.
    if (!column) { setShown(false); return; }
    // Not cancelled here: opened again on the way, `arise` takes it over from where it is drawn (a cancelled sink never
    // takes the conversation away).
    const move = sink(panel.current);
    if (!move) { setShown(false); return; }
    void move.finished.then(() => setShown(false), () => {});
  }, [expanded]);
  // One owner measures the two actual surfaces and publishes all geometry derived from them. Position-only changes
  // are measured after a committed layout; size changes between commits come from ResizeObserver, not a frame loop.
  const placementFrame = useRef<number | null>(null);
  const placeFoot = useEffectEvent(() => {
    const element = card.current, root = document.documentElement.style;
    if (!element || own) {
      cappedEditor.current?.style.removeProperty("--coordinator-editor-room");
      cappedEditor.current = null;
      for (const name of FOOT_LENGTHS) root.removeProperty(name);
      for (const name of ["--coordinator-input-top", "--coordinator-left", "--coordinator-width"]) entrance.current?.style.removeProperty(name);
      panel.current?.style.removeProperty("--coordinator-panel-room");
      shape.current = null;
      return;
    }
    // Reserve room above the input for the conversation or folded row. The editor scrolls before the
    // attachment and action rows lose their space.
    const head = Math.max(96, 5.5 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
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
      const least = editor ? leastHeight(element, editor, part => watch.current?.observe(part)) : column ? element.scrollHeight : 0;
      const inputRoom = Math.min(space, Math.max(least, space - Math.max(head + BETWEEN, noticeRoom)));
      const maxHeight = `${inputRoom}px`;
      if (element.style.maxHeight !== maxHeight) element.style.maxHeight = maxHeight;
      if (editor) {
        const line = Number.parseFloat(getComputedStyle(editor).minHeight) || 0;
        setLength(editor.style, "--coordinator-editor-room", Math.round(Math.max(line, inputRoom - least + line)));
      }
    };

    // The slots reserve the composer and conversation's space in the desktop layout.
    if (column) {
      const host = column.host.current, inputSlot = column.input.current, chatSlot = column.chat.current;
      for (const name of FOOT_LENGTHS) setLength(root, name, 0);
      if (!host || !inputSlot || !chatSlot) return;
      const initialInput = inputSlot.getBoundingClientRect();
      Object.assign(element.style, {
        left: `${initialInput.left}px`,
        width: `${initialInput.width}px`,
        top: "",
        bottom: `${innerHeight - initialInput.bottom}px`,
      });
      fitInput(Math.max(0, initialInput.bottom - ceiling));
      const cardHeight = Math.ceil(element.getBoundingClientRect().height);
      if (cardHeight > 0) setLength(host.style, "--coordinator-slot-input-height", cardHeight);
      // Read slots after updating --coordinator-slot-input-height so input and chat settle in the same layout pass.
      const composer = inputSlot.getBoundingClientRect();
      const panelBox = chatSlot.getBoundingClientRect();
      Object.assign(element.style, {
        left: `${composer.left}px`,
        width: `${composer.width}px`,
        top: "",
        bottom: `${innerHeight - composer.bottom}px`,
      });
      const sheet = panel.current;
      if (sheet) {
        Object.assign(sheet.style, {
          left: `${panelBox.left}px`,
          width: `${panelBox.width}px`,
          top: `${panelBox.top}px`,
          height: `${panelBox.height}px`,
          bottom: "",
        });
        setLength(sheet.style, "--coordinator-panel-room", panelBox.height);
      }
      if (entrance.current) {
        setLength(entrance.current.style, "--coordinator-left", composer.left);
        setLength(entrance.current.style, "--coordinator-width", composer.width);
        setLength(entrance.current.style, "--coordinator-input-top", Math.max(0, Math.round(innerHeight - composer.top)));
      }
      setLength(host.style, "--coordinator-slot-chat-left", panelBox.left);
      setLength(host.style, "--coordinator-slot-chat-width", panelBox.width);
      setLength(host.style, "--coordinator-slot-chat-top", panelBox.top);
      setLength(host.style, "--coordinator-slot-chat-height", panelBox.height);
      const surface = footSurface(element);
      shape.current = surface && { ...surface, shape: surfaceShape(surface.element) };
      return;
    }
    Object.assign(element.style, { left: "", width: "", top: "", bottom: "" });
    const bottom = Number.parseFloat(getComputedStyle(element).bottom) || 0;
    fitInput(Math.max(0, innerHeight - ceiling - bottom));
    const surface = footSurface(element);
    shape.current = surface && { ...surface, shape: surfaceShape(surface.element) };
    const box = element.getBoundingClientRect();
    const inputBox = laidOutAcross(surface?.element ?? element);
    const foot = Math.max(0, Math.round(innerHeight - box.top));
    const panelBottom = foot + BETWEEN;
    const room = Math.max(0, innerHeight - ceiling - panelBottom);
    setFootSize(was => was.below === panelBottom && was.room === room ? was : { below: panelBottom, room });
    // Reserve room at the phone sheet's resting height, so dragging it never restyles the page behind it.
    const sheet = panel.current;
    const over = expanded ? panelBottom + (Number(sheet?.dataset.sheetRest) || 0) : 0;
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
  // What the foot is: the conversation open over it or not, its line or its input, in this window or its own. When that
  // changes and what stands over the foot is put somewhere else at once (not carried there by a reshape under way), it
  // rises in where it now stands as the conversation has mostly come or gone: never shown over what is leaving, nor
  // jumping in sight. One rule for opening and folding, the input up and down, its own window and reduced motion.
  const footState = `${open}|${expanded}|${own !== null}`, wasFootState = useRef(footState);
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    const before = root.getPropertyValue("--coordinator-dock");
    cancelPlacement();
    placeFoot();
    if (wasFootState.current === footState) return;
    wasFootState.current = footState;
    const after = root.getPropertyValue("--coordinator-dock");
    const moved = after !== before && !(Math.abs(Number.parseFloat(after) - Number.parseFloat(before)) <= 2);
    const surface = footSurface(card.current)?.element;
    if (moved && !(surface && drawnShape(surface))) rise(entrance.current?.querySelector("[data-coordinator-fold-row]") ?? null, duration("base") / 2);
  }, [footState, own, ceiling, selectedTask, shown, column?.ready]);
  // What placeFoot measures, watched: the two surfaces and (added as placeFoot reads them) the parts the
  // input's least is made of.
  const watch = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    const element = card.current;
    if (!element || own) return;
    // A window resize listener would schedule a pass before layout and force it during the first geometry read.
    const viewportBox = document.createElement("div");
    viewportBox.setAttribute("aria-hidden", "true");
    viewportBox.style.cssText = "position:fixed;inset:0;visibility:hidden;pointer-events:none;contain:strict";
    document.body.append(viewportBox);
    let windowSize = `${innerWidth}x${innerHeight}`;
    // Keep the input and its neighbors clear in the same frame when their dimensions change. The conversation's surface is
    // not among them: placed here (desktop) or sized by the hand (phone), its size is never what placement starts from.
    const observer = watch.current = new ResizeObserver(() => {
      windowSize = `${innerWidth}x${innerHeight}`;
      cancelPlacement();
      placeFoot();
    });
    observer.observe(element); observer.observe(viewportBox);
    // The phone sheet's resting height, which the dock keeps room for: read where the sheet publishes it. Its drawn size is
    // not watched, as the hand draws it at every move. Heard after the commit that changed it, so placing never runs ahead
    // of that commit's own reshaping and rising above.
    const rest = new MutationObserver(() => { cancelPlacement(); placeFoot(); });
    if (!column && panel.current) rest.observe(panel.current, { attributeFilter: ["data-sheet-rest"] });
    if (column) {
      for (const target of [column.host.current, column.main.current, column.input.current, column.chat.current]) {
        if (target) observer.observe(target);
      }
    }
    // A keyboard or pinch can resize the visual viewport alone. Place on the next frame in that case.
    // When the layout viewport resizes too, the observer already covers it.
    const viewportResized = () => {
      if (`${innerWidth}x${innerHeight}` !== windowSize || placementFrame.current !== null) return;
      placementFrame.current = requestAnimationFrame(() => {
        placementFrame.current = null;
        placeFoot();
      });
    };
    window.visualViewport?.addEventListener("resize", viewportResized);
    return () => {
      cancelPlacement();
      observer.disconnect();
      rest.disconnect();
      viewportBox.remove();
      watch.current = null;
      window.visualViewport?.removeEventListener("resize", viewportResized);
    };
    // These values change which elements exist or count, not the dimensions that should trigger a measurement.
  }, [own, shown, expanded, selectedTask, ceiling, column?.ready]);
  useEffect(() => () => {
    cappedEditor.current?.style.removeProperty("--coordinator-editor-room");
    for (const name of FOOT_LENGTHS) document.documentElement.style.removeProperty(name);
  }, []);
  return { shown, footSize };
}
