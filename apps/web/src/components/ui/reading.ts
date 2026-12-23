/* Where the words of a read stand: the reader head, the history rows and a stage beside its history. */

/**
 * Horizontal inset shared by timeline rows and `.day-words` in `reader.css` (from `--history-inset` in `tokens.css`)
 * so day headings, row text, and row disclosures align on one vertical line while row grounds keep breathing room.
 */
export const HISTORY_INSET = "px-(--history-inset)";
/**
 * The head's box, the reader's and the one standing while a task is looked up. On a computer its row is a head's row
 * (`min-h-head`, the app bar's 32px controls at the browser's own text size, growing with the text as the bar does)
 * and stands on the bar's head line, beside the bar (styles.css, Head line): a window keeps its head's room over the
 * row (`pt-head-room`, under the window's margin from the screen's top, `readerBox`), and the full screen, which starts
 * at the screen's top, comes down to the line (`pt-head`), so Expand moves nothing in the row. The path keeps the row's
 * height too. The list steps and frame buttons stay on that line; the path and Back give them room. Under the
 * row is the lower half of the 44px it had (6px), so the title keeps its place under the path. On a phone's sheet the
 * row is 44px under the grip, which the sheet's own finger holds. The row clips only across, so a focused button's
 * ring shows whole. The reader's mode picks the box, not a style sheet's selector on it: a still copy keeps the marks
 * style sheets select on (lib/motion.ts), and a copy is no reader.
 */
export const HEAD_ROW = "min-h-head narrow:min-h-11";
export const ENTRY_ROW = "-mx-1";
/** Split layout shared by deliverable and check stages when their history rail is open. */
export const STAGE_HISTORY_SPLIT = "grid-cols-[minmax(10.5rem,12.5rem)_minmax(0,1fr)]";
