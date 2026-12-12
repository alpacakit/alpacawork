import type { ComponentProps, ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { TaskId } from "@/components/ui/task-id";
import { TONE, useTaskLook, type LookTask } from "@/components/ui/tone";
import type { Task } from "@/data/types";
import { cn } from "@/lib/utils";
import { IconTip } from "./ui/tooltip";

/**
 * A task on one line, as every list of the inbox writes it: its state's icon (named by a tip), its number in a
 * column of one width so that titles start on one line, its title on one line, and at the end whatever the place says
 * about it (`end`: what the row waits on in the inbox, the task's role among the dependencies). The number and the
 * title are the button that opens the task; its other props are the place's. `over` is drawn on the icon and `marks`
 * before the number. These are the parts of the line only: the row round them (height, wash, padding) is the place's,
 * a flex line with the list's gap.
 */
export function TaskLine({ task, over, marks, end, className, ...button }: {
  task: LookTask & Pick<Task, "id" | "title">;
  over?: ReactNode;
  marks?: ReactNode;
  end?: ReactNode;
} & ComponentProps<"button">) {
  const look = useTaskLook(task);
  return (
    <>
      <IconTip label={look.word}>
        <span className="relative flex flex-none">
          <Icon name={look.icon} className={cn("size-list-icon", TONE[look.tone])} aria-label={look.word} />
          {over}
        </span>
      </IconTip>
      <button
        type="button"
        data-inbox-line-open
        {...button}
        className={cn("flex min-w-2/5 flex-1 cursor-pointer items-center gap-(--inbox-sp-1) text-left", className)}
      >
        {marks}
        <TaskId data-inbox-row-id id={task.id} className="flex-none tabular-nums cap-box" />
        <span data-inbox-row-title dir="auto" className="min-w-0 flex-1 truncate">
          {task.title}
        </span>
      </button>
      {end}
    </>
  );
}
