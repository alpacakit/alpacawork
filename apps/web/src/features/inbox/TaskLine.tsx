import type { ComponentProps, ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { TaskId } from "@/components/ui/task-id";
import { TONE, useTaskLook, type LookTask } from "@/components/ui/tone";
import type { Task } from "@/data/types";
import { cn } from "@/lib/utils";
import { inboxTip } from "./ui/tooltip";

/** The task's state icon, ID/title button, and optional trailing metadata (used in side-panel related task rows). */
export function TaskLine({ task, end, className, ...button }: {
  task: LookTask & Pick<Task, "id" | "title">;
  end?: ReactNode;
} & ComponentProps<"button">) {
  const look = useTaskLook(task);
  return (
    <>
      <span className="relative flex flex-none" {...inboxTip(look.word)}>
        <Icon name={look.icon} className={cn("size-list-icon", TONE[look.tone])} aria-label={look.word} />
      </span>
      <button
        type="button"
        data-inbox-line-open
        {...button}
        className={cn("flex min-w-2/5 flex-1 cursor-pointer items-center gap-(--inbox-sp-1) text-left", className)}
      >
        <TaskId data-inbox-row-id id={task.id} className="flex-none tabular-nums cap-box" />
        <span data-inbox-row-title dir="auto" className="min-w-0 flex-1 truncate">
          {task.title}
        </span>
      </button>
      {end}
    </>
  );
}
