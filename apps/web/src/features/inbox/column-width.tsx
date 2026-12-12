import { useEffect, useRef, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { ResizeEdge } from "@/components/ui/resize-edge";
import { READER_MIN_WIDTH } from "@/state/screen-settings";
import { useViewStore } from "@/state/view-store";
import { pixels } from "./preferences";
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

/** The widths the person chose, as the style of <main>; a column they never moved has no entry and takes the default. */
export function useColumnWidths(): CSSProperties {
  const left = useDeviceValue(WIDTH.left);
  const right = useDeviceValue(WIDTH.right);
  const style: Record<string, string> = {};
  if (left !== null) style[VARIABLE.left] = `${left}px`;
  if (right !== null) style[VARIABLE.right] = `${right}px`;
  return style as CSSProperties;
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

/**
 * The divider of a side-by-side window on the analysis/automations stage: resizes the same `readerWidth`
 * preference main's `WindowWidthHandle` owns, clamped so the face keeps `MIN_WORKSPACE_WIDTH`.
 */
export function FaceWindowEdge({ maxWidth }: { maxWidth: number }) {
  const { t } = useTranslation("reader");
  const start = useRef(0);
  const heldRef = useRef<{ main: HTMLElement; stage: HTMLElement | null; edge: HTMLElement } | null>(null);
  const clamp = (width: number) => Math.round(Math.max(READER_MIN_WIDTH, Math.min(maxWidth, width)));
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
          useViewStore.getState().setReaderWidth(width);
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
        if (next !== from) useViewStore.getState().setReaderWidth(next);
      }}
      onReset={() => useViewStore.getState().setReaderWidth(null)}
    />
  );
}
