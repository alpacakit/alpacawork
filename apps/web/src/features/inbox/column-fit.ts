/** The least each part keeps beside the others, in px. The grid lays them out by these same figures (`columnMeasures`). */
const LIST_MIN = 296; // its header still names the project beside a usage limit
export const COLUMN_MIN = 400;
const OVERVIEW_MIN = 280;
const STRIP = 48; // at its least: a wider scrollbar widens the line at its sides (`columnMeasures`), out of the middle's room
export const GAP = 8;
/** The least width a page reads well at, in px: below it, names in History are cut short and lines get choppy. */
const READABLE_COLUMN = 500;

/** The width a side column has until the person moves its border: a share of the window, within limits in px. */
type SideWidth = { min: number; share: number; max: number };
const LIST_WIDTH: SideWidth = { min: 344, share: 26, max: 564 };
const OVERVIEW_WIDTH: SideWidth = { min: OVERVIEW_MIN, share: 22, max: 360 };
const cssWidth = ({ min, share, max }: SideWidth) => `clamp(${min}px, ${share}vw, ${max}px)`;
const clamp = (min: number, width: number, max: number) => Math.max(min, Math.min(width, max));
const defaultWidth = ({ min, share, max }: SideWidth, view: number) => clamp(min, view * share / 100, max);

/** The figures as workbench.css reads them, set on <main>. */
export const columnMeasures = {
  "--layout-left-min": `${LIST_MIN}px`,
  "--layout-column-min": `${COLUMN_MIN}px`,
  "--layout-overview-min": `${OVERVIEW_MIN}px`,
  // A control between two list lines, so the strip's buttons stand mid-strip and on the line the pinned Overview ends on.
  "--layout-strip-w": "calc(var(--control) + 2 * var(--list-line))",
  "--desk-gutter": `${GAP}px`,
  "--layout-left-default": cssWidth(LIST_WIDTH),
  "--layout-overview-default": cssWidth(OVERVIEW_WIDTH),
};

/** `two`: the desk has tabs in both columns. `overview`: a task's Overview stands at the end. `pinned`: the person keeps it open. */
export type ColumnsWanted = { two: boolean; overview: boolean; pinned: boolean };
/** The Overview is pinned open, or a strip that can be pinned, or a strip where a pinned one has no room. */
export type OverviewPlacement = "pinned" | "strip" | "compact";
export type ColumnsFit = { oneColumn: boolean; placement: OverviewPlacement };

/**
 * What stands side by side in a room. As it narrows, the list gives way down to its least width, then a pinned Overview
 * goes back to its strip, then the desk's two columns are drawn as one. As it widens they return in the reverse order.
 */
export function fitColumns(room: number, { two, overview, pinned }: ColumnsWanted): ColumnsFit {
  const fits = (columns: number, side: number) =>
    room >= LIST_MIN + columns * COLUMN_MIN + side + GAP * (columns + (side ? 1 : 0));
  return {
    oneColumn: !fits(2, overview ? STRIP : 0),
    placement: overview && !fits(two ? 2 : 1, OVERVIEW_MIN) ? "compact" : pinned ? "pinned" : "strip",
  };
}

/** The widths the person gave the side columns (null: the default), in a window `view` wide. */
export type SideColumns = { view: number; list: number | null; overview: number | null };

/** What a desk's two columns share, the list and the Overview keeping the widths they are drawn at (the tracks of workbench.css). */
function sharedByTwo(room: number, { overview, pinned }: Omit<ColumnsWanted, "two">, sides: SideColumns): number {
  const beside = overview && fitColumns(room, { two: false, overview, pinned }).placement === "pinned";
  const stage = room - GAP * (overview ? 2 : 1);
  const sideMin = beside ? OVERVIEW_MIN : overview ? STRIP : 0;
  const list = clamp(LIST_MIN, sides.list ?? defaultWidth(LIST_WIDTH, sides.view), stage - sideMin - COLUMN_MIN);
  const side = beside ? clamp(OVERVIEW_MIN, sides.overview ?? defaultWidth(OVERVIEW_WIDTH, sides.view), stage - list - COLUMN_MIN) : sideMin;
  return stage - list - side - GAP;
}

/** Whether a desk standing in one column has room for two that read well. Something opened makes a new column only then. */
export const splitsReadably = (...desk: Parameters<typeof sharedByTwo>) => sharedByTwo(...desk) >= 2 * READABLE_COLUMN;

/** The width a new right column starts at, as near the person's own as leaves both columns readable. */
export const readableRight = (width: number, ...desk: Parameters<typeof sharedByTwo>) =>
  splitsReadably(...desk) ? Math.round(clamp(READABLE_COLUMN, width, sharedByTwo(...desk) - READABLE_COLUMN)) : width;

export const sameFit = (a: ColumnsFit, b: ColumnsFit) => a.oneColumn === b.oneColumn && a.placement === b.placement;
