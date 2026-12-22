import type { HistoryEntry, HistoryRestoreInput } from "@alpacawork/contract";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { TaskId } from "@/components/ui/task-id";
import { useProjects, useTaskNames } from "@/data/queries";
import { automationRunAddress, checkCatalogAddress, deliverableAddress } from "@/domain/viewer-target";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { useChangeHistoryDetail, useProjectNames } from "./data";
import { FieldDiffList } from "./FieldDiffList";
import {
  displayGitRef,
  formatActor,
  formatVersionNumber,
  gitStatusLabel,
  modelRuleTargetLabel,
  targetOpenIcon,
} from "./format";
import { openChangeHistoryDetailTab } from "./open";
import { EntryTimelineRow } from "./TimelineRow";

/** The open row's content starts where the row's title does (on a phone, where the row does). */
const BODY = "pt-1 pb-4 ps-8 pe-2 narrow:ps-2";

/** One line of the open row's name and value table. */
type Fact = { name: string; value: ReactNode } & Record<`data-${string}`, string | boolean | undefined>;

const GITHUB_URL = /^https?:\/\/(www\.)?github\.com\//i;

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
  const projectNames = useProjectNames();
  const activeProject = useViewStore((state) => state.project);
  const taskTitle = useTaskNames(entry.task ? [entry.task] : [], false).get(entry.task ?? "")?.title;

  if (detailQuery.isError) {
    return (
      <div data-change-detail={entry.seq} className={BODY}>
        <ReadFailure what={t("detail.failed")} error={detailQuery.error} retry={() => void detailQuery.refetch()} />
      </div>
    );
  }

  if (detailQuery.isPending || !detailQuery.data) {
    return (
      <div data-change-detail-loading={entry.seq} className={BODY}>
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
  const sameOperation = (detail.relatedEntries ?? []).filter((related) => related.seq !== entry.seq);
  const sameOperationSeqs = new Set(sameOperation.map((related) => related.seq));
  const taskRelated = relatedEntries.filter((related) => !sameOperationSeqs.has(related.seq));

  // The reason comes first; a fact the entry does not have gets no line. Git entries carry no reason.
  const facts: Fact[] = [];
  if (entry.target.kind !== "git") {
    facts.push({
      name: t("detail.reason"),
      "data-change-reason": reason?.status ?? "missing",
      "data-change-detail-reason": true,
      value: reason?.status === "recorded" ? (
        <span data-change-reason-text className="whitespace-pre-wrap">
          {reason.source === "system"
            ? t(`detail.systemReasons.${reason.text}`, { defaultValue: t("detail.systemReason") })
            : reason.text}
        </span>
      ) : reason?.status === "restricted" ? (
        <span data-change-reason-restricted className="flex items-start gap-1.5 text-muted">
          <Icon name="lock" className="mt-0.5 size-3.5" />
          <span>{t("detail.reasonRestricted")}</span>
        </span>
      ) : (
        <span data-change-reason-missing className="text-muted">{t("detail.reasonEmpty")}</span>
      ),
    });
  }
  facts.push({ name: t("detail.actor"), value: formatActor(entry.actor, t) });
  if (entry.target.kind === "model-rule" && detail.modelKey) {
    facts.push({
      name: t("detail.appliesTo"),
      "data-change-applies-to": true,
      value: modelRuleTargetLabel(t, detail.modelKey, projectNames, entry.title),
    });
  } else {
    // A check or an automation is titled by its name, so its number is a fact of its own; other titles carry it.
    if (entry.target.kind === "check" || entry.target.kind === "automation") {
      facts.push({ name: t("detail.id"), value: entry.target.id });
    }
    if (gitRef) {
      facts.push({ name: t("field.ref"), "data-change-git-ref": true, value: <span className="font-mono">{gitRef}</span> });
    }
    if (entry.project) {
      facts.push({ name: t("detail.project"), value: projectNames.get(entry.project) ?? entry.project });
    }
  }
  if (entry.task) {
    facts.push({
      name: t("detail.task"),
      value: (
        <button
          type="button"
          data-change-task-link={entry.task}
          onClick={() => useViewStore.getState().openTask(entry.task!, { reader: true })}
          className="cursor-pointer rounded-xs text-left text-ink hover:bg-hover narrow:-my-2 narrow:py-2"
        >
          <span className="underline underline-offset-2"><TaskId id={entry.task} /></span>
          {taskTitle && <span className="ms-1.5">{taskTitle}</span>}
        </button>
      ),
    });
  }
  if (git && git.status !== "unknown") {
    facts.push({ name: t("field.status"), "data-change-git-status": true, value: gitStatusLabel(t, git.status) });
  }
  if (git?.branch) {
    facts.push({ name: t("field.branch"), value: <span className="font-mono">{git.branch}</span> });
  }
  if (detail.liveVersion) {
    facts.push({
      name: t("field.liveVersion"),
      "data-change-live-version": true,
      value: formatVersionNumber(detail.liveVersion, t),
    });
  }
  if (affectedNames.length > 0) {
    facts.push({
      name: t("detail.affected"),
      "data-change-affected-projects": true,
      value: affectedNames.join(t("join")),
    });
  }

  return (
    <div data-change-detail={entry.seq} className={`flex flex-col gap-3 text-sm text-ink ${BODY}`}>
      <SummaryGrid stackOnNarrow className="my-0 gap-y-1">
        {facts.map(({ name, value, ...marks }) => (
          <Fragment key={name}>
            <dt>{name}</dt>
            <dd {...marks} className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
          </Fragment>
        ))}
      </SummaryGrid>

      {/* The one framed block: the field diff (Git entries have no setting fields). */}
      {detail.changes.length > 0 ? (
        <FieldDiffList changes={detail.changes} variant="detail" />
      ) : entry.target.kind !== "git" ? (
        <p className="m-0 text-xs text-muted">{t("diff.noFieldChanges")}</p>
      ) : null}

      {/* Other visible changes confirmed by the same operation */}
      {sameOperation.length > 0 && (
        <div data-change-same-operation>
          <LinkedEntries title={t("detail.sameOperationTitle")} entries={sameOperation} onSelectEntry={onSelectEntry} />
        </div>
      )}

      {/* Sibling changes linked to the same task */}
      {taskRelated.length > 0 && (
        <div data-change-related>
          <LinkedEntries title={t("detail.relatedTitle", { count: taskRelated.length })} entries={taskRelated} onSelectEntry={onSelectEntry} />
        </div>
      )}

      {(detail.canUndo || detail.canRestorePoint || git?.url || canOpenTarget) && (
        <div className="flex flex-wrap items-center gap-2">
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
          {/* A quiet button's words sit inside its padding: it is drawn back so that a wrapped one starts on the content's edge. */}
          {git?.url && (
            <Button asChild variant="quiet" className="no-underline after:hidden -ms-1 narrow:min-h-10">
              <a data-change-git-url href={git.url} target="_blank" rel="noreferrer" title={git.url}>
                <Icon name="externalLink" className="size-3.5" />
                {GITHUB_URL.test(git.url) ? t("detail.openOnGitHub") : t("detail.openOnHost", { host: new URL(git.url).host })}
              </a>
            </Button>
          )}
          {canOpenTarget && (
            <Button
              type="button"
              variant="quiet"
              data-change-open-target={entry.seq}
              className="-ms-1 narrow:min-h-10"
              onClick={openLinkedTarget}
            >
              <Icon name={targetOpenIcon(entry.target.kind)} className="size-3.5" />
              <span>{openTargetLabel}</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** Linked changes as small timeline rows; a press opens that change in the list. */
function LinkedEntries({
  title,
  entries,
  onSelectEntry,
}: {
  title: string;
  entries: readonly HistoryEntry[];
  onSelectEntry: (seq: number) => void;
}) {
  return (
    <>
      <h4 className="m-0 mb-1 text-xs font-medium text-muted">{title}</h4>
      <ul className="-mx-2 my-0 list-none p-0">
        {entries.map((related) => (
          <li key={related.seq}>
            <EntryTimelineRow
              entry={related}
              linked
              data-change-related-entry={related.seq}
              className="min-h-8 py-1.5 narrow:py-1.5"
              onClick={() => onSelectEntry(related.seq)}
            />
          </li>
        ))}
      </ul>
    </>
  );
}
