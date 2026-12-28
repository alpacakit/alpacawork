import { useTranslation } from "react-i18next";
import { FilterMenu } from "@/components/ui/filter-menu";
import { useProjectMarks } from "@/data/project-marks";
import { scopeOf, type AutomationFacts } from "./filters";
import { GLOBAL_SCOPE } from "./place";

/** The projects the automations are of, and none (`GLOBAL_SCOPE`) last. */
export const scopeChoices = (of: readonly AutomationFacts[]): string[] =>
  [...new Set(of.map(({ automation }) => scopeOf(automation)))].sort((a, b) => Number(a === GLOBAL_SCOPE) - Number(b === GLOBAL_SCOPE));

/** Which project's automations are shown, the same in every view of them. It is no choice while all are of one. */
export function ScopeFilter({ of, current, countFor, onChange }: {
  of: readonly AutomationFacts[]; current: string | undefined; countFor?: (scope: string | undefined) => number; onChange: (scope: string | undefined) => void;
}) {
  const { t } = useTranslation("automations"), marks = useProjectMarks();
  const scopes = scopeChoices(of);
  if (current && !scopes.includes(current)) scopes.push(current);
  if (scopes.length < 2 && !current) return null;
  return <FilterMenu name="scope" label={t("filter.scope")} current={current ?? ""} active={!!current} className="flex-initial"
    choices={[{ value: "", name: t("filter.all"), count: countFor?.(undefined) }, ...scopes.map(scope =>
      ({ value: scope, name: scope === GLOBAL_SCOPE ? t("scope.global") : marks.get(scope)?.name ?? scope, count: countFor?.(scope) }))]}
    onChange={scope => onChange(scope || undefined)} />;
}
