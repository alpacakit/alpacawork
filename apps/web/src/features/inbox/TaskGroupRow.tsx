import { Fragment, useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { taskLook } from "@/components/ui/tone";
import { useWorkspaceSelector } from "@/data/workspace-store";
import type { Task } from "@/data/types";
import { rowKind } from "@/domain/lead";
import { formatCalendarDate, formatClock } from "@/domain/time";
import { type Listed, waitingAt } from "@/features/tree/waiting";
import { MadeByMark } from "@/features/tree/MadeByMark";
import { RowProjectTile } from "@/features/tree/RowProjectTile";
import { ROW_COVER } from "@/features/automations/AutomationMark";
import { cn } from "@/lib/utils";

const ASKED = ["failed", "question", "review", "other"] as const;

/** What a waiting task asks for, from what its own row says. */
function asked(task: Task): (typeof ASKED)[number] {
  const kind = rowKind(task)?.kind;
  if (kind === "question" || kind === "review") return kind;
  return kind === "stopped" || taskLook(task).tone === "error" ? "failed" : "other";
}

/** When the newest of the tasks arrived: the clock under its day's heading, the date (`dated`) where days stand together. */
function ArrivedTime({ id, at, dated }: { id: string; at: number; dated: boolean }) {
  const { i18n } = useTranslation(), iso = new Date(at).toISOString();
  return <time id={id} dateTime={iso} data-inbox-row-time className="flex-none text-xs tabular-nums">
    {dated ? formatCalendarDate(at, Date.now(), i18n.language) : formatClock(iso)}
  </time>;
}

/**
 * The waiting tasks one automation made, in one row of a task's frame (TaskRow): the automation's name, when its
 * newest task began to wait, and how many of them ask for what, never cut short. Pressed, it unfolds the tasks' own
 * rows (`children`) under it.
 */
export function TaskGroupRow({ id, tasks, dated, open, onToggle, children }: {
  id: string; tasks: readonly Listed[]; dated: boolean; open: boolean; onToggle: (id: string) => void; children: ReactNode;
}) {
  const { t } = useTranslation("automations");
  const metaId = useId(), timeId = useId(), bodyId = useId();
  const newest = tasks[0]!.task, madeBy = newest.madeBy!;
  const unread = useWorkspaceSelector(data => tasks.some(({ task }) => !data.readIds.has(task.id)));
  const said = ASKED.flatMap(kind => {
    const count = tasks.filter(({ task }) => asked(task) === kind).length;
    return count ? [{ kind, words: t(`home.${kind}Count`, { count }) }] : [];
  });
  return <>
    {/* Folded, it moves as any of the tasks it stands for: a second one joining the first moves that row into this one. */}
    <li data-row={id} data-inbox-task-group={id} data-motion-key={open ? id : [id, ...tasks.map(({ task }) => task.id)].join(" ")}
      className="relative isolate px-pane py-2">
      <div className="flex min-w-0 items-baseline gap-3">
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <button type="button" data-inbox-line-open aria-expanded={open} aria-controls={bodyId} aria-describedby={`${metaId} ${timeId}`}
            onClick={() => onToggle(id)} className={cn("min-w-0 cursor-pointer truncate text-left", ROW_COVER)}>
            <span data-inbox-row-title data-unread={unread || undefined} dir="auto">{madeBy.name}</span>
          </button>
          <span className="flex flex-none self-center"><DisclosureChevron open={open} /></span>
        </span>
        <ArrivedTime id={timeId} at={waitingAt(tasks[0]!)} dated={dated} />
      </div>
      {/* The project gives way first; only counts too long for a phone send the mark to a line of its own. */}
      <div id={metaId} data-inbox-row-meta className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
        <span className="flex-none font-medium tabular-nums">
          {said.map(({ kind, words }, at) => <Fragment key={kind}>
            {at > 0 && <span className="text-muted">{t("join")}</span>}
            <span data-inbox-group-count={kind} className={kind === "failed" ? "text-error" : "text-turn"}>{words}</span>
          </Fragment>)}
        </span>
        {tasks.every(({ task }) => task.projectId === newest.projectId) && <RowProjectTile project={newest.projectId} className="w-4 max-w-max grow" />}
        <MadeByMark task={newest} />
      </div>
    </li>
    {/* No room of its own while folded: the list's gap before it is taken back, and given inside as it opens. */}
    <li className="-mt-0.5">
      <DisclosureBody id={bodyId} open={open} swap={`${tasks.length}`} release>
        <div className="ps-4 pt-0.5">{children}</div>
      </DisclosureBody>
    </li>
  </>;
}
