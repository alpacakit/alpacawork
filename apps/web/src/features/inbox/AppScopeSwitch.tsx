import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { useViewerReading } from "@/features/reader/viewer/reading";
import { showAllInTab } from "./state";

/** Whose content an app-wide tab shows beside a task: this task's, the tasks below it included, or everyone's. */
export function AppScopeSwitch({ task, kind, all, count }: {
  task: string; kind: "app-changes" | "app-automations"; all: boolean; count?: number;
}) {
  const { t } = useTranslation("ui");
  const { note } = useViewerReading();
  const mine = t("inbox.tabs.scope.task");
  return <Seg label={t("inbox.tabs.scope.label")} items={[count === undefined ? ["task", mine] : ["task", mine, count], ["all", t("inbox.tabs.scope.all")]]} value={all ? "all" : "task"}
    onChange={next => {
      // The other list is read from its top.
      note({ scroll: 0 });
      showAllInTab(task, kind, next === "all");
    }} />;
}
