import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { showOnlyThisTask, useOnlyThisTask, type AppWideContent } from "./only-this-task";

/** Narrows an app-wide content beside a task to what this task and the tasks below it did. */
export function OnlyThisTask({ content, onSwitch }: { content: AppWideContent; onSwitch?: () => void }) {
  const { t } = useTranslation("ui");
  const on = useOnlyThisTask(content);
  return <Button type="button" variant="outline" size="note" className="px-1.5" data-only-this-task={content} aria-pressed={on} title={t(content === "automations" ? "inbox.onlyThisTask.automations" : "inbox.onlyThisTask.changes")}
    onClick={() => { showOnlyThisTask(content, !on); onSwitch?.(); }}>{t("inbox.onlyThisTask.label")}</Button>;
}
