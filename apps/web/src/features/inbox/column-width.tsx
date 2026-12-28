import { memo, useMemo, useRef, type CSSProperties, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { ResizeEdge } from "@/components/ui/resize-edge";
import { contentWidth, useWidthBucket } from "@/lib/element-width";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";
import { ANALYSIS_DESK } from "./analysis-desk-address";
import { columnMeasures, fitColumns, readableRight, sameFit, splitsReadably, type ColumnsWanted } from "./column-fit";
import { overviewPin, pixels } from "./preferences";

/**
 * The inbox's column widths. The list (left), the desk's right column and the pinned Overview each have one width, the
 * person's once they move a border, else the default in column-fit.ts; the middle takes the rest. How many of them stand
 * side by side is `fitColumns`'s.
 *
 * The width lives in a non-inheriting CSS variable on <main>, which the grid reads and clamps from its own inline size
 * (workbench.css --layout-*-track). A drag writes the variable straight to the element, so the
 * columns follow the pointer without a render; letting go keeps the width that was drawn as a browser preference, so a
 * reload shows the same columns.
 */
type Column = "left" | "right" | "overview";

const VARIABLE = { left: "--layout-left-w", right: "--layout-right-w", overview: "--layout-overview-w" } as const satisfies Record<Column, string>;
/** One arrow press moves a border this far. */
const STEP_PX = 16;

const WIDTH = {
  left: deviceValue<number | null>("alpacawork.inbox.leftWidth", pixels, null),
  right: deviceValue<number | null>("alpacawork.inbox.deskRightWidth", pixels, null),
  overview: deviceValue<number | null>("alpacawork.inbox.rightWidth", pixels, null),
};

const analysisRightWidth = deviceValue<number | null>("alpacawork.analysis.rightWidth", pixels, null);
const widthFor = (column: Column, desk: string | null) => column === "right" && desk === ANALYSIS_DESK
  ? analysisRightWidth : WIDTH[column];

export function savedLeftWidth(): number | null {
  return WIDTH.left.get();
}

function keep(value: typeof WIDTH[Column], width: number | null) {
  if (width === null) value.remove();
  else value.set(width);
}

/** What stands beside the list. The grid and the panels share it; a narrow window leaves the saved pin, widths and tabs alone. */
export function useColumns(main: RefObject<HTMLElement | null>, wanted: Omit<ColumnsWanted, "pinned">, desk: string | null = null) {
  const pinned = useDeviceValue(overviewPin);
  const fit = useWidthBucket(main, (room) => fitColumns(room, { ...wanted, pinned }), { equal: sameFit });
  const left = useDeviceValue(WIDTH.left);
  const right = useDeviceValue(widthFor("right", desk));
  const overview = useDeviceValue(WIDTH.overview);
  const style = useMemo<CSSProperties>(() => {
    const vars: Record<string, string> = { ...columnMeasures };
    if (left !== null) vars[VARIABLE.left] = `${left}px`;
    if (right !== null) vars[VARIABLE.right] = `${right}px`;
    if (overview !== null) vars[VARIABLE.overview] = `${overview}px`;
    return vars as CSSProperties;
  }, [left, right, overview]);
  return { ...fit, style };
}

/** The desk as the window stands now, with an Overview beside it or without. */
function deskNow(overview: boolean): Parameters<typeof splitsReadably> {
  const main = document.getElementById("main");
  // A page opened at a link places its tab before the columns are drawn.
  const room = (main && contentWidth(main)) || innerWidth;
  return [room, { overview, pinned: overviewPin.get() }, { view: innerWidth, list: WIDTH.left.get(), overview: WIDTH.overview.get() }];
}

/** Whether something opened now has room for a new column. */
export const roomForNewColumn = (overview: boolean) => splitsReadably(...deskNow(overview));

/** As a second column appears for something opened, the border the person moved before leaves both columns readable. */
export function startNewColumn(desk: string, overview: boolean) {
  const preference = widthFor("right", desk);
  const width = preference.get();
  if (width === null) return;
  const readable = readableRight(width, ...deskNow(overview));
  if (readable !== width) preference.set(readable);
}

/** The column a border resizes. */
const columnOf = (edge: HTMLElement) => edge.parentElement;
const mainOf = (edge: HTMLElement) => edge.closest<HTMLElement>("main");

/**
 * The handle on a column border: main's ResizeEdge (separator, arrow keys, double press for the default). `left` stands
 * at the list's end edge and grows the list rightwards; the others stand at their column's start edge and grow it
 * leftwards. A pinned Overview and one opened by hover are one panel, so one handle and one width serve both.
 */
export const ColumnEdge = memo(function ColumnEdge({ column, desk = null }: { column: Column; desk?: string | null }) {
  const { t } = useTranslation("ui");
  const preference = widthFor(column, desk);
  const start = useRef(0);
  const heldEdge = useRef<HTMLElement | null>(null);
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
    const kept = width === from ? preference.get() : width;
    if (width !== from) keep(preference, width);
    if (kept === null) writeVar(edge, null);
    else draw(edge, kept);
  };
  return (
    <ResizeEdge
      data-inbox-col-edge={column}
      label={t(`inbox.columnEdge.${column}`)}
      onHold={(held, edge) => {
        if (held && edge) {
          start.current = drawn(edge);
          heldEdge.current = edge;
          return;
        }
        const active = heldEdge.current;
        heldEdge.current = null;
        if (active?.isConnected) settle(active, start.current);
      }}
      onPointer={(distance, edge) => draw(edge, start.current + sign * distance)}
      onStep={(step, edge) => {
        const from = drawn(edge);
        draw(edge, from + sign * step * STEP_PX);
        settle(edge, from);
      }}
      onReset={() => keep(preference, null)}
    />
  );
});
