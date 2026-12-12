import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { LEAST_HEIGHT, SMALLER } from "@/features/coordinator/frame";
import { ResizeEdge } from "@/components/ui/resize-edge";
import { pixels } from "./preferences";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";

/** The column supplies the width. Only the height and the last clearly smaller height survive a reload.
 * A drag previews a CSS height, then saves the clamped result once on release. */
const VARIABLE = "--inbox-chat-h";
/** One arrow press moves the top edge this far. */
const STEP_PX = 24;

const KEPT = deviceValue<number | null>("alpacawork.inbox.chatHeight", pixels, null);
/** The last height kept clearly smaller than the tallest: what ↙↗ puts back (null: the first height). */
const KEPT_SMALLER = deviceValue<number | null>("alpacawork.inbox.chatHeightSmaller", pixels, null);

type ChatRefs = {
  column: RefObject<HTMLElement | null>;
  slot: RefObject<HTMLElement | null>;
};

/** How tall the conversation is drawn now, and the least and the tallest the column has it (left.css clamps to both). */
function measure({ column, slot }: ChatRefs) {
  const columnEl = column.current, slotEl = slot.current;
  if (!columnEl || !slotEl) return null;
  const style = getComputedStyle(slotEl);
  const tallest = Math.round(columnEl.getBoundingClientRect().height - parseFloat(style.bottom));
  const least = Math.min(tallest, LEAST_HEIGHT);
  return { column: columnEl, drawn: Math.round(slotEl.getBoundingClientRect().height), least, tallest };
}
type Measured = NonNullable<ReturnType<typeof measure>>;

/** Only restore a height that still leaves a visible difference in the available room. */
export function restorableHeight(height: number | null, { least, tallest }: Pick<Measured, "least" | "tallest">) {
  return height !== null && Math.max(height, least) <= SMALLER * tallest ? height : null;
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

/** The maximize button reflects the measured height, including after the column or input changed size. */
export function useChatMaximize(ready: boolean, refs: ChatRefs) {
  const [maximized, setMaximized] = useState(false);
  const toggle = useCallback(() => {
    const at = measure(refs);
    if (at) keep(atTallest(at) ? restorableHeight(KEPT_SMALLER.get(), at) : at.tallest, at);
  }, [refs.column, refs.slot]);
  useLayoutEffect(() => {
    if (!ready) return;
    const column = refs.column.current, slot = refs.slot.current;
    if (!column || !slot) return;
    const read = () => {
      const at = measure(refs);
      if (at) setMaximized(atTallest(at));
    };
    const sizes = new ResizeObserver(read);
    sizes.observe(column);
    sizes.observe(slot);
    const unsubscribe = KEPT.subscribe(read);
    read();
    return () => { sizes.disconnect(); unsubscribe(); };
  }, [ready, refs.column, refs.slot]);
  return useMemo(() => ({ maximized, toggle }), [maximized, toggle]);
}

/** The height the person chose, as the style of the list's column; never chosen, it has no entry and takes the first. */
export function useChatHeightStyle(): CSSProperties {
  const height = useDeviceValue(KEPT);
  return {
    "--inbox-chat-least-h": `${LEAST_HEIGHT}px`,
    ...(height === null ? {} : { [VARIABLE]: `${height}px` }),
  } as CSSProperties;
}

/** Drag or use arrow keys to resize. Double-click to reset. */
export const ChatHeightEdge = memo(function ChatHeightEdge({ columnRef, slotRef }: {
  columnRef: RefObject<HTMLElement | null>;
  slotRef: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation("ui");
  const start = useRef<number | null>(null);
  const refs = { column: columnRef, slot: slotRef };

  /**
   * After a move: an edge that went somewhere keeps the height that was drawn, not the one asked for. One that could
   * not move (it stands at the least or the tallest) keeps what it had, so a try does not turn the first height into
   * the person's.
   */
  const settle = (from: number) => {
    const at = measure(refs);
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
        if (held) start.current = measure(refs)?.drawn ?? null;
        else {
          if (start.current !== null) settle(start.current);
          start.current = null;
        }
      }}
      onPointer={(distance) => {
        const column = columnRef.current;
        if (start.current !== null && column) show(column, start.current - distance);
      }}
      onStep={(direction) => {
        const at = measure(refs);
        if (!at) return;
        show(at.column, at.drawn - direction * STEP_PX);
        settle(at.drawn);
      }}
      onReset={() => { const at = measure(refs); if (at) keep(null, at); }}
    >
      <span aria-hidden="true" data-inbox-chat-edge-bar />
    </ResizeEdge>
  );
});
