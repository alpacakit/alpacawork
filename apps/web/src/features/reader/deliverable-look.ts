/** What the deliverable and check stages add to the shared parts. */
import { cn } from "@/lib/utils";

/**
 * A stage's toggles and actions are Buttons standing in a band: 28px there and a control's height under a finger, the
 * reach running on to 44px.
 */
const IN_BAND = "narrow:min-h-(--control) pointer-coarse:min-h-(--control)";
/** One that opens a panel (aria-expanded) stands on the tint as a pressed one does. */
export const OPEN_TINT = "aria-expanded:bg-tint aria-expanded:text-ink aria-expanded:hover:bg-tint aria-expanded:active:bg-tint-strong";
export const STAGE_TOGGLE = cn("touch-target-y", IN_BAND, OPEN_TINT);
/** The same, round an icon alone: as wide as it is tall. */
export const STAGE_ICON = cn("touch-target w-7 flex-none px-0 narrow:w-(--control) pointer-coarse:w-(--control)", IN_BAND);

/** A note on why something was sent back; one that opens its check also takes NG_NOTE_PRESS. */
export const NG_NOTE = "rounded-r-control border-0 border-l-2 border-solid border-(--sent-back) bg-verdict-ng-wash px-3 py-2 text-left text-xs text-ink";
export const NG_NOTE_PRESS = cn(NG_NOTE, "cursor-pointer transition-colors duration-(--motion-fast) ease-out hover:bg-verdict-ng-wash-hover");

/** The face of an artifact or a version at the start of its list row. */
export const ROW_THUMB = "grid h-8 w-10 flex-none place-items-center overflow-hidden rounded-control border border-line bg-well text-micro font-semibold text-muted";
