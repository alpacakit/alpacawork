/** The least each part keeps beside the others, in px. The grid lays them out by these same figures (`columnMeasures`). */
/** The least width whose header still names the project beside a usage limit. */
const LIST_MIN = 296;
export const COLUMN_MIN = 400;
const OVERVIEW_MIN = 280;
const STRIP = 44;
const GAP = 8;

/** The figures as workbench.css reads them, set on <main>. */
export const columnMeasures = {
  "--layout-left-min": `${LIST_MIN}px`,
  "--layout-column-min": `${COLUMN_MIN}px`,
  "--layout-overview-min": `${OVERVIEW_MIN}px`,
  "--layout-strip-w": `${STRIP}px`,
  "--desk-gutter": `${GAP}px`,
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

export const sameFit = (a: ColumnsFit, b: ColumnsFit) => a.oneColumn === b.oneColumn && a.placement === b.placement;
