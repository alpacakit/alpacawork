import type { HistoryEntry, HistoryRestoreInput } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { useProjects } from "@/data/queries";
import { automationRunAddress, checkCatalogAddress, deliverableAddress } from "@/domain/viewer-target";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { useChangeFiles, useChangeHistoryDetails, useProjectNames, useReadWhileShown } from "./data";
import { ChangeTimes, EntryFiles, ExcludeButton } from "./EntryFiles";
import { FieldDiffList } from "./FieldDiffList";
import {
  actionLabel,
  formatEntryClock,
  formatVersionNumber,
  makerOf,
  reasonText,
  severalMakers,
  tasksUnnamed,
  gitStatusLabel,
  modelRuleTargetLabel,
  targetOpenIcon,
} from "./format";
import { changesTogether, gitRefKey, linesAcrossDays, type HistoryLine } from "./grouping";
import { GitRefName, LineRow, TaskLink } from "./LineRow";

/** One line of the opened change's name and value table. */
type Fact = { name: string; value: ReactNode } & Record<`data-${string}`, string | boolean | undefined>;

/** The tasks behind a change that no name on it opens, but for the one it is listed for. */
function tasksFact(t: TFunction<"changes">, entries: readonly HistoryEntry[], inTask: string | undefined): Fact[] {
  const tasks = tasksUnnamed(entries).filter(({ id }) => id !== inTask);
  return tasks.length === 0 ? [] : [{ name: t("detail.task"), value: tasks.map(({ id, title }) => <div key={id}>
    <TaskLink task={id}><span className="truncate tabular-nums">{[id, title].filter(Boolean).join(" ")}</span></TaskLink>
  </div>) }];
}

function Facts({ facts }: { facts: readonly Fact[] }) {
  return <SummaryGrid className="my-0 items-baseline grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 narrow:grid-cols-[max-content_minmax(0,1fr)]">
    {facts.map(({ name, value, ...marks }) => <Fragment key={name}>
      <dt>{name}</dt>
      <dd {...marks} className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
    </Fragment>)}
  </SummaryGrid>;
}

const GITHUB_URL = /^https?:\/\/(www\.)?github\.com\//i;

/** Whether the day's changes show as one, and how to choose so. */
type DayView = { on: boolean; choose: (on: boolean) => void };

/** The entries one line stands for, the shown one pressed. */
function LineMembers({ entry, members, day, onSelectEntry }: {
  entry: HistoryEntry;
  members: readonly HistoryEntry[];
  day?: DayView;
  onSelectEntry: (seq: number) => void;
}) {
  const { t } = useTranslation("changes");
  const git = entry.target.kind === "git";
  const options = day ? [...members].reverse() : members;
  return (
    <span data-change-git-refs={git || undefined} role="group" aria-label={t(git ? "detail.gitRefs" : "detail.updates")} className="flex flex-wrap gap-1.5 narrow:gap-y-3">
      {day && <Button type="button" variant="outline" size="note" aria-pressed={day.on} data-change-day-option onClick={() => day.choose(true)}>
        {t("detail.day")}
      </Button>}
      {options.map((member) => (
        <Button
          key={member.seq}
          type="button"
          variant="outline"
          size="note"
          aria-pressed={!day?.on && member.seq === entry.seq || git && gitRefKey(member) === gitRefKey(entry)}
          data-change-git-ref-option={member.seq}
          onClick={() => { day?.choose(false); onSelectEntry(member.seq); }}
        >
          {git && <GitRefName entry={member} />}
          <span className={git ? "font-normal text-soft tabular-nums" : undefined}>
            {[formatEntryClock(member.at), member.action !== "referenced" && actionLabel(t, member.action)].filter(Boolean).join(" ")}
          </span>
        </Button>
      ))}
    </span>
  );
}

/** What a row that follows files opens onto: who changed them and when, and the files, rewritten as they change on. */
export function FollowedRowDetail({ entry, members, group, inTask, onSelectEntry }: {
  entry: HistoryEntry;
  members: readonly HistoryEntry[];
  group: number | undefined;
  /** The task whose changes are listed. */
  inTask?: string;
  onSelectEntry: (seq: number) => void;
}) {
  const { kind, id } = entry.target;
  const { t } = useTranslation("changes");
  const shown = useChangeFiles(entry.seq, group).data?.files.length, tasks = tasksFact(t, [entry], inTask);
  return (
    <div data-change-detail={entry.seq} className="flex flex-col gap-4 text-sm text-ink">
      {(kind === "skill" || kind === "file") && <div className="flex flex-col gap-1">
        <p data-change-place className="m-0 text-xs text-muted [overflow-wrap:anywhere]">{id}</p>
        {kind === "skill" && !!shown && <ExcludeButton path={id} holds="folder" />}
      </div>}
      {members.length > 1 && <LineMembers entry={entry} members={members} onSelectEntry={onSelectEntry} />}
      {tasks.length > 0 && <Facts facts={tasks} />}
      <EntryFiles key={entry.seq} entry={entry} group={group} times />
    </div>
  );
}

export function ChangeHistoryRowDetail({
  entry,
  members,
  day,
  group,
  inTask,
  relatedEntries,
  onSelectEntry,
  onRequestRestore,
  scoped,
  onOpenView,
  shownAutomation,
}: {
  entry: HistoryEntry;
  /** The entries its line stands for, the shown one among them: a Git line's references, or a day's changes to one setting. */
  members: readonly HistoryEntry[];
  /** Given where the line is a day's changes to one setting. */
  day?: DayView;
  /** The group it is seen through. */
  group?: number;
  /** The task whose changes are listed. */
  inTask?: string;
  relatedEntries: readonly HistoryEntry[];
  onSelectEntry: (seq: number) => void;
  onRequestRestore: (request: HistoryRestoreInput, anchor: HistoryEntry) => void;
  /** Listed within a scope: restoring to a point, which undoes changes outside it too, is left to the whole list. */
  scoped: boolean;
  /** Opens what the change is about, by its address in the viewer. */
  onOpenView: (view: string) => void;
  /** The automation already open around the list. */
  shownAutomation?: string;
}) {
  const { t } = useTranslation("changes");
  const whole = day?.on ?? false;
  const shown = whole ? [...members].reverse() : [entry];
  const detailQuery = useChangeHistoryDetails(shown.map(({ seq }) => seq));
  useReadWhileShown(detailQuery.data?.map((each) => each.entry.unread));
  const projects = useProjects();
  const projectNames = useProjectNames();
  const activeProject = useViewStore((state) => state.project);

  if (detailQuery.isError) {
    return (
      <div data-change-detail={entry.seq}>
        <ReadFailure what={t("detail.failed")} error={detailQuery.error} retry={() => void detailQuery.refetch()} />
      </div>
    );
  }

  if (detailQuery.isPending || !detailQuery.data) {
    return (
      <div data-change-detail-loading={entry.seq}>
        <RegionSkeleton shape="rows" />
      </div>
    );
  }

  const details = detailQuery.data, detail = details.at(-1)!;
  // While the next reference is read the last one still shows, and must not be opened in its place.
  const switching = detailQuery.isPlaceholderData;
  const git = detail.git;
  const affectedNames = (detail.affectedProjects ?? []).map((id) => projectNames.get(id) ?? id);
  const projectForCheck = entry.project ?? activeProject ?? projects[0]?.id ?? null;
  // A check catalog folder is recorded with its path as the target ID (it starts with `/`).
  const isFolderEntry = entry.target.kind === "check" && entry.target.id.startsWith("/");

  const openLinkedTarget = () => {
    if (entry.target.kind === "check") {
      if (!projectForCheck || isFolderEntry) return;
      onOpenView(
        checkCatalogAddress(projectForCheck, { check: entry.target.id }),
      );
      return;
    }
    if (entry.target.kind === "automation") {
      onOpenView(automationRunAddress(entry.target.id));
      return;
    }
    if (entry.target.kind === "policy") {
      if (entry.project) useDialogStore.getState().openProject(entry.project, "policy");
      else openSettings("policy");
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
      onOpenView(
        deliverableAddress(git.deliverable, { version: git.version, part: git.part }),
      );
    }
  };

  // One change is undone at a time, so the day's together offer nothing to undo.
  const canUndo = detail.canUndo && !whole, canRestorePoint = detail.canRestorePoint && !scoped && !whole;
  const canOpenTarget =
    (entry.target.kind === "check" && Boolean(projectForCheck) && !isFolderEntry) ||
    (entry.target.kind === "automation" && entry.target.id !== shownAutomation) ||
    entry.target.kind === "policy" ||
    entry.target.kind === "automation-approval" ||
    entry.target.kind === "model-rule" ||
    (entry.target.kind === "git" && Boolean(git?.deliverable));

  const openTargetLabel =
    entry.target.kind === "check"
      ? t("detail.openCheck")
      : entry.target.kind === "automation"
        ? t("detail.openAutomation")
        : entry.target.kind === "policy"
          ? t(entry.project ? "detail.openProjectSettings" : "detail.openPolicySettings")
          : entry.target.kind === "automation-approval"
            ? t(entry.project ? "detail.openProjectSettings" : "detail.openGeneralSettings")
            : entry.target.kind === "model-rule"
            ? t("detail.openModelSettings")
            : t("detail.openDeliverable");

  const reasonsOf = (of: typeof details) => [...new Set(of.flatMap(({ reason }) => reason?.status === "recorded" ? [reasonText(t, reason)] : []))];
  // Why alpacawork did something by itself is told in the times of several makers, or else by the heading where it is one reason.
  const timed = whole && severalMakers(shown), byApp = (each: typeof detail) => makerOf(each.entry, {})?.by === "app";
  const untold = timed || details.every(byApp) && reasonsOf(details).length <= 1 ? details.filter((each) => !byApp(each)) : details;
  const reasons = reasonsOf(untold), reason = untold.at(-1)?.reason;
  const sameOperation = (detail.relatedEntries ?? []).filter((related) => related.seq !== entry.seq);
  const sameOperationSeqs = new Set(sameOperation.map((related) => related.seq));
  const taskRelated = linesAcrossDays(relatedEntries.filter((related) => !sameOperationSeqs.has(related.seq)));
  // A new check's wording is the title already shown, and a new folder's path its name and ID.
  const changes = changesTogether(details).filter((change) => change.before !== null || change.after !== entry.title && !(isFolderEntry && change.label === "path"));

  // A fact the entry does not have gets no line.
  const facts: Fact[] = [];
  if (members.length > 1) {
    // What else the line stands for that day; a press shows that one here, in place.
    facts.push({
      name: t(entry.target.kind === "git" ? "kind.git" : "detail.updates"),
      value: <>
        <LineMembers entry={entry} members={members} day={day} onSelectEntry={onSelectEntry} />
        {whole && details.some((each) => each.canUndo || each.canRestorePoint && !scoped) && <p data-change-day-hint className="mt-1.5 mb-0 text-xs text-muted">{t("detail.dayHint")}</p>}
      </>,
    });
  }
  if (git && git.status !== "unknown") {
    facts.push({ name: t("field.status"), "data-change-git-status": true, value: gitStatusLabel(t, git.status) });
  }
  if (git?.branch) {
    facts.push({ name: t("field.branch"), value: <span className="font-mono">{git.branch}</span> });
  }
  if (timed) facts.push({ name: t("line.from.changed"), value: <ChangeTimes entries={shown} times={shown} /> });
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
    if (entry.project) {
      facts.push({ name: t("detail.project"), value: projectNames.get(entry.project) ?? entry.project });
    }
  }
  facts.push(...tasksFact(t, shown, inTask));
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
    <div data-change-detail={entry.seq} className="flex flex-col gap-4 text-sm text-ink">
      {/* The one framed block: the field diff (Git entries have no setting fields). */}
      {changes.length > 0 ? (
        <FieldDiffList changes={changes} variant="detail" />
      ) : entry.target.kind !== "git" ? (
        // Values the opened change already shows by its name are left out; that is not having none.
        details.every((each) => each.changes.length === 0) || whole ? <p className="m-0 text-xs text-muted">{t(whole ? "diff.sameAfterDay" : "diff.noFieldChanges")}</p> : null
      ) : <EntryFiles key={entry.seq} entry={entry} group={group} />}

      {/* Git entries carry no reason. */}
      {entry.target.kind !== "git" && untold.length > 0 && (
        <div data-change-reason={reasons.length > 0 ? "recorded" : reason?.status ?? "missing"}>
          <h3 className="m-0 mb-1 text-xs font-normal text-soft">{t("detail.reason")}</h3>
          {reasons.length > 0 ? <p data-change-reason-text className="m-0 whitespace-pre-wrap wrap-anywhere">{reasons.join("\n")}</p>
            : reason?.status === "restricted" ? <p data-change-reason-restricted className="m-0 flex items-start gap-1.5 text-muted">
              <Icon name="lock" className="mt-0.5 size-3.5" /><span>{t("detail.reasonRestricted")}</span>
            </p>
            : <p data-change-reason-missing className="m-0 text-muted">{t("detail.reasonEmpty")}</p>}
        </div>
      )}

      <Facts facts={facts} />

      {(canUndo || canRestorePoint || git?.url || canOpenTarget) && (
        <div className="flex flex-wrap items-center gap-2">
          {canUndo && (
            <Button
              type="button"
              variant="outline"
              data-change-restore-undo={entry.seq}
              onClick={() => onRequestRestore({ seq: entry.seq, mode: "undo" }, entry)}
            >
              {t("restore.titleUndo")}
            </Button>
          )}
          {canRestorePoint && (
            <Button
              type="button"
              variant="outline"
              data-change-restore-point={entry.seq}
              onClick={() => onRequestRestore({ seq: entry.seq, mode: "point" }, entry)}
            >
              {t("restore.titlePoint")}
            </Button>
          )}
          {git?.url && (
            <Button asChild variant="outline" className="no-underline">
              <a data-change-git-url href={switching ? undefined : git.url} target="_blank" rel="noreferrer" title={git.url}>
                {GITHUB_URL.test(git.url) ? t("detail.openOnGitHub") : t("detail.openOnHost", { host: new URL(git.url).host })}
              </a>
            </Button>
          )}
          {canOpenTarget && (
            <Button
              type="button"
              variant="outline"
              data-change-open-target={entry.seq}
              onClick={switching ? undefined : openLinkedTarget}
            >
              <Icon name={targetOpenIcon(entry.target.kind)} className="size-3.5" />
              <span>{openTargetLabel}</span>
            </Button>
          )}
        </div>
      )}

      {/* Other visible changes confirmed by the same operation */}
      {sameOperation.length > 0 && (
        <div data-change-same-operation>
          <LinkedEntries title={t("detail.sameOperationTitle")} lines={linesAcrossDays(sameOperation)} onSelectEntry={onSelectEntry} />
        </div>
      )}

      {/* Sibling changes linked to the same task */}
      {taskRelated.length > 0 && (
        <div data-change-related>
          <LinkedEntries title={t("detail.relatedTitle", { count: taskRelated.length })} lines={taskRelated} inTask={entry.task ?? undefined} onSelectEntry={onSelectEntry} />
        </div>
      )}
    </div>
  );
}

/** Linked changes as rows of the list; a press opens that change. */
function LinkedEntries({
  title,
  lines,
  inTask,
  onSelectEntry,
}: {
  title: string;
  lines: readonly HistoryLine[];
  inTask?: string;
  onSelectEntry: (seq: number) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h4 className="m-0 text-xs font-medium text-muted">{title}</h4>
      <ul className="m-0 list-none p-0">
        {lines.map((line, index) => (
          <li key={line.id}>
            <LineRow
              line={line}
              above={lines[index - 1]}
              dated
              inTask={inTask}
              data-change-related-entry={line.entry.seq}
              onClick={() => onSelectEntry(line.entry.seq)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
