/**
 * The one look of a list's rows: a hairline between two, and what is pressed a rounded ground that hangs past the
 * words' line, clear of the hairlines (`row-ground`).
 */

/** A row's press stretched over the whole row, from the words that take the focus. */
export const ROW_COVER = "focus-cover";

const RULE = "before:absolute before:top-0 before:h-px before:bg-line before:content-[''] first:before:hidden";
/** What is pressed of a row. */
export const LIST_GROUND = "hang row-ground hover:[--row-ground:var(--hover)]";
/** A row pressed as a whole. */
export const LIST_ROW = `${LIST_GROUND} before:inset-x-(--hang) ${RULE}`;
/** The box of a row that holds more than what is pressed (a run and what it opens), with `LIST_GROUND` on the press inside. */
export const LIST_BOX = `relative before:inset-x-0 ${RULE}`;
