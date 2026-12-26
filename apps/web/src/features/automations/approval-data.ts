import type { TFunction } from "i18next";
import { scopedSettingDefaults, type ScopedSource } from "@alpacawork/contract";
import type {
  AutomationApprovalPolicy,
  AutomationApprovalSettingInput,
  AutomationInheritedApproval,
} from "@alpacawork/contract/automation-program";

const charWidth = (ch: string) => (ch.codePointAt(0) ?? 0) > 0xff ? 2 : 1;

/** Shortens a project name by visual width so the trailing effective value stays visible inside a closed `<select>`. */
export function shortenProjectName(name: string, maxWidth = 10): string {
  let width = 0;
  let result = "";
  const chars = [...name];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    const next = width + charWidth(ch);
    if (next > maxWidth) {
      // Trim trailing chars until adding the ellipsis (width 2) stays within maxWidth.
      while (result && width + 2 > maxWidth) {
        const last = [...result].pop()!;
        result = result.slice(0, -last.length);
        width -= charWidth(last);
      }
      return `${result}…`;
    }
    result += ch;
    width = next;
  }
  return name;
}

/** The first choice of a setting that follows the scope above: where the value comes from and what it is now. */
export function followLabel(
  t: TFunction<"automations">,
  source: ScopedSource | null,
  projects: readonly { id: string; title: string }[],
  value: string,
): string {
  const from = source && source.kind !== "global" ? source.project : null;
  return from
    ? t("approval.followProject", { project: shortenProjectName(projects.find(project => project.id === from)?.title ?? from), value })
    : t("approval.followGlobal", { value });
}

/** Options for a project or automation selector: the inherited option names its source and current effective value. */
export function approvalChoices(
  t: TFunction<"automations">,
  inherited: AutomationInheritedApproval | null,
  projects: readonly { id: string; title: string }[],
): [AutomationApprovalSettingInput, string][] {
  const follow = followLabel(t, inherited?.source ?? null, projects, t(`approval.${inherited?.value ?? scopedSettingDefaults["automations.edit_approval"]}`));
  return [["inherit", follow], ["manual", t("approval.manual")], ["auto", t("approval.auto")]];
}

export type { AutomationApprovalPolicy, AutomationApprovalSettingInput, AutomationInheritedApproval };
