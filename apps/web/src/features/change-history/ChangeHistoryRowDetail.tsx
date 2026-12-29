import type { HistoryDetail, HistoryEntry, HistoryMaker } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { ITEM_LABEL, SummaryGrid } from "@/components/ui/summary-grid";
import { useProjectInView } from "@/data/queries";
import { cn } from "@/lib/utils";
import { ReferencedText } from "../reader/ReferencedText";
import { ChangeActions, type ActionContext } from "./ChangeActions";
import { useChangeFiles, useChangeHistoryDetails, useProjectNames, useReadWhileShown } from "./data";
import { EntryFiles, ExcludeButton, TurnBy } from "./EntryFiles";
import { FieldDiffList, VersionHelp } from "./FieldDiffList";
import { actionLabel, formatEntryClock, gitStatusLabel, isCheckFolder, makerOf, modelRuleTargetLabel, projectsNow, reasonText, resolveDiffValue, sameMaker, severalMakers, tasksUnnamed, valuesBesideTitle } from "./format";
import { changesTogether, linesAcrossDays, type HistoryLine } from "./grouping";
import { GitRefName, LineRow, TaskLink } from "./LineRow";

/** One line of the opened change's name and value table. */
type Fact = { name: string; help?: ReactNode; value: ReactNode } & Record<`data-${string}`, string | boolean | undefined>;

/** The tasks behind a change that no name on it opens, but for the one it is listed for. */
function tasksFact(t: TFunction<"changes">, entries: readonly HistoryEntry[], inTask: string | undefined): Fact[] {
  const tasks = tasksUnnamed(entries).filter(({ id }) => id !== inTask);
  return tasks.length === 0 ? [] : [{ name: t("detail.task"), value: tasks.map((task) => <div key={task.id}><TaskLink {...task} /></div>) }];
}

/** Nothing where there is no fact: one the entry does not have gets no line. */
function Facts({ facts }: { facts: readonly Fact[] }) {
  return facts.length === 0 ? null : <SummaryGrid stackOnNarrow className="my-0 items-baseline [&>dt]:text-xs [&>dt]:font-medium">
    {facts.map(({ name, help, value, ...marks }) => <Fragment key={name}>
      <dt className="flex items-center gap-x-2">{name}{help}</dt>
      <dd {...marks} className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
    </Fragment>)}
  </SummaryGrid>;
}

/** Whether the day's changes show as one, and how to choose so. */
export type DayView = { on: boolean; choose: (on: boolean) => void };

/** The entries one line stands for, the shown one pressed. */
export function LineMembers({ entry, members, day, onSelectEntry }: {
  entry: HistoryEntry;
  members: readonly HistoryEntry[];
  day?: DayView;
  onSelectEntry: (seq: number) => void;
}) {
  const { t } = useTranslation("changes");
  const git = entry.target.kind === "git";
  const options = day ? [...members].reverse() : members;
  return (
    <div data-change-git-refs={git || undefined} role="group" aria-label={t(git ? "detail.gitRefs" : "detail.updates")} className="flex flex-wrap gap-1.5 narrow:gap-y-3">
      {day && <Button type="button" variant="outline" size="note" aria-pressed={day.on} data-change-day-option onClick={() => day.choose(true)}>
        {t("detail.day")}
      </Button>}
      {options.map((member) => (
        <Button
          key={member.seq}
          type="button"
          variant="outline"
          size="note"
          aria-pressed={!day?.on && member.seq === entry.seq || git && member.target.id === entry.target.id}
          data-change-git-ref-option={member.seq}
          onClick={() => { day?.choose(false); onSelectEntry(member.seq); }}
        >
          {git && <GitRefName entry={member} />}
          <span className={git ? "font-normal text-soft tabular-nums" : undefined}>
            {[formatEntryClock(member.at), member.action !== "referenced" && actionLabel(t, member.action)].filter(Boolean).join(" ")}
          </span>
        </Button>
      ))}
    </div>
  );
}

type ReasonTurn = { at: number[]; maker: HistoryMaker; state: "recorded" | "restricted" | "missing"; text: string };

/** Why the entries were changed, oldest first: what one maker gave the same reason for in a row is one turn. */
function reasonTurns(t: TFunction<"changes">, details: readonly HistoryDetail[]): ReasonTurn[] {
  const turns: ReasonTurn[] = [];
  for (const { entry, reason } of details) {
    const state = reason?.status ?? "missing", last = turns.at(-1);
    const text = reason?.status === "recorded" ? reasonText(t, reason) : t(state === "restricted" ? "detail.reasonRestricted" : "detail.reasonEmpty");
    if (last && last.text === text && sameMaker(last.maker, entry)) last.at.push(entry.at);
    else turns.push({ at: [entry.at], maker: entry, state, text });
  }
  return turns;
}

/** Where alpacawork made a change by itself, the heading names why in place of a maker. */
const byApp = (maker: HistoryMaker) => makerOf(maker, {})?.by === "app";

/** Why a change was made. A day's reasons each say when and, of several makers, whose. */
function Reasons({ details }: { details: readonly HistoryDetail[] }) {
  const { t } = useTranslation("changes");
  const turns = reasonTurns(t, details), several = severalMakers(details.map(({ entry }) => entry));
  if (turns.length === 1 && byApp(turns[0]!.maker)) return null;
  const said = ({ state, text, maker }: ReasonTurn) => state === "recorded"
    ? <p data-change-reason-text className="m-0 whitespace-pre-wrap wrap-anywhere"><ReferencedText text={text} task={maker.task} /></p>
    : <p data-change-reason-none={state} className="m-0 flex items-start gap-1.5 text-muted">
      {state === "restricted" && <Icon name="lock" className="mt-0.5 size-3.5" />}<span>{text}</span>
    </p>;
  return <ReasonPart>
    {turns.length === 1 ? said(turns[0]!) : <ul data-change-reasons className="m-0 flex list-none flex-col gap-2 p-0">
      {turns.map((turn) => <li key={turn.at[0]}>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs text-soft"><TurnBy at={turn.at} maker={several && !byApp(turn.maker) ? makerOf(turn.maker, {})! : undefined} /></div>
        {said(turn)}
      </li>)}
    </ul>}
  </ReasonPart>;
}

function ReasonPart({ children }: { children: ReactNode }) {
  const { t } = useTranslation("changes");
  return <div data-change-reason className="flex flex-col gap-1">
    <h3 className={cn("m-0", ITEM_LABEL)}>{t("detail.reason")}</h3>
    {children}
  </div>;
}

/** What a row that follows files opens onto: who changed them and when, and the files, rewritten as they change on. */
export function FollowedRowDetail({ entry, group, ...context }: {
  entry: HistoryEntry;
  group: number | undefined;
} & ActionContext) {
  const { kind, id } = entry.target;
  const { t } = useTranslation("changes");
  const files = useChangeFiles(entry.seq, group).data?.files.length, tracked = kind === "skill" || kind === "file";
  return (
    <div data-change-detail={entry.seq} className="flex flex-col gap-4 text-sm text-ink">
      {tracked && <div className="flex flex-col gap-1">
        <p data-change-place className="m-0 text-xs text-muted [overflow-wrap:anywhere]">{id}</p>
        {kind === "skill" && !!files && <ExcludeButton path={id} holds="folder" />}
      </div>}
      <Facts facts={tasksFact(t, [entry], context.inTask)} />
      <EntryFiles key={entry.seq} entry={entry} group={group} times />
      {tracked && <>
        {!byApp(entry) && <ReasonPart><p data-change-reason-none="files" className="m-0 text-muted">{t("detail.reasonFiles")}</p></ReasonPart>}
        <ChangeActions shown={[entry]} {...context} />
      </>}
    </div>
  );
}

export function ChangeHistoryRowDetail({ shown, group, relatedEntries, onSelectEntry, ...context }: {
  /** The entries that are open, oldest first: a day's changes to one setting, or one. */
  shown: readonly HistoryEntry[];
  /** The group it is seen through. */
  group?: number;
  relatedEntries: readonly HistoryEntry[];
  onSelectEntry: (seq: number) => void;
} & ActionContext) {
  const { t, i18n } = useTranslation("changes");
  const entry = shown.at(-1)!;
  const detailQuery = useChangeHistoryDetails(shown.map(({ seq }) => seq));
  useReadWhileShown(detailQuery.data?.map((each) => each.entry.unread));
  const projectNames = useProjectNames();
  const viewed = useProjectInView();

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
  const { target } = entry, isGit = target.kind === "git", { git } = detail;
  const sameOperation = (detail.relatedEntries ?? []).filter((related) => related.seq !== entry.seq);
  const sameOperationSeqs = new Set(sameOperation.map((related) => related.seq));
  const taskRelated = linesAcrossDays(relatedEntries.filter((related) => !sameOperationSeqs.has(related.seq)));
  const together = changesTogether(details), valued = valuesBesideTitle(together, entry, true);
  // The number a save got is no setting: it is told among the facts, away from what the save changed.
  const saved = valued.find(({ label }) => label === "savedVersion"), changes = valued.filter((change) => change !== saved);

  const facts: Fact[] = [];
  if (git && git.status !== "unknown") {
    facts.push({ name: t("field.status"), "data-change-git-status": true, value: gitStatusLabel(t, git.status) });
  }
  if (git?.branch) {
    facts.push({ name: t("field.branch"), value: <span className="font-mono">{git.branch}</span> });
  }
  if (target.kind === "model-rule" && detail.modelKey) {
    facts.push({
      name: t("detail.appliesTo"),
      "data-change-applies-to": true,
      value: modelRuleTargetLabel(t, detail.modelKey, projectNames, entry.title),
    });
  } else {
    // A check or an automation is titled by its name, so its number is a fact of its own; other titles carry it.
    if (target.kind === "check" && !isCheckFolder(target) || target.kind === "automation") {
      facts.push({ name: t("detail.id"), value: <span className="font-mono tabular-nums">{target.id}</span> });
    }
    if (entry.project && entry.project !== viewed) {
      facts.push({ name: t("detail.project"), value: projectNames.get(entry.project) ?? entry.project });
    }
  }
  if (saved) {
    facts.push({ name: t("field.savedVersion"), help: <VersionHelp field="savedVersion" />, "data-change-saved-version": true,
      value: (["before", "after"] as const).flatMap((side) => resolveDiffValue(saved, side, t, i18n.language) ?? []).join(" → ") });
  }
  facts.push(...tasksFact(t, shown, context.inTask));
  const affected = projectsNow(detail.affectedProjects, projectNames);
  if (affected.length > 0) {
    facts.push({ name: t("detail.affected"), "data-change-affected-projects": true, value: affected.join(t("join")) });
  }

  return (
    <div data-change-detail={entry.seq} className="flex flex-col gap-4 text-sm text-ink">
      {/* Why comes before what changed, which can be long. */}
      {!isGit && <Reasons details={details} />}

      {/* The one framed block: the field diff (Git entries have no setting fields). */}
      {isGit ? <EntryFiles key={entry.seq} entry={entry} group={group} />
        : changes.length > 0 ? <FieldDiffList changes={changes} variant="detail" />
        // Values left out because the title gives them are not a change without any.
        : together.length === 0 && <p className="m-0 text-xs text-muted">{t(shown.length > 1 ? "diff.sameAfterDay" : "diff.noFieldChanges")}</p>}

      <Facts facts={facts} />

      <ChangeActions shown={shown} {...context} />

      {/* Other visible changes confirmed by the same operation */}
      {sameOperation.length > 0 && (
        <div data-change-same-operation>
          <LinkedEntries title={t("detail.sameOperationTitle")} lines={linesAcrossDays(sameOperation)} onSelectEntry={onSelectEntry} />
        </div>
      )}

      {/* Sibling changes linked to the same task */}
      {taskRelated.length > 0 && (
        <div data-change-related>
          <LinkedEntries title={t("detail.relatedTitle")} lines={taskRelated} inTask={entry.task ?? undefined} onSelectEntry={onSelectEntry} />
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
      <h3 className={cn("m-0", ITEM_LABEL)}>{title}</h3>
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
