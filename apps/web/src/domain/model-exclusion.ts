import { i18n } from "@alpacawork/i18n";
import type { ModelExclusion } from "@alpacawork/contract";

/** An AI a model order never uses, in the person's words. */
export function exclusionText({ agent, model, modelNot, effortBelow, values }: ModelExclusion): string {
  const list = (names: string[]) => new Intl.ListFormat(i18n.resolvedLanguage, { type: "disjunction" }).format(names);
  const parts = [
    ...(agent ? [agent] : []),
    ...(model ? [model] : []),
    ...(modelNot ? [i18n.t("panels:models.excludeOther", { names: list(modelNot) })] : []),
    ...(effortBelow ? [i18n.t("panels:models.excludeEffort", { effort: effortBelow })] : []),
    ...Object.entries(values ?? {}).map(([key, value]) => `${key}: ${value ?? "-"}`),
  ];
  return agent && parts.length === 1 ? i18n.t("panels:models.excludeAgentAll", { agent }) : parts.join(" · ");
}
