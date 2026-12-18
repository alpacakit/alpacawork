import { create } from "zustand";
import { giveFocusBackLater, openerChain } from "@/lib/focus-return";
import { closeLocalStep, currentLocalStep, currentLocalStepValue, openLocalStep, subscribeLocalStep } from "@/lib/history";

/**
 * The list of checks standing over a task in the reader: the task it stands over, the project whose checks it lists, and
 * a check it opened at with its folder (`path`, the folder a Task's item copied) opened on the way.
 */
export type CheckCatalogPlace = { task: string; project: string; check?: string; path?: string | null };

export const useCheckCatalog = create<{ place: CheckCatalogPlace | null }>(() => ({ place: null }));

/** Where the focus returns even when the disclosure that opened the catalog also closed. */
let opener: readonly Element[] = [];

export function openCheckCatalog(place: CheckCatalogPlace) {
  const focus = openerChain(document.activeElement);
  openLocalStep(() => { opener = focus; }, { catalog: place });
}

export function closeCheckCatalog() {
  const step = currentLocalStep();
  if (step && useCheckCatalog.getState().place) closeLocalStep(step);
}

subscribeLocalStep(() => {
  // This history entry was written by the page; other overlays do not have a catalog payload.
  const place = (currentLocalStepValue() as { catalog?: CheckCatalogPlace } | undefined)?.catalog ?? null;
  const previous = useCheckCatalog.getState().place;
  useCheckCatalog.setState({ place });
  if (previous && !place) {
    const focus = opener;
    opener = [];
    const first = focus[0];
    if (first) giveFocusBackLater(focus, first.ownerDocument.defaultView);
  }
});
