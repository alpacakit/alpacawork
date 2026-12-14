import { useEffect, useMemo, useRef, type CSSProperties, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { ResizeEdge } from "@/components/ui/resize-edge";
import { canFitDock, fitReaderWidth, READER_MIN_WIDTH, readerWidth } from "@/state/screen-settings";
import { contentWidth, useWidthBucket } from "@/lib/element-width";
import { pixels, rightPin } from "./preferences";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";

/**
 * The inbox's column widths. The list (left) and the side column (right) each have one width, the person's once they
 * move a border, else the default in system.css; the middle takes the rest. Nothing else changes a width.
 *
 * The width lives in a non-inheriting CSS variable on <main>, which the grid reads and clamps from its own inline size
 * (system.css --inbox-left-track, --inbox-right-track). A drag writes the variable straight to the element, so the
 * columns follow the pointer without a render; letting go keeps the width that was drawn as a browser preference, so a
 * reload shows the same columns.
 */
type Column = "left" | "right";

const VARIABLE = { left: "--inbox-left-w", right: "--inbox-right-w" } as const satisfies Record<Column, string>;
/** One arrow press moves a border this far. */
const STEP_PX = 16;

const WIDTH = {
  left: deviceValue<number | null>("alpacawork.inbox.leftWidth", pixels, null),
  right: deviceValue<number | null>("alpacawork.inbox.rightWidth", pixels, null),
} as const satisfies Record<Column, unknown>;

/** Horizontal padding inside [data-inbox-left] (2 * --inbox-col-pad in left.css). */
const LEFT_COL_PAD_X = 16;

/** Saved list width derived from the left column's persisted width, or null when using the CSS default. */
export function savedLeftListWidth(): number | null {
  const saved = WIDTH.left.get();
  return saved === null ? null : Math.max(0, saved - LEFT_COL_PAD_X);
}

/** Remember a column's width, or go back to the default (null). */
function keep(column: Column, width: number | null) {
  if (width === null) WIDTH[column].remove();
  else WIDTH[column].set(width);
}

/** Whether a stage is wide enough to dock a side column or split window (crosses MIN_DOCK_VIEWPORT_WIDTH only). */
export function useStageCanDock(ref: RefObject<HTMLElement | null>, present = true): boolean {
  return useWidthBucket(ref, canFitDock, { active: present });
}

export type RightPlacement = "pinned" | "strip" | "compact";

/** Grid and panel share one placement. Narrowing the window leaves the saved pin and widths alone. */
export function useColumnWidths(main: RefObject<HTMLElement | null>) {
  const canDock = useStageCanDock(main);
  const pinned = useDeviceValue(rightPin);
  const placement: RightPlacement = canDock ? (pinned ? "pinned" : "strip") : "compact";
  const compact = placement === "compact";
  const left = useDeviceValue(WIDTH.left);
  const right = useDeviceValue(WIDTH.right);
  const style = useMemo<CSSProperties>(() => {
    const vars: Record<string, string> = {
      "--inbox-mid-min": `${READER_MIN_WIDTH}px`,
      "--inbox-side-min": compact ? "var(--inbox-strip-w)" : "var(--inbox-right-min)",
    };
    if (left !== null) vars[VARIABLE.left] = `${left}px`;
    if (right !== null) vars[VARIABLE.right] = `${right}px`;
    return vars as CSSProperties;
  }, [compact, left, right]);
  return { placement, style };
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
  const writeVar = (edge: HTMLElement, value: string | null) => {
    const main = mainOf(edge);
    if (!main) return;
    if (value === null) main.style.removeProperty(VARIABLE[column]);
    else main.style.setProperty(VARIABLE[column], value);
  };
  const draw = (edge: HTMLElement, width: number) => writeVar(edge, `${Math.round(width)}px`);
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
    if (kept === null) writeVar(edge, null);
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
export function FaceWindowEdge() {
  const { t } = useTranslation("reader");
  const start = useRef(0);
  const roomRef = useRef(0);
  const heldRef = useRef<{ main: HTMLElement; stage: HTMLElement | null; edge: HTMLElement } | null>(null);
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
          const stage = stageOf(edge);
          roomRef.current = stage ? contentWidth(stage) : 0;
          const main = mainOf(edge);
          if (main) {
            main.setAttribute("data-inbox-col-held", "");
            heldRef.current = { main, stage, edge };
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
        } else if (active.stage) {
          const kept = readerWidth.get();
          if (kept === null) active.stage.style.removeProperty("--face-window-w");
          else active.stage.style.setProperty("--face-window-w", `${kept}px`);
        }
      }}
      onPointer={(distance, edge) => {
        stageOf(edge)?.style.setProperty("--face-window-w", `${fitReaderWidth(start.current - distance, roomRef.current)}px`);
      }}
      onStep={(step, edge) => {
        const stage = stageOf(edge);
        const from = drawn(edge);
        const next = fitReaderWidth(from - step * 24, stage ? contentWidth(stage) : 0);
        if (next !== from) readerWidth.set(next);
      }}
      onReset={() => readerWidth.remove()}
    />
  );
}
