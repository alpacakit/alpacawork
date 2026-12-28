import type { CheckStatus } from "@alpacawork/contract";
import type { IconName } from "./icon";

/** An item's state in the colour the rest of the screen gives it: passed, sent back, still to check, set aside. */
export const CHECK_TONE = { ok: "text-done", ng: "text-(--sent-back)", unchecked: "text-ink", excluded: "text-muted" } as const satisfies Record<CheckStatus, string>;
/** Drawn as one family with the task states (done, to do): a ring, and what became of the check inside it. */
export const CHECK_MARK = { ok: "done", ng: "failed", unchecked: "todo", excluded: "setAside" } as const satisfies Record<CheckStatus, IconName>;
/**
 * A catalog row unfolds as a whole. Its marks stay aligned to the first line of the text. The padding centres
 * one line in the row's height. Its sides and ground come from where it stands (`row-press` in a framed list, `hang row-lit` on the pane's line).
 */
export const CHECK_LINE = "flex min-w-0 items-start gap-2 py-[calc((--spacing(10)-1lh)/2)] text-left text-soft active:[--row-ground:var(--press)] narrow:py-[calc((--spacing(11)-1lh)/2)]";
/** What is left to do first: NG, then still to check, then passed, then set aside; otherwise in the order they were added. */
export const CHECK_RANK = { ng: 0, unchecked: 1, ok: 2, excluded: 3 } as const satisfies Record<CheckStatus, number>;

/** A check's own words and the explanation of its verdict, in History and beside the work it judged. */
export const CHECK_TITLE = "min-w-0 wrap-anywhere text-sm text-pretty";
export const CHECK_REASON = "min-w-0 wrap-anywhere text-xs text-pretty";
export const CHECK_ID = "font-mono text-soft tabular-nums";
