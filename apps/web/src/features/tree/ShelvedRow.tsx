import { isDatedRead } from '@/data/read-model';
import { useSteadySend } from "@/data/send-wait";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { OpeningBody, useOpening } from "@/components/ui/disclosure";
import { ProjectTile } from "@/components/ui/project-tile";
import { SectionHead } from "./SectionHead";
import { useClosedCounts, useReadState, useWorkspaceInfo, useWriteDisabled } from "@/data/queries";
import { basisForRead } from "@/data/connection";
import { useViewStore } from "@/state/view-store";
import { resources } from "@/data/resources";
import { usePageSentinel } from "@/data/page-sentinel";
import { useRestore } from "@/features/forms/lifecycle";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { PageReadFailure } from "./PageReadFailure";

/**
 * "Archived n" at the end of the list: archived projects (with their mark) and tasks, each with
 * Restore. Deleted ones are not listed, nor what is inside an archived project: it comes back with the project.
 * The rows are the page's own: an archived project is no project of the workspace, so the workspace's rows never hold
 * it. Restoring is checked against that page and the hash on screen.
 */
export function ShelvedRow() {
  const { t } = useTranslation("tree");
  const root = useWorkspaceInfo((info) => info.root);
  // Of the project in view (its nested projects' included) or of every project, as the index counts them.
  const project = useViewStore((state) => state.project);
  const counts = useClosedCounts();
  const [open, setOpen] = useState(false), opening = useOpening(open);
  const options = resources.shelved(root, project);
  const page = useInfiniteQuery({ ...options, enabled: open });
  // A list kept as of an earlier time (its Query obsolete while shown) lists its own rows under its time; none can be
  // restored from it (Done uses the same retained read).
  const read = useReadState(options.queryKey);
  const dated = isDatedRead(read.assessment);
  const rows = page.data?.pages.flatMap((part) => part.rows) ?? [];
  const sentinel = useRef<HTMLLIElement>(null);
  usePageSentinel(sentinel, page);
  const steady = useSteadySend(useWriteDisabled(options.queryKey));
  const restore = useRestore();
  // Restored, and still on this page until the list is read again.
  const restored = restore.isSuccess ? restore.variables.expectedTaskHash : null;
  if (!counts.shelved) return null;
  // A section of the list like the ones over it, folded until asked for.
  return (
    <section data-shelved>
      <SectionHead id="shelved" variant="quiet" name={t("shelved.name")} count={counts.shelved} open={open} onToggle={() => setOpen(!open)} />
      <OpeningBody opening={opening} swap="">
      <ul className="m-0 list-none px-pane py-0 text-sm text-muted">
        {rows.map((task) => (
          <li key={task.id} className="flex items-center gap-2 py-1" data-dated={dated || undefined}>
            {task.color && <ProjectTile name={task.title} color={task.color} size={16} label={t("shelved.project")} />}
            <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-muted" title={task.title}>{task.title}</span>
            <Button variant="outline" size="small" disabled={steady.disabled || dated || restore.isPending || restored === task.hash}
              onClick={steady.press(() => restore.mutate({ id: task.id, expectedTaskHash: task.hash, basis: basisForRead(options.queryKey) }))}>{t("shelved.restore")}</Button>
          </li>
        ))}
        <li ref={sentinel} className="list-none text-xs" data-shelved-tail>
          {(page.isPending && page.isFetching || page.isFetchingNextPage) && <RegionSkeleton shape="rows" />}
          <PageReadFailure page={page} read={read} className="py-1" />
        </li>
      </ul>
      </OpeningBody>
    </section>
  );
}
