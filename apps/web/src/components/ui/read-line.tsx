import { DisclosureChevron } from "./disclosure";
import { useWaited } from "./loadable";

/**
 * Opened, a line unfolds once what it holds is read (or could not be), moving once to its whole height rather than to a
 * placeholder and on again when the words arrive. Its chevron turns at once; a read that goes past the unseen wait shows
 * as the turning ring in the chevron's place, so the press is seen to be taken.
 */
export function useReadLine(open: boolean, waiting: boolean) {
  const busy = open && waiting;
  return { shown: open && !waiting, busy, mark: <DisclosureChevron open={open} busy={useWaited(busy)} /> };
}
