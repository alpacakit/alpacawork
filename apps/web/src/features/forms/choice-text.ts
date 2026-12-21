import { useTranslation } from "react-i18next";
import { i18n } from "@alpacawork/i18n";
import type { SelectionProblem } from "@alpacawork/contract/agent-selection";

const row = (key: string) => key === "model" ? i18n.t("forms:responsibleForm.model") : key === "effort" ? i18n.t("forms:responsibleForm.effort") : key === "fast" ? i18n.t("forms:responsibleForm.fast") : key;
const value = (choice: string | null) => choice ?? i18n.t("forms:agentPicker.none");
/**
 * One previous value to choose again, in full (why, and the value): a launch choice and a refusal's reason
 * (selection_required) both say it. A conversation that cannot go on ends saying it needs a new conversation, since a
 * refusal may be about any conversation.
 */
export function selectionProblemText(problem: SelectionProblem): string {
  const words = { row: row(problem.key), previous: value(problem.previous), next: i18n.t("forms:agentPicker.next.anew") };
  // Literal keys, so the extractor keeps each one.
  switch (problem.reason) {
    case "invalid_value": return i18n.t("forms:agentPicker.problem.invalid_value", words);
    case "null_required": return i18n.t("forms:agentPicker.problem.null_required", words);
    case "no_models": return i18n.t("forms:agentPicker.problem.no_models");
    case "required_option": return i18n.t("forms:agentPicker.problem.required_option", words);
    case "removed": return i18n.t("forms:agentPicker.problem.removed", words);
    case "unused": return i18n.t("forms:agentPicker.problem.unused", words);
  }
}

/** A launch row's name, a value (null is a written `-`, "none"), and a previous value to choose again, in the person's words:
 * `problem` says all (why, and the previous value). */
const choiceText = Object.assign((choice: string | null) => value(choice), {
  row,
  problem: selectionProblemText,
});
export function useChoiceText() {
  useTranslation("forms"); // Drawn again when the language changes.
  return choiceText;
}
