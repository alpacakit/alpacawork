import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { ResizeEdge } from "@/components/ui/resize-edge";
import { canFitDock, fitReaderWidth, READER_MIN_WIDTH, readerWidth } from "@/state/screen-settings";
import { pixels, rightPin } from "./preferences";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";

/**
 * The inbox's column widths. The list (left) and the side column (right) each have one width, the person's once they
 * move a border, else the default in system.css; the middle takes the rest. Nothing else changes a width.
 *
 * The width lives in a CSS variable on <main>, which the grid reads and clamps (system.css --inbox-left-track,
 * --inbox-right-track). A drag writes the variable straight to the element, so the columns follow the pointer without a
 * render; letting go keeps the width that was drawn as a browser preference, so a reload shows the same columns.
 */
type Column = "left" | "right";

const VARIABLE = { left: "--inbox-left-w", right: "--inbox-right-w" } as const satisfies Record<Column, string>;
/** One arrow press moves a border this far. */
const STEP_PX = 16;

const WIDTH = {
  left: deviceValue<number | null>("alpacawork.inbox.leftWidth", pixels, null),
  right: deviceValue<number | null>("alpacawork.inbox.rightWidth", pixels, null),
} as const satisfies Record<Column, unknown>;

/** Remember a column's width, or go back to the default (null). */
function keep(column: Column, width: number | null) {
  if (width === null) WIDTH[column].remove();
  else WIDTH[column].set(width);
}

/** The space shared by the columns excludes the rail and the outer padding. */
export function useStageWidth(ref: RefObject<HTMLElement | null>, present = true) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const stage = ref.current;
    if (!present || !stage) return;
    const style = getComputedStyle(stage);
    setWidth(stage.getBoundingClientRect().width - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0));
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [ref, present]);
  return width;
}

export type RightPlacement = "pinned" | "strip" | "compact";

/** Grid and panel share one placement. Narrowing the window leaves the saved pin and widths alone. */
export function useColumnWidths(main: RefObject<HTMLElement | null>) {
  const room = useStageWidth(main);
  const pinned = useDeviceValue(rightPin);
  const placement: RightPlacement = canFitDock(room) ? (pinned ? "pinned" : "strip") : "compact";
  const left = useDeviceValue(WIDTH.left);
  const right = useDeviceValue(WIDTH.right);
  const style: Record<string, string> = {
    "--inbox-room": `${room}px`,
    "--inbox-mid-min": `${READER_MIN_WIDTH}px`,
    "--inbox-side-min": placement === "compact" ? "var(--inbox-strip-w)" : "var(--inbox-right-min)",
  };
  if (left !== null) style[VARIABLE.left] = `${left}px`;
  if (right !== null) style[VARIABLE.right] = `${right}px`;
  return { placement, style: style as CSSProperties };
}

/** The column a border resizes: the edge's own column for the right border, the list for the left one. */
const columnOf = (edge: HTMLElement) => edge.parentElement;
const mainOf = (edge: HTMLElement) => edge.closest<HTMLElement>("main");

/**
 * The handle on a column border: main's ResizeEdge (separator, arrow keys, double press for the default). `left` stands
 * at the list's end edge and grows the list rightwards; `right` stands at the side column's start edge and grows it
 * leftwards.
 */
export function ColumnEdge({ column }: { column: Column }) {
  const { t } = useTranslation("ui");
  const start = useRef(0);
  const heldRef = useRef<{ main: HTMLElement; edge: HTMLElement } | null>(null);
  const sign = column === "left" ? 1 : -1;
  const draw = (edge: HTMLElement, width: number) => mainOf(edge)?.style.setProperty(VARIABLE[column], `${Math.round(width)}px`);
  /** What the grid drew after clamping: the width to remember. */
  const drawn = (edge: HTMLElement) => Math.round(columnOf(edge)?.getBoundingClientRect().width ?? 0);
  /**
   * After a move: a border that went somewhere keeps the width that was drawn, not the one asked for. One that could
   * not move (the column stands at its least or most) keeps what it had, so a try in a small window does not turn the
   * default into the person's width.
   */
  const settle = (edge: HTMLElement, from: number) => {
    const width = drawn(edge);
    const kept = width === from ? WIDTH[column].get() : width;
    if (width !== from) keep(column, width);
    if (kept === null) mainOf(edge)?.style.removeProperty(VARIABLE[column]);
    else draw(edge, kept);
  };
  useEffect(() => () => {
    heldRef.current?.main.removeAttribute("data-inbox-col-held");
    heldRef.current = null;
  }, []);
  return (
    <ResizeEdge
      data-inbox-col-edge={column}
      label={t(`inbox.columnEdge.${column}`)}
      onHold={(held, edge) => {
        if (held && edge) {
          start.current = drawn(edge);
          const main = mainOf(edge);
          if (main) {
            main.setAttribute("data-inbox-col-held", "");
            heldRef.current = { main, edge };
          }
          return;
        }
        const active = heldRef.current;
        heldRef.current = null;
        if (!active) return;
        active.main.removeAttribute("data-inbox-col-held");
        if (active.edge.isConnected) settle(active.edge, start.current);
      }}
      onPointer={(distance, edge) => draw(edge, start.current + sign * distance)}
      onStep={(step, edge) => {
        const from = drawn(edge);
        draw(edge, from + sign * step * STEP_PX);
        settle(edge, from);
      }}
      onReset={() => keep(column, null)}
    />
  );
}

/** Resize the window within the space left by the face. */
export function FaceWindowEdge({ room }: { room: number }) {
  const { t } = useTranslation("reader");
  const start = useRef(0);
  const heldRef = useRef<{ main: HTMLElement; stage: HTMLElement | null; edge: HTMLElement } | null>(null);
  const clamp = (width: number) => fitReaderWidth(width, room);
  const drawn = (edge: HTMLElement) => Math.round(columnOf(edge)?.getBoundingClientRect().width ?? 0);
  const stageOf = (edge: HTMLElement) => edge.closest<HTMLElement>("[data-inbox-face-stage]");
  useEffect(() => () => {
    heldRef.current?.main.removeAttribute("data-inbox-col-held");
    heldRef.current = null;
  }, []);
  return (
    <ResizeEdge
      data-inbox-col-edge="right"
      data-face-window-edge=""
      label={t("reader.resize")}
      onHold={(held, edge) => {
        if (held && edge) {
          start.current = drawn(edge);
          const main = mainOf(edge);
          if (main) {
            main.setAttribute("data-inbox-col-held", "");
            heldRef.current = { main, stage: stageOf(edge), edge };
          }
          return;
        }
        const active = heldRef.current;
        heldRef.current = null;
        if (!active) return;
        active.main.removeAttribute("data-inbox-col-held");
        if (!active.edge.isConnected) return;
        const width = drawn(active.edge);
        if (width !== start.current && width >= READER_MIN_WIDTH) {
          readerWidth.set(width);
        } else if (active.stage && start.current >= READER_MIN_WIDTH) {
          active.stage.style.setProperty("--face-window-w", `${start.current}px`);
        }
      }}
      onPointer={(distance, edge) => {
        stageOf(edge)?.style.setProperty("--face-window-w", `${clamp(start.current - distance)}px`);
      }}
      onStep={(step, edge) => {
        const from = drawn(edge);
        const next = clamp(from - step * 24);
        if (next !== from) readerWidth.set(next);
      }}
      onReset={() => readerWidth.remove()}
    />
  );
}
