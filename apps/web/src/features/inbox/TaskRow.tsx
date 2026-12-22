import { memo, useId, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { TaskId } from "@/components/ui/task-id";
import { TONE, stateWord, taskLook, useTaskLook } from "@/components/ui/tone";
import { useTaskExists } from "@/data/queries";
import type { Task } from "@/data/types";
import type { TaskSection } from "@/domain/tasks";
import { openGathered } from "@/features/chrome/gathered";
import { useWaitedWord } from "@/features/reader/StartOrder";
import { type HomeRow, openListedTask, useListedRow } from "@/features/tree/listed-tasks";
import { MadeByMark } from "@/features/tree/MadeByMark";
import { ROW_CONTROLS } from "@/features/tree/row-press";
import { RowProjectTile } from "@/features/tree/RowProjectTile";
import {
  AwaitedNote,
  ReportTime,
  RowKindWord,
  RunningRuns,
  StatusNotes,
  StatusTime,
  WaitedNote,
} from "@/features/tree/RowStatus";
import { SentArc, SentWord } from "@/features/tree/SentArc";
import { RowTokenSpeed } from "@/features/tree/token-speed";
import { cn } from "@/lib/utils";
import { ArrivalGlow, ArrivalStatus, type Joined } from "./ChatArrival";

/**
 * Unified two-line editorial task row across desktop and phone, in the task list and in the search results:
 * - Zero leading status icon and zero section indentation: title and line-2 metadata align flush with headings.
 * - An unread row's title is bold in the full ink until it is read, so nothing is added to the row; pending arc sits beside the time.
 * - Line 1: readable full-width task title + right-aligned time.
 * - Line 2: what the task is at the start (status word, ID, project, expected report time), one even gap apart, and
 *   which agents run and how fast at the end. Items take the width of their own words; only the ID and the speed keep a slot.
 * - A search result (`needle` given) is under no section heading, so it always says its state. It marks the words
 *   searched for, and says the body's line that holds them (`hit`) when only the body does.
 */
export const TaskRow = memo(function TaskRow({
  task: rawTask,
  row,
  dated,
  section,
  compactSpeed,
  arrival,
  needle,
  hit,
}: {
  arrival?: Joined | null;
  task: Task;
  row: HomeRow | null;
  dated: boolean;
  section: TaskSection | undefined;
  compactSpeed: boolean;
  needle?: string;
  hit?: string;
}) {
  const { t } = useTranslation(["ui", "people"]);
  const { task, selected, progress, unread, rowProps, titleProps } = useListedRow({ task: rawTask, row, dated });
  const waited = useWaitedWord(task);
  const parentInView = useTaskExists(!dated ? task.parent : null, true);
  const metaId = useId();
  const timeId = useId();
  const hitId = useId();
  const titleRef = useRef<HTMLButtonElement>(null);

  const searched = needle !== undefined;
  const open = searched ? openGathered : openListedTask;
  const reviewTone = section === "review" && task.rowFacts.kind
    ? (taskLook(task).tone === "error" ? "error" : "turn")
    : null;
  const isStoppedDone = section === "done" && task.state === "stopped";

  return (
    <li
      {...rowProps}
      data-motion-key={task.id}
      data-picked={selected || undefined}
      className="relative flex items-stretch"
    >
      {arrival && <ArrivalGlow arrival={arrival} />}
      <div
        data-row-label
        onClick={(event) => {
          const target = event.target as HTMLElement | null;
          if (!target?.closest(ROW_CONTROLS)) {
            titleRef.current?.focus({ preventScroll: true });
            open(task.id);
          }
        }}
        className="relative min-w-0 flex-1 cursor-pointer"
      >
        <div className="flex min-w-0 items-baseline gap-(--inbox-sp-3)">
          <button
            type="button"
            ref={titleRef}
            data-inbox-line-open
            data-result={searched ? task.id : undefined}
            {...titleProps}
            onClick={() => open(task.id)}
            aria-describedby={hit ? `${metaId} ${timeId} ${hitId}` : `${metaId} ${timeId}`}
            className="min-w-0 flex-1 cursor-pointer truncate text-left after:absolute after:inset-0 after:content-['']"
          >
            <SentWord task={task} />
            <span data-inbox-row-title data-unread={unread || undefined} dir="auto">
              <Marked text={task.title} needle={needle} />
            </span>
          </button>
          <span id={timeId} data-inbox-row-time className="relative z-1 flex flex-none items-baseline gap-(--inbox-sp-1) text-xs tabular-nums">
            <SentArc task={task} />
            {arrival ? <ArrivalStatus arrival={arrival} /> : <StatusTime task={task} />}
          </span>
        </div>

        <div
          id={metaId}
          data-inbox-row-meta
          className="flex min-w-0 flex-nowrap items-baseline gap-x-(--inbox-sp-3) text-xs"
        >
          {reviewTone ? (
            <span
              data-inbox-status-word={reviewTone}
              className={cn("inline-flex flex-none items-baseline gap-(--inbox-sp-1) font-medium", TONE[reviewTone])}
            >
              <RowKindWord task={task} />
            </span>
          ) : searched ? (
            <StateWord task={task} />
          ) : isStoppedDone && (
            <span data-inbox-status-word="stopped" className="flex-none font-medium text-stopped">
              {stateWord("stopped", t)}
            </span>
          )}
          <span data-inbox-row-id className="flex-none tabular-nums">
            {parentInView && `${task.parent} › `}<TaskId data-row-own-id id={task.id} />
          </span>
          <RowProjectTile project={task.projectId} />
          {section === "doing" && <ReportTime task={task} />}
          {section === "awaited" && <AwaitedNote task={task} />}
          {progress && (
            <span data-row-progress className="flex-none tabular-nums">
              {t("people:line.children", progress)}
            </span>
          )}
          <WaitedNote waited={waited} />
          <StatusNotes task={task} />
          <MadeByMark task={task} />
          {section === "doing" && (
            <span data-inbox-doing-meta className="relative z-1 ms-auto flex flex-none items-baseline gap-x-(--inbox-sp-2)">
              {!arrival && <RunningRuns task={task} />}
              <RowTokenSpeed task={task} inline={compactSpeed} />
            </span>
          )}
        </div>

        {hit && (
          <div id={hitId} data-hit className="truncate text-xs">
            <Marked text={hit} needle={needle} />
          </div>
        )}
      </div>
    </li>
  );
});

/** A state in the words and colour every screen says it in. */
function StateWord({ task }: { task: Task }) {
  const { word, tone } = useTaskLook(task);
  return <span data-inbox-status-word={tone} className={cn("flex-none font-medium", TONE[tone])}>{word}</span>;
}

/** `text` with each place the normalized search `needle` is in it marked. */
function Marked({ text, needle }: { text: string; needle?: string }) {
  if (!needle) return <>{text}</>;
  const lower = text.toLocaleLowerCase();
  const parts: ReactNode[] = [];
  for (let from = 0; from < text.length;) {
    const at = lower.indexOf(needle, from);
    if (at < 0) { parts.push(text.slice(from)); break; }
    parts.push(text.slice(from, at), <mark key={at} className="rounded-xs bg-found text-ink">{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
  }
  return <>{parts}</>;
}
