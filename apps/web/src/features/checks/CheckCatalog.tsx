import { useTranslation } from "react-i18next";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import type { Task } from "@/data/types";
import { useReferenceTask } from "@/data/queries";
import { checkCatalogAddress, type CheckCatalogView } from "@/domain/viewer-target";
import { navigate } from "@/lib/history";
import { defineLazySurface } from "@/lib/lazy-surface";
import { useViewStore } from "@/state/view-store";

const { Surface: CatalogPanel } = defineLazySurface(
  () => import("./CheckCatalogPanel"),
  (module) => module.CheckCatalogPanel,
);

export function CheckCatalog({ task, owner, view }: { task: Pick<Task, "id" | "projectId">; owner: string; view: CheckCatalogView }) {
  const { t } = useTranslation("reader");
  const reference = useReferenceTask(owner, owner !== task.id);
  const source = owner === task.id ? task : reference.task;
  if (source) {
    const destination = checkCatalogAddress(owner, { check: view.check, path: view.path });
    return <CatalogPanel key={destination} className="pane-read" project={source.projectId} view={view}
      onScopeChange={scope => navigate(() => {
        useViewStore.getState().setView(checkCatalogAddress(owner, { ...view, scope }));
      }, { bound: true, write: "over" })} />;
  }
  return <div className="pane-read px-pane py-4">
    {reference.error ? <ReadFailure size="region" what={t("checkCatalog.unread")} error={reference.error} retry={reference.retry} />
      : <RegionSkeleton shape="checkFolders" />}
  </div>;
}
