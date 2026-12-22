/* The boxes the coordinator stands in; the phone shell draws the same ones while it loads. */

/** Column slot placing the coordinator input below LeftColumn's list. */
export const COORDINATOR_COLUMN_SLOT = "relative col-start-1 row-start-2 mt-2 min-w-0";
/** Viewport foot anchor and solid ground for the phone coordinator input. */
export const COORDINATOR_VIEWPORT_FOOT = "fixed inset-x-0 bottom-[var(--coordinator-viewport-foot,0px)] px-(--list-line) pb-[max(0.5rem,var(--screen-foot))] before:pointer-events-auto before:absolute before:inset-0 before:-z-10 before:bg-(--foot-ground) before:content-['']";
/** The fold row sits on solid ground, with a fade just above its measured clearance. */
export const COORDINATOR_VIEWPORT_FADE = "after:absolute after:inset-x-0 after:bottom-full after:-z-10 after:h-[calc(var(--coordinator-notice-room,0px)+var(--foot-gap))] after:bg-[linear-gradient(transparent,var(--foot-ground)_var(--foot-gap))] after:content-['']";
/** Shared frame for the folded coordinator status button and its phone loading skeleton. */
export const COORDINATOR_PILL_FRAME = "flex h-9 max-w-full items-center gap-2 whitespace-nowrap rounded-control border border-lit-line bg-raised px-3 text-sm";
/** Shared box frame for the folded phone coordinator capsule and its loading skeleton. */
export const COORDINATOR_CAPSULE_FRAME = "flex min-h-12 items-center rounded-box border border-lit-line surface-raised p-1 text-sm text-ink focus-within:border-muted";
