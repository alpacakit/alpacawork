import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { Button } from "@/components/ui/button";

/** Which of the app-wide contents beside a task show that task's alone: a card and the tab it opens go together, from task to task. */
const useOnly = create<Record<string, boolean>>(() => ({}));

export type AppWideContent = "changes" | "automations" | `group-${number}`;

export const useOnlyThisTask = (content: AppWideContent) => useOnly((only) => !!only[content]);
export const onlyThisTask = (content: AppWideContent) => !!useOnly.getState()[content];
export const showOnlyThisTask = (content: AppWideContent, on: boolean) => useOnly.setState({ [content]: on });

/** Narrows an app-wide content beside a task to what this task and the tasks below it did. */
export function OnlyThisTask({ content }: { content: AppWideContent }) {
  const { t } = useTranslation("ui");
  const on = useOnlyThisTask(content);
  return <Button type="button" variant="outline" size="note" className="px-1.5" data-only-this-task={content} aria-pressed={on} title={t(content === "automations" ? "inbox.onlyThisTask.automations" : "inbox.onlyThisTask.changes")}
    onClick={() => showOnlyThisTask(content, !on)}>{t("inbox.onlyThisTask.label")}</Button>;
}
