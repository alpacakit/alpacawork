import type { HistoryEntry, HistoryRestoreInput, HistoryValue } from "@alpacawork/contract";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { TaskId } from "@/components/ui/task-id";
import { useProjects } from "@/data/queries";
import { automationRunAddress, checkCatalogAddress, deliverableAddress } from "@/domain/viewer-target";
import { DiffBlock } from "@/features/reader/diff/DiffBlock";
import { ExternalLinkLine } from "@/features/reader/ExternalLinkLine";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { useChangeHistoryDetail } from "./data";
import {
  actionLabel,
  buildCodeDiff,
  displayGitRef,
  fieldLabel,
  formatActor,
  formatDiffValue,
  formatEntryClock,
  formatVersionNumber,
  gitStatusLabel,
  historyEntryTitle,
  kindLabel,
  modelRuleTargetLabel,
  targetOpenIcon,
} from "./format";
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
  const { t } = useTranslation("changes");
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
  const gitRef = git ? displayGitRef(entry, git) : null;
  const affectedNames = (detail.affectedProjects ?? []).map((id) => projectNames.get(id) ?? id);
  const projectForCheck = entry.project ?? activeProject ?? projects[0]?.id ?? null;
  // A check catalog folder is recorded with its path as the target ID (it starts with `/`).
  const isFolderEntry = entry.target.kind === "check" && entry.target.id.startsWith("/");
  const isModelRule = entry.target.kind === "model-rule";
  const isGlobalApproval = entry.target.kind === "automation-approval" && entry.target.id === "global";

  const openLinkedTarget = () => {
    if (entry.target.kind === "check") {
      if (!projectForCheck || isFolderEntry) return;
      openChangeHistoryDetailTab(
        checkCatalogAddress(projectForCheck, { check: entry.target.id }),
      );
      return;
    }
    if (entry.target.kind === "automation") {
      openChangeHistoryDetailTab(automationRunAddress(entry.target.id));
      return;
    }
    if (entry.target.kind === "project-policy") {
      useDialogStore.getState().openProject(entry.target.id);
      return;
    }
    if (entry.target.kind === "automation-approval") {
      if (entry.project) useDialogStore.getState().openProject(entry.project);
      else openSettings("general");
      return;
    }
    if (entry.target.kind === "model-rule") {
      openSettings("models");
      return;
    }
    if (entry.target.kind === "git" && git?.deliverable) {
      openChangeHistoryDetailTab(
        deliverableAddress(git.deliverable, { version: git.version, part: git.part }),
      );
    }
  };

  const canOpenTarget =
    (entry.target.kind === "check" && Boolean(projectForCheck) && !isFolderEntry) ||
    entry.target.kind === "automation" ||
    entry.target.kind === "project-policy" ||
    entry.target.kind === "automation-approval" ||
    entry.target.kind === "model-rule" ||
    (entry.target.kind === "git" && Boolean(git?.deliverable));

  const openTargetLabel =
    entry.target.kind === "check"
      ? t("detail.openCheck")
      : entry.target.kind === "automation"
        ? t("detail.openAutomation")
        : entry.target.kind === "project-policy"
          ? t("detail.openProjectPolicy")
          : entry.target.kind === "automation-approval"
            ? t(entry.project ? "detail.openProjectPolicy" : "detail.openGeneralSettings")
            : entry.target.kind === "model-rule"
            ? t("detail.openModelSettings")
            : t("detail.openDeliverable");

  const reason = detail.reason;
  const reasonStatus = reason?.status ?? "missing";
  const sameOperation = (detail.relatedEntries ?? []).filter((related) => related.seq !== entry.seq);
  const sameOperationSeqs = new Set(sameOperation.map((related) => related.seq));
  const taskRelated = relatedEntries.filter((related) => !sameOperationSeqs.has(related.seq));

  return (
    <div
      data-change-detail={entry.seq}
      className="space-y-3 border-t border-rule bg-well/60 px-3.5 py-3 text-sm text-ink narrow:px-3"
    >
      {/* Factual metadata row: actor, target ID, live version, affected projects, Git ref/status */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
        {!isModelRule && !isGlobalApproval && <span className="font-mono tabular-nums text-soft">{entry.target.id}</span>}
        <span>{t("detail.actor", { actor: formatActor(entry.actor, t) })}</span>
        {entry.project && (
          <span>{t("detail.project", { project: projectNames.get(entry.project) ?? entry.project })}</span>
        )}
        {detail.liveVersion && (
          <Tag data-change-live-version>
            {t("detail.liveVersion", { version: formatVersionNumber(detail.liveVersion, t) })}
          </Tag>
        )}
        {git && (
          <>
            {gitRef && <span data-change-git-ref className="font-mono text-ink">{gitRef}</span>}
            {git.status !== "unknown" && (
              <Tag data-change-git-status>{gitStatusLabel(t, git.status)}</Tag>
            )}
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

      {/* The reason recorded with the confirming operation, or why there is none (Git entries have no reason). */}
      {entry.target.kind !== "git" && (
        <section
          data-change-reason={reasonStatus}
          data-change-detail-reason
          className="rounded-md border border-line bg-bg px-3 py-2 text-xs"
        >
          <h4 className="m-0 mb-1 text-xs font-semibold text-muted">{t("detail.reason")}</h4>
          {reason?.status === "recorded" ? (
            <p data-change-reason-text className="m-0 whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
              {reason.source === "system"
                ? t(`detail.systemReasons.${reason.text}`, { defaultValue: t("detail.systemReason") })
                : reason.text}
            </p>
          ) : reason?.status === "restricted" ? (
            <p data-change-reason-restricted className="m-0 flex items-start gap-1.5 text-muted [overflow-wrap:anywhere]">
              <Icon name="lock" className="mt-0.5 size-3.5 flex-none" />
              <span>{t("detail.reasonRestricted")}</span>
            </p>
          ) : (
            <p data-change-reason-missing className="m-0 text-muted">{t("detail.reasonEmpty")}</p>
          )}
        </section>
      )}

      {/* Model rule target, between the reason and the diff. */}
      {isModelRule && detail.modelKey && (
        <div data-change-applies-to className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
          <span className="font-semibold text-muted">{t("detail.appliesTo")}</span>
          <span className="min-w-0 [overflow-wrap:anywhere]">{modelRuleTargetLabel(t, detail.modelKey, projectNames)}</span>
        </div>
      )}

      {/* Inline before/after diff table (Git entries have no setting fields and link to Git/deliverable instead) */}
      {detail.changes.length > 0 ? (
        <DiffList changes={detail.changes} />
      ) : entry.target.kind !== "git" ? (
        <p className="m-0 text-xs text-muted">{t("diff.noFieldChanges")}</p>
      ) : null}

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

      {/* Other visible changes confirmed by the same operation */}
      {sameOperation.length > 0 && (
        <div data-change-same-operation className="border-t border-rule/80 pt-2">
          <p className="m-0 mb-1.5 text-xs font-medium text-muted">
            {t("detail.sameOperationTitle")}
          </p>
          <RelatedEntryButtons entries={sameOperation} showAction projectNames={projectNames} onSelectEntry={onSelectEntry} />
        </div>
      )}

      {/* Sibling changes linked to the same task */}
      {taskRelated.length > 0 && (
        <div data-change-related className="border-t border-rule/80 pt-2">
          <p className="m-0 mb-1.5 text-xs font-medium text-muted">
            {t("detail.relatedTitle", { count: taskRelated.length })}
          </p>
          <RelatedEntryButtons entries={taskRelated} projectNames={projectNames} onSelectEntry={onSelectEntry} />
        </div>
      )}

      {/* Action footer */}
      <div className="flex flex-wrap items-center gap-2 border-t border-rule/80 pt-2.5">
        {detail.canUndo && (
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
        {detail.canRestorePoint && (
          <Button
            type="button"
            variant="outline"
            data-change-restore-point={entry.seq}
            className="narrow:min-h-10"
            onClick={() => onRequestRestore({ seq: entry.seq, mode: "point" }, entry)}
          >
            {t("detail.restorePoint")}
          </Button>
        )}
        {canOpenTarget && (
          <Button
            type="button"
            variant="ghost"
            data-change-open-target={entry.seq}
            className="ms-auto gap-1.5 narrow:ms-0 narrow:min-h-10"
            onClick={openLinkedTarget}
          >
            <Icon name={targetOpenIcon(entry.target.kind)} className="size-3.5 flex-none" />
            <span>{openTargetLabel}</span>
          </Button>
        )}
      </div>
    </div>
  );
}

function RelatedEntryButtons({
  entries,
  showAction = false,
  projectNames,
  onSelectEntry,
}: {
  entries: readonly HistoryEntry[];
  showAction?: boolean;
  projectNames: ReadonlyMap<string, string>;
  onSelectEntry: (seq: number) => void;
}) {
  const { t, i18n } = useTranslation("changes");
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
      {entries.map((related) => (
        <li key={related.seq}>
          <button
            type="button"
            data-change-related-entry={related.seq}
            onClick={() => onSelectEntry(related.seq)}
            className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm border border-line bg-bg px-2 py-1 text-xs text-ink hover:bg-hover narrow:min-h-9"
          >
            <span className="flex-none text-soft tabular-nums">
              {formatEntryClock(related.at, i18n.language)}
            </span>
            <span className="flex-none text-muted">{kindLabel(t, related.target.kind)}</span>
            <span className="min-w-0 truncate">{historyEntryTitle(related, t, projectNames)}</span>
            {showAction && <span className="flex-none text-soft">{actionLabel(t, related.action)}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

function DiffList({ changes }: { changes: readonly HistoryValue[] }) {
  const { t, i18n } = useTranslation("changes");
  const scalarChanges = changes.filter((change) => change.label !== "code");
  const codeChanges = changes.filter((change) => change.label === "code");

  return (
    <div data-change-diff-list className="space-y-2">
      {scalarChanges.length > 0 && (
        <div className="overflow-hidden rounded-md border border-line bg-bg">
          <div
            aria-hidden="true"
            className="grid grid-cols-[minmax(7rem,10rem)_minmax(0,1fr)_minmax(0,1fr)] border-b border-rule bg-well/70 text-xs font-medium text-muted narrow:hidden"
          >
            <div className="px-2.5 py-1.5">{t("diff.field")}</div>
            <div className="border-s border-rule px-2.5 py-1.5">{t("diff.before")}</div>
            <div className="border-s border-rule px-2.5 py-1.5">{t("diff.after")}</div>
          </div>
          <div className="divide-y divide-rule">
            {scalarChanges.map((change, index) => (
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
      )}

      {codeChanges.map((change, index) => (
        <CodeDiffDisclosure key={`code-${index}`} change={change} defaultOpen={scalarChanges.length === 0} />
      ))}
    </div>
  );
}

export function CodeDiffDisclosure({
  change,
  defaultOpen = false,
}: {
  change: HistoryValue;
  defaultOpen?: boolean;
}) {
  const { t } = useTranslation("changes");
  const [open, setOpen] = useState(defaultOpen);
  const diff = useMemo(() => buildCodeDiff(change.before, change.after), [change.before, change.after]);
  const wholeOnly = change.before === null || change.after === null;
  const lineCount = wholeOnly ? Math.max(diff.added, diff.removed) : 0;
  const summary = wholeOnly
    ? t("diff.codeLines", { count: lineCount })
    : t("diff.codeChanges", { added: diff.added, removed: diff.removed });
  const toggleText = wholeOnly
    ? open ? t("diff.hideCode") : t("diff.showCode")
    : open ? t("diff.hideCodeDiff") : t("diff.showCodeDiff");

  return (
    <div data-change-diff-row="code" className="overflow-hidden rounded-md border border-line bg-bg text-xs">
      <button
        type="button"
        data-change-code-toggle
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 bg-well/50 px-2.5 py-1.5 text-left text-xs text-muted hover:bg-hover narrow:min-h-10"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="font-medium text-ink">{fieldLabel(t, "code")}</span>
          <span className="truncate text-muted tabular-nums">{summary}</span>
        </span>
        <span className="inline-flex flex-none items-center gap-1 text-muted">
          <span>{toggleText}</span>
          <DisclosureChevron open={open} />
        </span>
      </button>
      {open && (
        <div data-change-code-diff className="border-t border-rule p-2">
          {diff.patch ? <DiffBlock text={diff.patch} /> : <span className="text-soft">{t("diff.empty")}</span>}
        </div>
      )}
    </div>
  );
}
