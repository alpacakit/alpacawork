import type { ChangeResult } from "@alpacawork/contract/change-results";
import type { ModelRuleKey } from "@alpacawork/contract";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useProjectNames } from "@/features/change-history/data";
import { historyEntryTitle, modelRuleTargetLabel } from "@/features/change-history/format";

/** What a change changed, in the words the change history names it by. */
export function useChangeTitle() {
  const { t } = useTranslation("changes");
  const projects = useProjectNames();
  return useMemo(() => ({ kind, target }: Pick<ChangeResult, "kind" | "target">) => kind === "model-rule"
    ? modelRuleTargetLabel(t, JSON.parse(target.id) as ModelRuleKey, projects, target.title)
    : kind === "skill" ? target.title
      : historyEntryTitle({ target: { kind, id: target.id }, project: target.project, title: target.title, taskTitle: null }, t, projects),
  [t, projects]);
}
