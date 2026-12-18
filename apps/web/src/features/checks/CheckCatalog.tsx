import { useTranslation } from "react-i18next";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import type { Task } from "@/data/types";
import { useReferenceTask } from "@/data/queries";
import { checkCatalogAddress, type CheckCatalogView } from "@/domain/viewer-target";
import { defineLazySurface } from "@/lib/lazy-surface";

const { Surface: CatalogPanel } = defineLazySurface(
  () => import("./CheckCatalogPanel"),
  (module) => module.CheckCatalogPanel,
);

export function CheckCatalog({ task, owner, view }: { task: Task; owner: string; view: CheckCatalogView }) {
  const { t } = useTranslation("reader");
  const reference = useReferenceTask(owner, owner !== task.id);
  const source = owner === task.id ? task : reference.task;
  if (source) {
    return <CatalogPanel key={checkCatalogAddress(owner, view)} project={source.projectId} view={view} />;
  }
  return <div className="p-4">
    {reference.error ? <ReadFailure what={t("checkCatalog.unread")} error={reference.error} retry={reference.retry} />
      : <RegionSkeleton shape="text" />}
  </div>;
}
