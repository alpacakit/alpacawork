import type { CheckStatus } from "@alpacawork/contract";
import type { IconName } from "./icon";

const ROW = "group/row focus-inset hang flex min-w-0 gap-2 text-left hover:text-ink";
/** An item's state in the colour the rest of the screen gives it: passed, sent back, still to check, set aside. */
export const CHECK_TONE = { ok: "text-done", ng: "text-(--sent-back)", unchecked: "text-ink", excluded: "text-muted" } as const satisfies Record<CheckStatus, string>;
/** Drawn as one family with the task states (done, to do): a ring, and what became of the check inside it. */
export const CHECK_MARK = { ok: "done", ng: "failed", unchecked: "todo", excluded: "setAside" } as const satisfies Record<CheckStatus, IconName>;
/**
 * A line of a list of checks (a Task's, or the list of checks to reuse), pressed whole to unfold: each part sits on the
 * first line of the words, so a line that unfolds to its whole text keeps its marks where they were; the padding centres
 * one line in the row's height. Its ground and ring reach out past the words, which stay on the pane's line.
 */
export const CHECK_LINE = `${ROW} items-start py-[calc((--spacing(8)-1lh)/2)] text-soft narrow:py-[calc((--spacing(11)-1lh)/2)]`;
/** Under a line of checks, what it holds when unfolded: a well, so it reads as this line's and ends before the next line starts. */
export const CHECK_WELL = "flex flex-col gap-3 rounded-control px-3 py-2";
/** What is left to do first: NG, then still to check, then passed, then set aside; otherwise in the order they were added. */
export const CHECK_RANK = { ng: 0, unchecked: 1, ok: 2, excluded: 3 } as const satisfies Record<CheckStatus, number>;
