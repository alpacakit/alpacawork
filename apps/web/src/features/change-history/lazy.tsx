import { PendingRegion } from "@/components/ui/loadable";
import { defineLazySurface } from "@/lib/lazy-surface";

export const changeHistoryFaceSurface = defineLazySurface(
  () => import("./ChangeHistoryFace"),
  (mod) => mod.ChangeHistoryFace,
  <PendingRegion pending shape="rows" />,
);

export const LazyChangeHistoryFace = changeHistoryFaceSurface.Surface;
