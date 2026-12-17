import { defineLazySurface } from "@/lib/lazy-surface";
import { openCatalogAt, useCheckCatalog } from "@/state/check-catalog";

export const checkCatalogSurface = defineLazySurface(
  () => import("./CheckCatalogPanel"),
  (module) => module.CheckCatalog,
);
const LazyCheckCatalog = checkCatalogSurface.Surface;

/**
 * The checks the AI picks a Task's checklist from, standing over the task it was opened from in the reader's own window
 * (on a phone, its sheet): the task's project's own, its parents' and the global ones, folder by folder, each opened to
 * when it is needed, its pass condition, how it is checked and the tasks it came from. Back (and Escape) is the task again,
 * where it was. Read only: an AI registers checks, and a person asks the coordinator to change one.
 */
export function CheckCatalogLayer({ task }: { task: string }) {
  const place = useCheckCatalog((state) => openCatalogAt(state.place, task));
  if (!place) return null;
  return <LazyCheckCatalog key={`${place.project}/${place.check ?? ""}`} place={place} />;
}
