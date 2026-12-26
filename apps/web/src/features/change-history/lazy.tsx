import { PendingRegion } from "@/components/ui/loadable";
import { defineLazySurface } from "@/lib/lazy-surface";

export const changeHistoryFaceSurface = defineLazySurface(
  () => import("./ChangeHistoryFace"),
  (mod) => mod.ChangeHistoryFace,
  <PendingRegion pending shape="rows" />,
);

export const LazyChangeHistoryFace = changeHistoryFaceSurface.Surface;

export const taskChangesSurface = defineLazySurface(
  () => import("./TaskChangesTab"),
  (mod) => mod.TaskChangesTab,
  <PendingRegion pending shape="rows" />,
);

export const changeListSurface = defineLazySurface(
  () => import("./TaskChangesTab"),
  (mod) => mod.ChangeListTab,
  <PendingRegion pending shape="rows" />,
);

export const taskGroupSurface = defineLazySurface(
  () => import("./TaskChangesTab"),
  (mod) => mod.TaskGroupTab,
  <PendingRegion pending shape="rows" />,
);
