import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { useTask } from "@/data/queries";
import { BESIDE_SCOPES, chooseBesideScope, type AppWideContent } from "./beside-scope";
import { useBesideScope } from "./use-beside-scope";

/** Chooses whose changes or automations an app-wide content beside a task shows. */
export function BesideScopeSwitch({ task, content, onSwitch }: { task: string; content: AppWideContent; onSwitch?: () => void }) {
  const { t } = useTranslation("ui");
  const { scope } = useBesideScope(task, content), ofProject = useTask(task)?.kind === "project";
  return <Seg track label={t("inbox.scope.title")} value={scope} onChange={(next) => { chooseBesideScope(content, next); onSwitch?.(); }}
    items={BESIDE_SCOPES.filter((each) => each !== "task" || !ofProject).map((each) => [each, t(`inbox.scope.${each}`)] as const)} />;
}
