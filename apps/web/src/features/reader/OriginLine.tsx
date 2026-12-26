import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import type { Task, TaskDetail } from "@/data/types";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { useAutomation } from "@/features/automations/home-data";
import { TextMark } from "@/components/ui/text-mark";
import { AutoTag } from "@/features/tree/MadeByMark";

/**
 * Under the title of a task an automation made (itself, or an agent below one it made): which automation, as it was
 * named then, and which of its runs (or that it was a trial). One line at any width: only the name is cut short, so the
 * run stays in view. Pressed, it opens that automation on any face; one deleted since says so.
 */
export function OriginLine({ task, detail }: { task: Task; detail: TaskDetail | undefined }) {
  const { t } = useTranslation("automations");
  const origin = task.madeBy ?? detail?.logs.find(entry => entry.kind === "created")?.origin;
  const automation = useAutomation(origin?.automationId ?? null).data;
  if (!origin) return null;
  const deleted = automation?.deleted === true;
  return <button type="button" data-task-origin={origin.automationId} disabled={deleted} aria-label={deleted ? undefined : t("origin.open", { id: origin.automationId })}
    title={t(origin.trial ? "origin.trialTip" : "origin.tip", { id: origin.automationId, name: origin.name })}
    onClick={() => openInboxAutomationRun(task.id, origin.automationId, origin.runNumber)}
    className="touch-target-y mb-1 flex max-w-full items-baseline gap-1.5 rounded-control text-start text-sm whitespace-nowrap text-muted enabled:hover:text-ink disabled:cursor-default">
    <AutoTag trial={origin.trial === true} />
    <span className="min-w-0 truncate"><span className="tabular-nums">{origin.automationId}</span> {origin.name}</span>
    {!origin.trial && <span data-task-origin-run className="flex-none tabular-nums text-soft">{t("origin.run", { number: origin.runNumber })}</span>}
    {/* The arrow's drawing starts inside its square, so it is drawn in to stand as far from the words as they do from each other. */}
    {deleted ? <span className="flex-none text-soft">{t("origin.deleted")}</span>
      : <TextMark className="-ms-1"><Icon name="right" className="size-3.5" /></TextMark>}
  </button>;
}
