import { useRef } from "react";
import { useWidthBucket } from "@/lib/element-width";
import { fileFormat } from "@alpacawork/contract";
import { isHtml } from "./files/HtmlFrame";

/**
 * What the reader shows to be read stands in one column at every width: the reports, a document or the folder's
 * sheet, About, the body being edited, and their skeletons. The reader draws the column once around whichever pane is
 * open, so no pane sets its own width. It is as wide as the reader up to `--reading-column` (styles.css), and stands in
 * the middle beyond it; its text fills it, so the column is the measure. What it holds keeps its own way with a long
 * line: a table or a row of pictures scrolls sideways inside it, a code block wraps. The big title above it starts and
 * ends where the column does; the scroller's 1rem sides are the least. The title's percentage is of the scroller's inner
 * width, so it adds back the scroller's 1rem.
 * The head's row (Back, the path, the window's buttons) belongs to the window, not to what is read, and keeps its edges.
 */
export const COLUMN = {
  body: "mx-auto w-full max-w-(--reading-column) [--prose-measure:none]",
  title: "px-[max(1rem,calc((100%-var(--reading-column))/2+1rem))]",
};

/** A 200px history rail leaves 280px for reading and 40px for its insets. */
export function useStageHistoryLayout(active: boolean) {
  const stage = useRef<HTMLDivElement>(null);
  const fitsRail = useWidthBucket(stage, width => width >= 520, { active, ignoreZero: true });
  return { stage, fitsRail };
}

export const STAGE_READING_PADDING = "px-(--inbox-pad-read) narrow:px-(--inbox-sp-4)";

/** Split layout shared by deliverable and check stages when their history rail is open. */
export const STAGE_HISTORY_SPLIT = "grid-cols-[minmax(10.5rem,12.5rem)_minmax(0,1fr)]";

/**
 * Surfaces that lay out for the full available width (HTML pages, and inline images/videos shown directly inside a
 * stage) take the pane's whole width instead of the reading column. Tables (CSV/TSV) stay inside the column and scroll
 * sideways when wider than `--reading-column`.
 */
export const looksWide = (path: string | null) => {
  if (!path) return false;
  if (isHtml(path)) return true;
  const kind = fileFormat(path)?.kind;
  return kind === "image" || kind === "video";
};
