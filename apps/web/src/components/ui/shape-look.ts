/**
 * The looks a screen's part and its loading shape (skeleton.tsx) both wear, so that what is read lands where its shape
 * stood. They stand apart from both: a part does not take its look from a placeholder, nor a placeholder load the part.
 */

/** The frame of a segmented band with icons (Seg's `iconBand`) and of its choices. */
export const SEG_BAND = "frame-box-0.5 frame-lined border-line bg-well";
export const SEG_BAND_CHOICE = "justify-center rounded-inner narrow:min-h-8 pointer-coarse:min-h-8";

/** A group's heading band (SectionHead): the first, a later one, and what is pressed in
 *  it. A phone's heading is pressed on room that reaches up, so its words sit under the middle. */
export const SECTION_BAND = "flex h-8 items-baseline-last pb-1.5 narrow:h-11 narrow:items-center narrow:pb-0";
export const SECTION_BAND_LATER = "h-12 pt-4 narrow:h-13 narrow:pt-2";
export const SECTION_PRESS = "narrow:min-h-11 narrow:pt-3 narrow:pb-0.5";

/** An automation's row in the list: the row, and its project's mark beside its lines. */
export const AUTOMATION_ROW = "flex items-center gap-3 py-2 narrow:gap-2";
export const AUTOMATION_ROW_GRID = "grid min-w-0 flex-1 grid-cols-[var(--lead)_minmax(0,1fr)] items-baseline gap-x-2 gap-y-0.5";

/** The columns of a change's line (LineRow): its mark, what changed, who made it so
 *  (under what changed, or beside it where the list is wide), when. */
export const LINE_GRID = "grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-0.5 py-2 @2xl/changes:grid-cols-[auto_minmax(0,3fr)_minmax(0,2fr)_auto]";
export const LINE_NAME_OVER = "col-span-2 @2xl/changes:col-span-1";
export const LINE_UNDER = "col-start-2 row-start-2 flex min-w-0 items-baseline gap-2 text-xs text-soft @2xl/changes:col-start-3 @2xl/changes:row-start-1 @2xl/changes:ps-4";
export const LINE_TIME = "col-start-3 text-xs text-soft tabular-nums @2xl/changes:col-start-4 @2xl/changes:row-start-1";
