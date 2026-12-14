import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { ResizeEdge } from "@/components/ui/resize-edge";
import { pixels } from "./preferences";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";

/** The column supplies the width. Only the height and the last clearly smaller height survive a reload.
 * A drag previews a CSS height, then saves the clamped result once on release. */
const VARIABLE = "--inbox-chat-h";
/** One arrow press moves the top edge this far. */
const STEP_PX = 24;
const LEAST_HEIGHT = 152;

const KEPT = deviceValue<number | null>("alpacawork.inbox.chatHeight", pixels, null);
/** The last height kept clearly smaller than the tallest: what ↙↗ puts back (null: the first height). */
const KEPT_SMALLER = deviceValue<number | null>("alpacawork.inbox.chatHeightSmaller", pixels, null);

type ChatTargets = {
  column: HTMLElement | null;
  stage: HTMLElement | null;
  panel: HTMLElement | null;
};

/** How tall the conversation is laid out (unaffected by open/close scale transforms), and its column bounds (left.css clamps to both). */
function measure({ column, stage, panel }: ChatTargets) {
  if (!column || !stage || !panel) return null;
  const tallest = stage.offsetHeight;
  const least = Math.min(tallest, LEAST_HEIGHT);
  return { column, drawn: panel.offsetHeight, least, tallest };
}
type Measured = NonNullable<ReturnType<typeof measure>>;

/** Only restore a height that still leaves a visible difference in the available room. */
export function restorableHeight(height: number | null, { least, tallest }: Pick<Measured, "least" | "tallest">) {
  return height !== null && Math.max(height, least) <= 0.9 * tallest ? height : null;
}

/** Whether the kept height stands at the tallest, to the pixel: what the head shows as maximized. */
const atTallest = (at: Measured) => KEPT.get() !== null && Math.abs(at.tallest - at.drawn) <= 1;

function show(column: HTMLElement, height: number | null) {
  if (height === null) column.style.removeProperty(VARIABLE);
  else column.style.setProperty(VARIABLE, `${Math.round(height)}px`);
}

/**
 * Keeps `next` (null: the first height) as the conversation's height, however it was reached: the handle, an arrow
 * key, a double press, the head's ↗↙. The height it replaces is remembered for ↙↗ when it was clearly smaller than the
 * tallest; replacing the first height, ↙↗ goes back to that.
 */
function keep(next: number | null, at: Measured) {
  const was = KEPT.get();
  if (was === null) KEPT_SMALLER.remove();
  else if (restorableHeight(was, at) !== null) KEPT_SMALLER.set(was);
  if (next === null) KEPT.remove();
  else KEPT.set(next);
  show(at.column, next);
}

/** The maximize button reflects the laid-out height, including after the stage or panel mounts or changes size. */
export function useChatMaximize(ready: boolean, column: RefObject<HTMLElement | null>, stage: RefObject<HTMLElement | null>) {
  const [maximized, setMaximized] = useState(false);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const toggle = useCallback(() => {
    const at = measure({ column: column.current, stage: stage.current, panel });
    if (at) keep(atTallest(at) ? restorableHeight(KEPT_SMALLER.get(), at) : at.tallest, at);
  }, [column, stage, panel]);
  useLayoutEffect(() => {
    if (!ready) return;
    const stageEl = stage.current;
    if (!stageEl) return;
    const read = () => {
      if (KEPT.get() === null) { setMaximized(false); return; }
      const at = measure({ column: column.current, stage: stageEl, panel });
      if (at) setMaximized(atTallest(at));
    };
    const sizes = new ResizeObserver(read);
    sizes.observe(stageEl);
    if (panel) sizes.observe(panel);
    const unsubscribe = KEPT.subscribe(read);
    read();
    return () => {
      sizes.disconnect();
      unsubscribe();
    };
  }, [ready, column, stage, panel]);
  return useMemo(() => ({ maximized, toggle, panel, setPanel }), [maximized, toggle, panel]);
}

/** The height the person chose, as the style of the list's column; never chosen, it has no entry and takes the first. */
export function useChatHeightStyle(): CSSProperties {
  const height = useDeviceValue(KEPT);
  return useMemo(() => ({
    "--inbox-chat-least-h": `${LEAST_HEIGHT}px`,
    ...(height === null ? {} : { [VARIABLE]: `${height}px` }),
  }) as CSSProperties, [height]);
}

/** Drag or use arrow keys to resize. Double-click to reset. */
export const ChatHeightEdge = memo(function ChatHeightEdge({ columnRef, stageRef, panel }: {
  columnRef: RefObject<HTMLElement | null>;
  stageRef: RefObject<HTMLElement | null>;
  panel: HTMLElement | null;
}) {
  const { t } = useTranslation("ui");
  const start = useRef<number | null>(null);
  const heldInbox = useRef<HTMLElement | null>(null);
  const current = () => measure({ column: columnRef.current, stage: stageRef.current, panel });
  useEffect(() => () => {
    heldInbox.current?.removeAttribute("data-inbox-chat-held");
    heldInbox.current = null;
  }, []);

  /**
   * After a move: an edge that went somewhere keeps the height that was drawn, not the one asked for. One that could
   * not move (it stands at the least or the tallest) keeps what it had, so a try does not turn the first height into
   * the person's.
   */
  const settle = (from: number) => {
    const at = current();
    if (!at) return;
    if (at.drawn === from) show(at.column, KEPT.get());
    else keep(at.drawn, at);
  };

  return (
    <ResizeEdge
      orientation="horizontal"
      label={t("inbox.chatHeightEdge")}
      data-inbox-chat-edge
      onHold={(held) => {
        if (held) {
          start.current = current()?.drawn ?? null;
          const inbox = columnRef.current?.closest<HTMLElement>("[data-inbox]") ?? null;
          if (inbox) {
            inbox.setAttribute("data-inbox-chat-held", "");
            heldInbox.current = inbox;
          }
        } else {
          heldInbox.current?.removeAttribute("data-inbox-chat-held");
          heldInbox.current = null;
          if (start.current !== null) settle(start.current);
          start.current = null;
        }
      }}
      onPointer={(distance) => {
        const column = columnRef.current;
        if (start.current !== null && column) show(column, start.current - distance);
      }}
      onStep={(direction) => {
        const at = current();
        if (!at) return;
        show(at.column, at.drawn - direction * STEP_PX);
        settle(at.drawn);
      }}
      onReset={() => { const at = current(); if (at) keep(null, at); }}
    >
      <span aria-hidden="true" data-inbox-chat-edge-bar />
    </ResizeEdge>
  );
});
