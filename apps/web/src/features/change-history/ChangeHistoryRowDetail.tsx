import type { HistoryEntry, HistoryRestoreInput, HistoryValue } from "@alpacawork/contract";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { TaskId } from "@/components/ui/task-id";
import { useProjects } from "@/data/queries";
import { automationRunAddress, checkCatalogAddress, deliverableAddress } from "@/domain/viewer-target";
import { ExternalLinkLine } from "@/features/reader/ExternalLinkLine";
import { useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { useChangeHistoryDetail } from "./data";
import { fieldLabel, formatActor, formatDiffValue, formatEntryClock, gitStatusLabel, kindLabel } from "./format";
import { openChangeHistoryDetailTab } from "./open";

export function ChangeHistoryRowDetail({
  entry,
  relatedEntries,
  onSelectEntry,
  onRequestRestore,
}: {
  entry: HistoryEntry;
  relatedEntries: readonly HistoryEntry[];
  onSelectEntry: (seq: number) => void;
  onRequestRestore: (request: HistoryRestoreInput, anchor: HistoryEntry) => void;
}) {
  const { t, i18n } = useTranslation("changes");
  const detailQuery = useChangeHistoryDetail(entry.seq, true);
  const projects = useProjects();
  const activeProject = useViewStore((state) => state.project);

  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.title])),
    [projects],
  );

  if (detailQuery.isError) {
    return (
      <div data-change-detail={entry.seq} className="border-t border-rule bg-well/60 px-3 py-3">
        <ReadFailure what={t("detail.failed")} error={detailQuery.error} retry={() => void detailQuery.refetch()} />
      </div>
    );
  }

  if (detailQuery.isPending || !detailQuery.data) {
    return (
      <div data-change-detail-loading={entry.seq} className="border-t border-rule bg-well/60 px-3 py-3">
        <RegionSkeleton shape="rows" />
      </div>
    );
  }

  const detail = detailQuery.data;
  const git = detail.git;
  const affectedNames = (detail.affectedProjects ?? []).map((id) => projectNames.get(id) ?? id);
  const projectForCheck = entry.project ?? activeProject ?? projects[0]?.id ?? null;

  const openLinkedTarget = () => {
    if (entry.target.kind === "check") {
      if (!projectForCheck) return;
      openChangeHistoryDetailTab(
        checkCatalogAddress(projectForCheck, { check: entry.target.id }),
        `${entry.target.id} · ${entry.title}`,
      );
      return;
    }
    if (entry.target.kind === "automation") {
      openChangeHistoryDetailTab(automationRunAddress(entry.target.id), entry.title);
      return;
    }
    if (entry.target.kind === "project-policy") {
      useDialogStore.getState().openProject(entry.target.id);
      return;
    }
    if (entry.target.kind === "git" && git?.deliverable) {
      openChangeHistoryDetailTab(
        deliverableAddress(git.deliverable, { version: git.version, part: git.part }),
        `${git.ref} · ${entry.title}`,
      );
    }
  };

  const canOpenTarget =
    (entry.target.kind === "check" && Boolean(projectForCheck)) ||
    entry.target.kind === "automation" ||
    entry.target.kind === "project-policy" ||
    (entry.target.kind === "git" && Boolean(git?.deliverable));

  const openTargetLabel =
    entry.target.kind === "check"
      ? t("detail.openCheck")
      : entry.target.kind === "automation"
        ? t("detail.openAutomation")
        : entry.target.kind === "project-policy"
          ? t("detail.openProjectPolicy")
          : t("detail.openDeliverable");

  return (
    <div
      data-change-detail={entry.seq}
      className="space-y-3 border-t border-rule bg-well/60 px-3.5 py-3 text-sm text-ink narrow:px-3"
    >
      {/* Factual metadata row: actor, target ID, live version, affected projects, Git ref/status */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
        <span className="font-mono tabular-nums text-soft">{entry.target.id}</span>
        <span>{t("detail.actor", { actor: formatActor(entry.actor, t) })}</span>
        {entry.project && (
          <span>{t("detail.project", { project: projectNames.get(entry.project) ?? entry.project })}</span>
        )}
        {detail.liveVersion && (
          <Tag data-change-live-version>{t("detail.liveVersion", { version: detail.liveVersion })}</Tag>
        )}
        {git && (
          <>
            <span data-change-git-ref className="font-mono text-ink">{git.ref}</span>
            <Tag data-change-git-status>{gitStatusLabel(t, git.status)}</Tag>
            {git.branch && <span className="font-mono text-soft">{git.branch}</span>}
          </>
        )}
        {entry.task && (
          <button
            type="button"
            data-change-task-link={entry.task}
            onClick={() => useViewStore.getState().openTask(entry.task!, { reader: true })}
            className="inline-flex cursor-pointer items-center gap-1 rounded-xs px-1 py-0.5 text-xs text-ink underline underline-offset-2 hover:bg-hover narrow:min-h-9"
          >
            <span>{t("detail.task")}</span>
            <TaskId id={entry.task} />
          </button>
        )}
      </div>

      {/* Inline before/after diff table */}
      {detail.changes.length > 0 ? (
        <DiffList changes={detail.changes} />
      ) : (
        <p className="m-0 text-xs text-muted">{t("diff.noFieldChanges")}</p>
      )}

      {/* Affected projects notice (strictly from server data) */}
      {affectedNames.length > 0 && (
        <p data-change-affected-projects className="m-0 text-xs text-muted">
          {t("detail.affectedProjects", { projects: affectedNames.join(t("join")) })}
        </p>
      )}

      {/* External Git URL via existing ExternalLinkLine pattern */}
      {git?.url && (
        <div data-change-git-url className="flex flex-wrap items-center gap-2">
          <ExternalLinkLine href={git.url} />
        </div>
      )}

      {/* Factual Git note: file reverts are handled in Git, not overwritten by app settings restore */}
      {entry.target.kind === "git" && (
        <p data-change-git-note className="m-0 text-xs text-muted">
          {t("detail.gitNote")}
        </p>
      )}

      {/* Sibling changes linked to the same task */}
      {relatedEntries.length > 0 && (
        <div data-change-related className="border-t border-rule/80 pt-2">
          <p className="m-0 mb-1.5 text-xs font-medium text-muted">
            {t("detail.relatedTitle", { count: relatedEntries.length })}
          </p>
          <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
            {relatedEntries.map((related) => (
              <li key={related.seq}>
                <button
                  type="button"
                  onClick={() => onSelectEntry(related.seq)}
                  className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm border border-line bg-bg px-2 py-1 text-xs text-ink hover:bg-hover narrow:min-h-9"
                >
                  <span className="flex-none text-soft tabular-nums">
                    {formatEntryClock(related.at, i18n.language)}
                  </span>
                  <span className="flex-none text-muted">{kindLabel(t, related.target.kind)}</span>
                  <span className="min-w-0 truncate">{related.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Action footer */}
      <div className="flex flex-wrap items-center gap-2 border-t border-rule/80 pt-2.5">
        {entry.target.kind !== "git" && (
          <Button
            type="button"
            variant="outline"
            data-change-restore-undo={entry.seq}
            className="narrow:min-h-10"
            onClick={() => onRequestRestore({ seq: entry.seq, mode: "undo" }, entry)}
          >
            {t("detail.restoreUndo")}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          data-change-restore-point={entry.seq}
          className="narrow:min-h-10"
          onClick={() => onRequestRestore({ seq: entry.seq, mode: "point" }, entry)}
        >
          {t("detail.restorePoint")}
        </Button>
        {canOpenTarget && (
          <Button
            type="button"
            variant="ghost"
            data-change-open-target={entry.seq}
            className="ms-auto gap-1.5 narrow:ms-0 narrow:min-h-10"
            onClick={openLinkedTarget}
          >
            <Icon name="externalLink" className="size-3.5 flex-none" />
            <span>{openTargetLabel}</span>
          </Button>
        )}
      </div>
    </div>
  );
}

function DiffList({ changes }: { changes: readonly HistoryValue[] }) {
  const { t, i18n } = useTranslation("changes");
  return (
    <div data-change-diff-list className="overflow-hidden rounded-md border border-line bg-bg">
      <div
        aria-hidden="true"
        className="grid grid-cols-[minmax(7rem,10rem)_minmax(0,1fr)_minmax(0,1fr)] border-b border-rule bg-well/70 text-xs font-medium text-muted narrow:hidden"
      >
        <div className="px-2.5 py-1.5">{t("diff.field")}</div>
        <div className="border-s border-rule px-2.5 py-1.5">{t("diff.before")}</div>
        <div className="border-s border-rule px-2.5 py-1.5">{t("diff.after")}</div>
      </div>
      <div className="divide-y divide-rule">
        {changes.map((change, index) => (
          <div
            key={`${change.label}-${index}`}
            data-change-diff-row={change.label}
            className="grid grid-cols-[minmax(7rem,10rem)_minmax(0,1fr)_minmax(0,1fr)] text-xs narrow:grid-cols-1"
          >
            <div className="px-2.5 py-2 font-medium text-muted [overflow-wrap:anywhere] narrow:bg-well/50 narrow:py-1.5">
              {fieldLabel(t, change.label)}
            </div>
            <div
              data-change-diff-before
              className="border-s border-rule bg-diff-del/60 px-2.5 py-2 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink narrow:border-s-0 narrow:border-t"
            >
              <span className="mb-0.5 hidden text-xs font-medium text-muted narrow:block">
                {t("diff.before")}
              </span>
              <span className={change.before === null || change.before === "" ? "text-soft" : undefined}>
                {formatDiffValue(change, "before", t, i18n.language)}
              </span>
            </div>
            <div
              data-change-diff-after
              className="border-s border-rule bg-diff-add/60 px-2.5 py-2 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink narrow:border-s-0 narrow:border-t"
            >
              <span className="mb-0.5 hidden text-xs font-medium text-muted narrow:block">
                {t("diff.after")}
              </span>
              <span className={change.after === null || change.after === "" ? "text-soft" : undefined}>
                {formatDiffValue(change, "after", t, i18n.language)}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
