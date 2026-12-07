import { create } from "zustand";
import { giveFocusBack } from "@/lib/focus-return";
import { readerShows, useViewStore } from "./view-store";

/**
 * The list of checks standing over a task in the reader: the task it stands over, the project whose checks it lists, and
 * a check it opened at with its folder (`path`, the folder a Task's item copied) opened on the way. Opened from a
 * checklist in the viewer, it stands over that checklist.
 */
export type CheckCatalogPlace = { task: string; project: string; check?: string; path?: string | null; over?: "checklist" };

export const useCheckCatalog = create<{ place: CheckCatalogPlace | null }>(() => ({ place: null }));

/** What had the focus when the list opened, given it back when the list closes. */
let opener: HTMLElement | null = null;

export function openCheckCatalog(place: CheckCatalogPlace) {
  const active = document.activeElement;
  opener = active instanceof HTMLElement && active !== document.body ? active : null;
  useCheckCatalog.setState({ place });
}

/** Back to the task under it, the focus on what opened the list (`refocus`: unless the list closed for another task). */
export function closeCheckCatalog(refocus = true) {
  if (!useCheckCatalog.getState().place) return;
  useCheckCatalog.setState({ place: null });
  const back = opener;
  opener = null;
  if (refocus && back) back.ownerDocument.defaultView?.requestAnimationFrame(() => giveFocusBack([back]));
}

// The list belongs to the task it was opened over: another task, or the reader closing, closes it.
useViewStore.subscribe((state, before) => {
  if (readerShows(state) !== readerShows(before) || state.reader.pane !== before.reader.pane
    || state.view !== before.view && useCheckCatalog.getState().place?.over === "checklist") closeCheckCatalog(false);
});
