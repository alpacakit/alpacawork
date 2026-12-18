import { useTranslation } from "react-i18next";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useCatalogCheck } from "@/data/checks";
import { ApiError } from "@/data/client";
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
  const target = useCatalogCheck(source?.projectId ?? task.projectId, view.check ?? "", !!source && !!view.check);
  const listed = target.data?.replacement ?? target.data?.check;
  // A deleted check can still link into the catalog at its recorded folder.
  const missing = target.error instanceof ApiError && target.error.code === "not_found";
  if (source && (!view.check || listed || missing)) {
    const destination = checkCatalogAddress(owner, { check: view.check, path: view.path });
    return <CatalogPanel key={destination} project={source.projectId}
      view={listed ? { ...view, check: listed.id, path: listed.path } : view}
      onScopeChange={scope => navigate(() => {
        useViewStore.getState().setView(checkCatalogAddress(owner, { ...view, scope }));
      }, { bound: true, write: "over" })} />;
  }
  const error = source ? target.error : reference.error;
  return <div className="p-4">
    {error ? <ReadFailure what={t("checkCatalog.unread")} error={error} retry={source ? () => target.refetch() : reference.retry} />
      : <RegionSkeleton shape="text" />}
  </div>;
}
