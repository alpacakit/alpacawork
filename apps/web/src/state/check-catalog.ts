import { create } from "zustand";
import { giveFocusBackLater, openerChain } from "@/lib/focus-return";
import { readerShows, useViewStore } from "./view-store";

/**
 * The list of checks standing over a task in the reader: the task it stands over, the project whose checks it lists, and
 * a check it opened at with its folder (`path`, the folder a Task's item copied) opened on the way.
 */
export type CheckCatalogPlace = { task: string; project: string; check?: string; path?: string | null };

export const useCheckCatalog = create<{ place: CheckCatalogPlace | null }>(() => ({ place: null }));

/** The open catalog when it is drawn for `task`'s surface, else null. */
export function openCatalogAt(place: CheckCatalogPlace | null, task: string | null | undefined): CheckCatalogPlace | null {
  return place && task && place.task === task ? place : null;
}

/** Where the focus returns even when the disclosure that opened the catalog also closed. */
let opener: readonly Element[] = [];

export function openCheckCatalog(place: CheckCatalogPlace) {
  opener = openerChain(document.activeElement);
  useCheckCatalog.setState({ place });
}

/** Back to the task under it, the focus on what opened the list (`refocus`: unless the list closed for another task). */
export function closeCheckCatalog(refocus = true) {
  if (!useCheckCatalog.getState().place) return;
  useCheckCatalog.setState({ place: null });
  const back = opener;
  opener = [];
  const first = back[0];
  if (refocus && first) giveFocusBackLater(back, first.ownerDocument.defaultView);
}

// Return focus when Back closes the view under the catalog. A different task or pane owns its own focus.
useViewStore.subscribe((state, before) => {
  if (readerShows(state) !== readerShows(before) || state.reader.pane !== before.reader.pane) closeCheckCatalog(false);
  else if (state.view !== before.view) closeCheckCatalog(state.view === null);
});
