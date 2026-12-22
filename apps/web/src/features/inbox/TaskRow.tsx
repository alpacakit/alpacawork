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
import { RowSpeedBars, RowTokenSpeed } from "@/features/tree/token-speed";
import { cn } from "@/lib/utils";

/** What a search result marks: the normalized words searched for, and the body's line that holds them if only it does. */
export type RowSearch = { needle: string; hit?: string };

/**
 * Unified two-line editorial task row across desktop and phone, in the task list and in the search results:
 * - Zero leading status icon and zero section indentation: title and line-2 metadata align flush with headings.
 * - An unread row's title is bold in the full ink until it is read, so nothing is added to the row; pending arc sits beside the time.
 * - Line 1: readable full-width task title + right-aligned time.
 * - Line 2: what the task is at the start (status word, ID, project, expected report time), one even gap apart, and
 *   which agents run and how fast at the end. Items take the width of their own words; only the ID and the speed keep a slot.
 * - A search result (`search` given) is under no section heading, so it always says its own state, and only its own. It
 *   marks the words searched for, and says the body's line that holds them (`search.hit`) when only the body does.
 */
export const TaskRow = memo(function TaskRow({
  task: rawTask,
  row,
  dated,
  section,
  search,
}: {
  task: Task;
  row: HomeRow | null;
  dated: boolean;
  section: TaskSection | undefined;
  search?: RowSearch;
}) {
  const { t } = useTranslation(["ui", "people"]);
  const { task, selected, progress, unread, rowProps, titleProps } = useListedRow({ task: rawTask, row, dated });
  const waited = useWaitedWord(task);
  const parentInView = useTaskExists(!dated ? task.parent : null, true);
  const metaId = useId();
  const timeId = useId();
  const hitId = useId();
  const titleRef = useRef<HTMLButtonElement>(null);

  const open = search ? openGathered : openListedTask;
  const hit = search?.hit;
  const reviewTone = section === "review" && task.rowFacts.kind
    ? (taskLook(task).tone === "error" ? "error" : "turn")
    : null;
  const isStoppedDone = section === "done" && task.state === "stopped";

  const words = (
    <>
      {reviewTone ? (
        <span
          data-inbox-status-word={reviewTone}
          className={cn("inline-flex flex-none items-baseline gap-(--inbox-sp-1) font-medium", TONE[reviewTone])}
        >
          <RowKindWord task={task} />
        </span>
      ) : search ? (
        <StateWord task={task} />
      ) : isStoppedDone && (
        <span data-inbox-status-word="stopped" className="flex-none font-medium text-stopped">
          {stateWord("stopped", t)}
        </span>
      )}
      <span data-inbox-row-id className="flex-none tabular-nums">
        {parentInView && `${task.parent} › `}<TaskId data-row-own-id id={task.id} />
      </span>
      <RowProjectTile project={task.projectId} className={section === "doing" ? "w-10 max-w-max grow" : undefined} />
      {section === "doing" && <ReportTime task={task} />}
      {!search && section === "awaited" && <AwaitedNote task={task} />}
      {progress && (
        <span data-row-progress className="flex-none tabular-nums">
          {t("people:line.children", progress)}
        </span>
      )}
      <WaitedNote waited={waited} />
      <StatusNotes task={task} />
      <MadeByMark task={task} />
    </>
  );

  return (
    <li
      {...rowProps}
      data-motion-key={task.id}
      data-picked={selected || undefined}
      className="relative isolate flex items-stretch"
    >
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
            data-result={search ? task.id : undefined}
            {...titleProps}
            onClick={() => open(task.id)}
            aria-describedby={hit ? `${metaId} ${timeId} ${hitId}` : `${metaId} ${timeId}`}
            className="min-w-0 flex-1 cursor-pointer truncate text-left after:absolute after:inset-0 after:content-['']"
          >
            <SentWord task={task} />
            <span data-inbox-row-title data-unread={unread || undefined} dir="auto">
              {search ? <FoundTitle title={task.title} needle={search.needle} /> : task.title}
            </span>
          </button>
          <span id={timeId} data-inbox-row-time className="relative z-1 flex flex-none items-baseline gap-(--inbox-sp-1) text-xs tabular-nums">
            <SentArc task={task} />
            <StatusTime task={task} />
          </span>
        </div>

        {section === "doing" ? (
          <div
            id={metaId}
            data-inbox-row-meta
            className="flex h-[1lh] min-w-0 flex-wrap items-baseline gap-x-(--inbox-sp-2) gap-y-(--inbox-row-py) text-xs [clip-path:inset(-1lh_-100vw_calc(-1*var(--inbox-row-py)))]"
          >
            {/*
              * The bars show whole or not at all. The words ask for their least width, the project's name cut short; bars
              * that do not fit beside that wrap under the row's one line, past its clip, and the words take the whole line.
              */}
            <div className="flex w-min min-w-0 grow flex-nowrap items-baseline gap-x-(--inbox-sp-3)">
              {words}
              <span className="relative z-1 ms-auto flex flex-none items-baseline gap-x-(--inbox-sp-2)">
                <RunningRuns task={task} />
                <RowTokenSpeed task={task} />
              </span>
            </div>
            <RowSpeedBars task={task} />
          </div>
        ) : (
          <div
            id={metaId}
            data-inbox-row-meta
            className="flex min-w-0 flex-nowrap items-baseline gap-x-(--inbox-sp-3) text-xs"
          >
            {words}
          </div>
        )}

        {hit && (
          <div id={hitId} data-hit className="truncate text-xs">
            <Marked text={hit} needle={search.needle} />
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

/**
 * A result's title on its one line, with the first place of the searched words always in view: what follows gives way
 * first, then the end of what comes before. The whole title is what is read out.
 */
function FoundTitle({ title, needle }: { title: string; needle: string }) {
  const at = needle ? title.toLocaleLowerCase().indexOf(needle) : -1;
  if (at < 0) return <>{title}</>;
  const end = at + needle.length, rest = title.slice(end);
  return <>
    <span className="sr-only">{title}</span>
    <span aria-hidden="true" data-found-title className="flex min-w-0 items-baseline overflow-hidden">
      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">{title.slice(0, at)}</span>
      {/* Never shrinks (a fraction of a pixel less would put "…" in the words); cut only when wider than the line. */}
      {/* The mark stays inline in its box: as a flex item its ground would be as tall as the line. */}
      <span className="max-w-full shrink-0 overflow-hidden text-ellipsis whitespace-pre"><mark className={MARK}>{title.slice(at, end)}</mark></span>
      {/* Gives way first, keeping room for a character and the "…"; a very short end is left whole. */}
      {rest && <span className={cn("overflow-hidden text-ellipsis whitespace-pre", rest.length > 2 ? "min-w-[2em] shrink-[1000000]" : "shrink-0")}>
        <Marked text={rest} needle={needle} />
      </span>}
    </span>
  </>;
}

const MARK = "rounded-xs bg-found text-ink";

/** `text` with each place the normalized search `needle` is in it marked. */
function Marked({ text, needle }: { text: string; needle: string }) {
  if (!needle) return <>{text}</>;
  const lower = text.toLocaleLowerCase();
  const parts: ReactNode[] = [];
  for (let from = 0; from < text.length;) {
    const at = lower.indexOf(needle, from);
    if (at < 0) { parts.push(text.slice(from)); break; }
    parts.push(text.slice(from, at), <mark key={at} className={MARK}>{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
  }
  return <>{parts}</>;
}
