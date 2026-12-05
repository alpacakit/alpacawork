import type { RequestModelChoice } from "@alpacawork/contract";
import { useTranslation } from "react-i18next";

export function modelChoiceReason(choice: RequestModelChoice | undefined) {
  if (!choice) return null;
  if (choice.explicit) return "explicit";
  switch (choice.selection?.reason) {
    case "current": return choice.selection.evidence.rate === null ? null : "current";
    case "starting_point": return "startingPoint";
    case "trial": return "trial";
    case "review": return "review";
    case "unavailable": return "unavailable";
    case "no_ladder":
    case "disabled":
    case "error": return "configured";
    default: return null;
  }
}

export function ModelChoiceReason({ choice, className }: { choice?: RequestModelChoice; className?: string }) {
  const { t, i18n } = useTranslation(["reader", "analysis"]);
  const reason = modelChoiceReason(choice);
  if (!choice || !reason) return null;
  const evidence = choice.selection?.evidence;
  const count = evidence?.count ?? 0;
  const rate = evidence?.rate == null ? "" : new Intl.NumberFormat(i18n.resolvedLanguage, { style: "percent" }).format(evidence.rate);
  return <span data-model-choice-reason className={`block text-xs text-soft ${className ?? ""}`}>
    {t(`modelChoice.${reason}`, { stage: t(`analysis:models.stages.${choice.stage}`), count, rate })}
  </span>;
}
