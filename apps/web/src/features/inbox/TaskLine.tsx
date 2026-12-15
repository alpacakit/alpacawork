import type { ComponentProps, ReactNode } from "react";
import { isFinished } from "@alpacawork/contract/branch";
import { Icon } from "@/components/ui/icon";
import { TaskId } from "@/components/ui/task-id";
import { TONE, useTaskLook, type LookTask } from "@/components/ui/tone";
import type { Task } from "@/data/types";
import { RowLines, RowLineTitle } from "@/features/tree/RowLines";
import { cn } from "@/lib/utils";
import { inboxTip } from "./ui/tooltip";

/** A task's look as its icon, named for a reader who cannot see it. */
const lookIcon = (look: ReturnType<typeof useTaskLook>) =>
  <Icon name={look.icon} className={cn("size-list-icon", TONE[look.tone])} aria-label={look.word} />;

/** The icon alone, where a task is named without its line (a folded card's gist). */
export function TaskLookIcon({ task }: { task: LookTask }) {
  return lookIcon(useTaskLook(task));
}

/**
 * The task's state, title button and metadata. A narrow list draws the metadata above the title on a shared grid.
 * In a wide list the marks, number and title make one button, with the metadata beside it.
 */
export function TaskLine({ task, over, marks, end, className, stacked, ...button }: {
  task: LookTask & Pick<Task, "id" | "title">;
  over?: ReactNode;
  marks?: ReactNode;
  end?: ReactNode;
  stacked?: { unread: ReactNode; label: ReactNode; parent: string | null };
} & ComponentProps<"button">) {
  const look = useTaskLook(task);
  const icon = lookIcon(look);
  const open = (content: ReactNode, layout: string, description = button["aria-describedby"]) => (
    <button type="button" data-inbox-line-open {...button} aria-describedby={description} className={cn(layout, className)}>
      {content}
    </button>
  );
  if (stacked) return <RowLines
    title={(content, layout, description) => open(content, cn(layout, "after:absolute after:inset-0 after:content-['']"), description)}
    label={<><span className="sr-only">{look.word}</span>{stacked.label}</>}
    marks={<>
      <span className="col-start-1 row-start-1 flex pl-list-mark">{stacked.unread}</span>
      <span className="col-start-2 row-start-1 flex pr-2"><span className="relative flex">{icon}{over}</span></span>
    </>}
    name={<RowLineTitle muted={isFinished(task.state)}>{task.title}</RowLineTitle>}
  >
    {marks}
    <span data-row-id className="flex-none">
      {stacked.parent && `${stacked.parent} › `}<TaskId data-row-own-id id={task.id} />
    </span>
    {end}
  </RowLines>;
  return (
    <>
      <span className="relative flex flex-none" {...inboxTip(look.word)}>
        {icon}
        {over}
      </span>
      {open(<>
        {marks}
        <TaskId data-inbox-row-id id={task.id} className="flex-none tabular-nums cap-box" />
        <span data-inbox-row-title dir="auto" className="min-w-0 flex-1 truncate">
          {task.title}
        </span>
      </>, "flex min-w-2/5 flex-1 cursor-pointer items-center gap-(--inbox-sp-1) text-left")}
      {end}
    </>
  );
}
