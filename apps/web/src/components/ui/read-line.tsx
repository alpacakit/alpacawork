import { useState } from "react";
import { DisclosureChevron } from "./disclosure";
import { useWaited } from "./loadable";

/**
 * Opened, a line unfolds once what it holds is read (or could not be), moving once to its whole height rather than to a
 * placeholder and on again when the words arrive. Its chevron turns at once; a read that goes past the unseen wait shows
 * as the turning ring in the chevron's place (`waited`, for a mark drawn otherwise), so the press is seen to be taken.
 */
export function useReadLine(open: boolean, waiting: boolean) {
  const busy = open && waiting, waited = useWaited(busy);
  return { shown: open && !waiting, busy, waited, mark: <DisclosureChevron open={open} busy={waited} /> };
}

/**
 * Whether the first drawing of what an opened line holds still waits for it to be `read` (or to have failed). Once drawn,
 * it waits for nothing more until it is closed: a failure asked again, or another thing shown in its place, is what it
 * holds changing.
 */
export function useFirstWait(open: boolean, read: boolean) {
  const [drawn, setDrawn] = useState(false), draws = open && (drawn || read);
  if (drawn !== draws) setDrawn(draws);
  return !draws;
}
