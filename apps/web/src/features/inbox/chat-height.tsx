import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { countUse } from "@/features/telemetry/count";
import { ResizeEdge } from "@/components/ui/resize-edge";
import { GAP } from "./column-fit";
import { usePageFlag } from "./inbox-page";
import { pixels } from "./preferences";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";

/** The column supplies the width. Only the height and the last clearly smaller height survive a reload.
 * A drag previews a CSS height, then saves the clamped result once on release. */
const VARIABLE = "--layout-chat-h";
/** One arrow press moves the top edge this far. */
const STEP_PX = 24;
const LEAST_HEIGHT = 152;
/** What stays clear between the header and the tallest conversation. */
const HEADER_GAP = GAP; // the edge's band stands there

const KEPT = deviceValue<number | null>("alpacawork.inbox.chatHeight", pixels, null);
/** The last height kept clearly smaller than the tallest: what ↙↗ puts back (null: the first height). */
const KEPT_SMALLER = deviceValue<number | null>("alpacawork.inbox.chatHeightSmaller", pixels, null);

type ChatTargets = {
  column: HTMLElement | null;
  stage: HTMLElement | null;
  panel: HTMLElement | null;
};

/** The heights the column has room for, whether or not the conversation is open (coordinator.css clamps to both). */
function roomFor({ column, stage }: Pick<ChatTargets, "column" | "stage">) {
  if (!column || !stage) return null;
  const header = stage.querySelector<HTMLElement>("[data-inbox-left-head], [data-inbox-search]");
  const tallest = Math.max(0, stage.offsetHeight - (header?.offsetHeight ?? 0) - HEADER_GAP);
  return { column, least: Math.min(tallest, LEAST_HEIGHT), tallest };
}
type Room = NonNullable<ReturnType<typeof roomFor>>;

/** The same with how tall the open conversation is laid out (unaffected by open/close scale transforms). */
function measure(targets: ChatTargets) {
  const room = roomFor(targets);
  return room && targets.panel && { ...room, drawn: targets.panel.offsetHeight };
}
type Measured = NonNullable<ReturnType<typeof measure>>;

/** Only restore a height that still leaves a visible difference in the available room. */
export function restorableHeight(height: number | null, { least, tallest }: Pick<Room, "least" | "tallest">) {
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
function keep(next: number | null, at: Room) {
  const was = KEPT.get();
  if (was === null) KEPT_SMALLER.remove();
  else if (restorableHeight(was, at) !== null) KEPT_SMALLER.set(was);
  if (next === null) KEPT.remove();
  else KEPT.set(next);
  show(at.column, next);
}

/** The conversation's column in view; a phone's sheet has none. */
let standing: (() => ChatTargets) | undefined;

function maximize(at: Room) {
  countUse('coord.max');
  keep(at.tallest, at);
}

/** ↗ makes the conversation the tallest, and pressed again (↙) gives back the height it had. */
export function toggleChatMaximize() {
  const at = standing && measure(standing());
  if (!at) return;
  if (atTallest(at)) keep(restorableHeight(KEPT_SMALLER.get(), at), at);
  else maximize(at);
}

/** The conversation, folded now, opens at its tallest. */
export function openChatTallest() {
  const at = standing && roomFor(standing());
  if (at) maximize(at);
}

/** The maximize button reflects the laid-out height, including after the stage or panel mounts or changes size. */
export function useChatMaximize(ready: boolean, column: RefObject<HTMLElement | null>, stage: RefObject<HTMLElement | null>) {
  const [maximized, setMaximized] = useState(false);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const own = () => ({ column: column.current, stage: stage.current, panel });
    standing = own;
    return () => { if (standing === own) standing = undefined; };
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
  return useMemo(() => ({ maximized, panel, setPanel }), [maximized, panel]);
}

/** The height the person chose, as the style of the list's column; never chosen, it has no entry and takes the first. */
export function useChatHeightStyle(): CSSProperties {
  const height = useDeviceValue(KEPT);
  return useMemo(() => ({
    "--layout-chat-least-h": `${LEAST_HEIGHT}px`,
    "--layout-chat-header-gap": `${HEADER_GAP}px`,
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
  const [held, setHeld] = useState(false);
  usePageFlag("data-page-inbox-chat-held", held);
  const current = () => measure({ column: columnRef.current, stage: stageRef.current, panel });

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
      // Clear of the panel's corners, standing with the input.
      className="inset-x-(--radius-box) z-(--layer-coordinator-input)"
      onHold={(nextHeld) => {
        setHeld(nextHeld);
        if (nextHeld) {
          start.current = current()?.drawn ?? null;
        } else {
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
    />
  );
});
