import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import type { Task } from "@/data/types";
import { Icon } from "@/components/ui/icon";
import { Tag } from "@/components/ui/tag";
import { TextMark } from "@/components/ui/text-mark";
import { cn } from "@/lib/utils";

/** "Auto" ("Trial" for a trial run): the mark of what an automation made, the same on a list's row and under the open task's title. */
export function AutoTag({ trial, className, ...props }: Omit<ComponentProps<typeof Tag>, "tone" | "children"> & { trial: boolean }) {
  const { t } = useTranslation("automations");
  return (
    <Tag
      {...props}
      className={cn(
        "items-baseline gap-0.5 pl-1 pr-1.5 font-medium",
        trial
          ? "border-trial-badge-line bg-trial-badge text-accent"
          : "border-auto-badge-line bg-auto-badge text-auto",
        className,
      )}
    >
      <TextMark><Icon name="automation" className="size-3" /></TextMark>
      {t(trial ? "origin.trial" : "origin.chip")}
    </Tag>
  );
}

/**
 * The mark on the row of a task an automation created itself, so the person tells it from the ones they asked for;
 * pointed at, it names the automation as it was named then. Tasks an agent created below one carry no mark.
 */
export function MadeByMark({ task }: { task: Pick<Task, "madeBy"> }) {
  const { t } = useTranslation("automations");
  if (!task.madeBy) return null;
  const trial = task.madeBy.trial === true;
  const tip = t(trial ? "origin.trialTip" : "origin.tip", { id: task.madeBy.automationId, name: task.madeBy.name });
  // Above the row's press (its cover), so a pointer resting on it reads the tip; a press on it still opens the row.
  return <AutoTag trial={trial} data-made-by={task.madeBy.automationId} data-made-by-trial={trial ? "" : undefined}
    title={tip} aria-label={tip} className="relative z-1" />;
}
