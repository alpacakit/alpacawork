import type { CheckStatus } from "@alpacawork/contract";
import type { IconName } from "./icon";

/** An item's state in the colour the rest of the screen gives it: passed, sent back, being checked, still to check, set aside. */
export const CHECK_TONE = { ok: "text-done", ng: "text-(--sent-back)", checking: "text-working", unchecked: "text-ink", excluded: "text-muted" } as const satisfies Record<CheckLook, string>;
/** Drawn as one family with the task states (done, to do): a circle, and what became of the check inside it. */
export const CHECK_MARK = { ok: "done", ng: "failed", checking: "underway", unchecked: "todo", excluded: "setAside" } as const satisfies Record<CheckLook, IconName>;
/**
 * A catalog row unfolds as a whole. Its marks stay aligned to the first line of the text. The padding centres
 * one line in the row's height. Its sides and ground come from where it stands (`row-press` in a framed list, `hang row-lit` on the pane's line).
 */
export const CHECK_LINE = "flex min-w-0 items-start gap-2 py-[calc((--spacing(10)-1lh)/2)] text-left text-soft active:[--row-ground:var(--press)] narrow:py-[calc((--spacing(11)-1lh)/2)]";
/** What is left to do first: NG, then being checked, then still to check, then passed, then set aside; otherwise in the order they were added. */
export const CHECK_RANK = { ng: 0, checking: 1, unchecked: 2, ok: 3, excluded: 4 } as const satisfies Record<CheckLook, number>;
/** The reason of a verdict, or words flagged for one: a line of its colour down the start, on its wash. Padding comes from where it stands. */
export const VERDICT_NOTE = {
  ng: "rounded-e-control border-s-2 border-(--sent-back) bg-verdict-ng-wash",
  ok: "rounded-e-control border-s-2 border-done bg-verdict-ok-wash",
} as const;
/** Where a check stands in a list. An NG keeps its place while it is looked at again, so that no row leaves and comes back round one check. */
export const checkRank = (status: CheckStatus, checking: string | undefined) => CHECK_RANK[status === "ng" ? status : lookOf(status, checking)];

/** What a list of checks says of one: its state, or that it is being checked now. */
export type CheckLook = CheckStatus | "checking";
/**
 * What a check is said to be, by its mark and by every count and bar it is in: an OK stands while it is looked at again,
 * and one not passed yet is being checked, an NG too. `checking` is the Run that checks it now.
 */
export const lookOf = <Status extends CheckStatus>(status: Status, checking: string | undefined): Status | "checking" => checking && (status === "unchecked" || status === "ng") ? "checking" : status;
/** How many of a list's checks are said to be each. */
export function countLooks(checks: Iterable<{ status: CheckStatus; checking?: string | undefined }>): Record<CheckLook, number> {
  const counts = { ok: 0, ng: 0, checking: 0, unchecked: 0, excluded: 0 };
  for (const { status, checking } of checks) counts[lookOf(status, checking)]++;
  return counts;
}

/** A check's own words and the explanation of its verdict, in History and beside the work it judged. */
export const CHECK_TITLE = "min-w-0 wrap-anywhere text-sm text-pretty";
export const CHECK_REASON = "min-w-0 wrap-anywhere text-xs text-pretty";
export const CHECK_ID = "font-mono text-soft tabular-nums";
