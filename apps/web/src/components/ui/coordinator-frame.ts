/* The boxes the coordinator stands in; the phone shell draws the same ones while it loads. */

/** Column slot placing the coordinator input below LeftColumn's list. */
export const COORDINATOR_COLUMN_SLOT = "relative col-start-1 row-start-2 mt-2 min-w-0";
/** Viewport foot anchor and solid ground for the phone coordinator input. */
export const COORDINATOR_VIEWPORT_FOOT = "fixed inset-x-0 bottom-[var(--coordinator-viewport-foot,0px)] px-(--list-line) pb-[max(0.5rem,var(--screen-foot))] before:pointer-events-auto before:absolute before:inset-0 before:-z-10 before:bg-(--foot-ground) before:content-['']";
/** What scrolls fades into the input's ground just over it. The fold row above has no ground: only its buttons cover what scrolls. */
export const COORDINATOR_VIEWPORT_FADE = "after:absolute after:inset-x-0 after:bottom-full after:-z-10 after:h-(--foot-gap) after:bg-linear-to-b after:from-transparent after:to-(--foot-ground) after:content-['']";
/** Shared frame for the folded coordinator status button and its phone loading skeleton. */
export const COORDINATOR_PILL_FRAME = "flex h-9 max-w-full items-center gap-2 whitespace-nowrap rounded-control border border-lit-line bg-raised px-3 text-sm";
/** Shared box frame for the folded phone coordinator capsule and its loading skeleton. */
export const COORDINATOR_CAPSULE_FRAME = "flex min-h-12 items-center frame-box-1 frame-lined border-lit-line surface-raised text-sm text-ink focus-within:border-muted";
/**
 * The conversation's list (CoordinatorThread), and its shape while it is read: the rail runs through each row's gutter,
 * its 1px line from 7px in (--rail, its left edge), so it stays on whole pixels. The line between two rows is the lower
 * one's. The sheet's lines count from the surface's outer edge, so a framed surface's edge (--surface-edge) comes out of
 * the list's own padding.
 */
export const COORDINATOR_THREAD = "pane-sheet relative m-0 list-none [&>li+li]:border-t [&>li+li]:border-line px-(--words) pt-1 pb-2 [--words:calc(var(--pane-inset)-var(--surface-edge,0px))] [--gutter:--spacing(6)] [--rail:7px] [--rail-nudge:0.5px] before:absolute before:top-5 before:bottom-5 before:left-[calc(var(--words)+var(--rail))] before:w-px before:bg-line";
/**
 * What stands alone in a conversation with nothing else to show, in the middle of it both ways: 100cqh is the
 * conversation's scrolling area, a size container meanwhile (CoordinatorCard), less its head (--pane-head) and 20px,
 * a little more than the list's own 12px round it, so it fills the area without scrolling.
 */
export const COORDINATOR_MIDDLE = "flex min-h-[calc(100cqh-var(--pane-head,1.25rem)-1.25rem)] items-center justify-center";
