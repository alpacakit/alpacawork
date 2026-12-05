import type { RequestModelChoice } from "@alpacawork/contract";
import { useTranslation } from "react-i18next";

export function modelChoiceReason(choice: RequestModelChoice | undefined, completed: boolean) {
  switch (choice?.selection.reason) {
    case "current": return choice.selection.evidence.rate === null ? null : "current";
    case "starting_point": return "startingPoint";
    case "trial": return completed ? "tried" : "trial";
    case "review": return "review";
    case "unavailable": return "unavailable";
    default: return null;
  }
}

export function ModelChoiceReason({ choice, className, completed = false }: {
  choice?: RequestModelChoice; className?: string; completed?: boolean;
}) {
  const { t, i18n } = useTranslation(["reader", "analysis"]);
  const reason = modelChoiceReason(choice, completed);
  if (!choice || !reason) return null;
  const measured = choice.selection.evidence.rate;
  const rate = measured === null ? "" : new Intl.NumberFormat(i18n.resolvedLanguage, { style: "percent" }).format(measured);
  return <span data-model-choice-reason className={`block text-xs text-soft [word-break:auto-phrase] ${className ?? ""}`}>
    {t(`modelChoice.${reason}`, { stage: t(`analysis:models.stages.${choice.stage}`), rate })}
  </span>;
}
