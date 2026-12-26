import type { HistoryDetail, HistoryEntry, HistoryRestoreInput, HistoryUndoState } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { useProjects } from "@/data/queries";
import { automationRunAddress, checkCatalogAddress, deliverableAddress } from "@/domain/viewer-target";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { openChangesBeside } from "../inbox/state";
import { useChangeHistoryDetails } from "./data";
import { isCheckFolder, targetOpenIcon, undoBlocked } from "./format";

/** What the list around an opened change gives its buttons to work with. */
export type ActionContext = {
  onRequestRestore: (request: HistoryRestoreInput, anchor: HistoryEntry) => void;
  /** Opens what the change is about, by its address in the viewer. */
  onOpenView: (view: string) => void;
  /** The task whose changes are listed: restoring to a point, which undoes changes outside it too, is left to the whole list. */
  inTask?: string;
  /** The control that narrows the list to that task, beside what asks for it to be let go. */
  taskChoice?: ReactNode;
  /** The one item whose changes are listed. */
  shownTarget?: string;
  /** The automation already open around the list. */
  shownAutomation?: string;
};

/** Why a change is not undone, where what is gone says as much. */
const SAID_BY_GONE: Record<NonNullable<HistoryDetail["gone"]>, readonly HistoryUndoState[]> = {
  project: ["unchanged", "project-gone", "settings", "folder"], target: ["unchanged"],
};

const GITHUB_URL = /^https?:\/\/(www\.)?github\.com\//i;

/** Where what a change is about is opened; null where there is nothing to open. */
function linkedTarget(t: TFunction<"changes">, { entry, git }: HistoryDetail, { onOpenView, shownAutomation, project }:
  Pick<ActionContext, "onOpenView" | "shownAutomation"> & { project: string | null }): { label: string; open: () => void } | null {
  const { kind, id } = entry.target, ofProject = entry.project;
  switch (kind) {
    case "check": {
      const owner = ofProject ?? project;
      if (!owner) return null;
      const scope = ofProject === null ? { scope: "global" as const } : {};
      return isCheckFolder(entry.target)
        ? { label: t("detail.openFolder"), open: () => onOpenView(checkCatalogAddress(owner, { path: id, ...scope })) }
        : { label: t("detail.openCheck"), open: () => onOpenView(checkCatalogAddress(owner, { check: id, ...scope })) };
    }
    case "automation":
      return id === shownAutomation ? null : { label: t("detail.openAutomation"), open: () => onOpenView(automationRunAddress(id)) };
    case "policy":
      return ofProject
        ? { label: t("detail.openProjectSettings"), open: () => useDialogStore.getState().openProject(ofProject, "policy") }
        : { label: t("detail.openPolicySettings"), open: () => openSettings("policy") };
    case "automation-approval":
      return ofProject
        ? { label: t("detail.openProjectSettings"), open: () => useDialogStore.getState().openProject(ofProject) }
        : { label: t("detail.openGeneralSettings"), open: () => openSettings("general") };
    case "model-rule":
      return { label: t("detail.openModelSettings"), open: () => openSettings("models") };
    case "git": {
      const deliverable = git?.deliverable;
      return deliverable ? { label: t("detail.openDeliverable"), open: () => onOpenView(deliverableAddress(deliverable, { version: git.version, part: git.part })) } : null;
    }
    // Their contents are what is shown here.
    case "skill": case "file": return null;
  }
}

/**
 * What can be done from an opened change: first what is read (what it is about, its other changes), then what changes
 * something (undoing it, or all after it). What cannot be done is said in words in place of its button.
 */
export function ChangeActions({ shown, onRequestRestore, onOpenView, inTask, taskChoice, shownTarget, shownAutomation }: {
  /** The entries that are open, oldest first: a day's changes to one setting, or one. */
  shown: readonly HistoryEntry[];
} & ActionContext) {
  const { t } = useTranslation("changes");
  const query = useChangeHistoryDetails(shown.map(({ seq }) => seq));
  const projects = useProjects(), viewed = useViewStore((state) => state.project);
  const detail = query.data?.at(-1);
  if (!detail) return null;
  const entry = shown.at(-1)!, { kind, id } = entry.target, git = kind === "git", whole = shown.length > 1;
  const { undo, laterRestorable: later } = detail, url = detail.git?.url;
  // While the next change is read the last one still shows, and must not be acted on in its place.
  const press = (act: () => void) => query.isPlaceholderData ? undefined : act;
  const button = (mark: Record<`data-${string}`, string | number | boolean>, icon: IconName | null, label: string, act: () => void) =>
    <Button type="button" variant="outline" {...mark} onClick={press(act)}>{icon && <Icon name={icon} className="size-3.5" />}{label}</Button>;

  const linked = !detail.gone && linkedTarget(t, detail, { onOpenView, shownAutomation, project: viewed ?? projects[0]?.id ?? null });
  const alone = git || id === shownTarget || kind === "automation" && id === shownAutomation;
  // One change is put back at a time, and the point after it is a time to go back to: neither is there for a whole day.
  const canReturn = !whole && !shownAutomation && !!later && !inTask;
  const buttons = [
    linked && button({ "data-change-open-target": entry.seq }, targetOpenIcon(kind), linked.label, linked.open),
    url && <Button asChild variant="outline" className="no-underline">
      <a data-change-git-url href={query.isPlaceholderData ? undefined : url} target="_blank" rel="noreferrer" title={url}>
        {GITHUB_URL.test(url) ? t("detail.openOnGitHub") : t("detail.openOnHost", { host: new URL(url).host })}
      </a>
    </Button>,
    !alone && button({ "data-change-item-history": id }, "changeHistory", t("openItemHistory"), () => openChangesBeside({ kind, target: id })),
    !whole && undo === "ready" && button({ "data-change-restore-undo": entry.seq }, null, t("restore.titleUndo"), () => onRequestRestore({ seq: entry.seq, mode: "undo" }, entry)),
    canReturn && button({ "data-change-restore-point": entry.seq }, null, t("restore.titlePointCount", { count: later }), () => onRequestRestore({ seq: entry.seq, mode: "point" }, entry)),
  ].filter(Boolean);
  const gone = detail.gone && t(detail.gone === "project" ? "detail.projectGone" : kind === "automation" ? "detail.automationGone" : "detail.checkGone");
  const notes: ReactNode[] = [
    gone,
    whole ? <span data-change-day-hint>{t("detail.dayHint")}</span> : undo && undo !== "ready" && !(detail.gone && SAID_BY_GONE[detail.gone].includes(undo)) && <span data-change-undo-blocked={undo}>{undoBlocked(t, undo)}</span>,
    // Work in Git is not put back here, so only the way back to its time is offered, without a word where there is none.
    !whole && !git && !shownAutomation && (later === 0 ? <span data-change-point-blocked="none">{t("restore.pointNone")}</span>
      : later !== undefined && inTask && <span data-change-point-blocked="task" className="flex flex-wrap items-center gap-2">{t("restore.pointInTask", { only: t("ui:inbox.onlyThisTask.label") })}{taskChoice}</span>),
  ].filter(Boolean);
  if (buttons.length === 0 && notes.length === 0) return null;
  return <div data-change-actions className="flex flex-col gap-2">
    {buttons.length > 0 && <div className="flex flex-wrap items-center gap-2">{buttons.map((each, index) => <span key={index} className="contents">{each}</span>)}</div>}
    {notes.map((note, index) => <p key={index} className="m-0 text-xs text-muted">{note}</p>)}
  </div>;
}
