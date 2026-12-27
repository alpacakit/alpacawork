import { modelRuleKeySchema } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import type { IconName } from "@/components/ui/icon";
import { KIND_ICON, actionLabel, isCheckFolder, modelRuleTargetLabel, thingName } from "@/features/change-history/format";
import type { SlipChange } from "./handoff";

const projectsById = new Map<string, string>();

/** One named operation. The link belongs to the whole group. */
export function changeSlip(change: SlipChange, t: TFunction<"ui">, history: TFunction<"changes">): {
  icon: IconName; text: string; warning?: string;
} {
  if (change.kind === "automation") {
    const { id, name, action, mismatch } = change;
    return {
      icon: mismatch ? "caution" : "automation",
      text: t(`coordinatorCard.automationResult.${action}`, { id }) + ` · ${name}`,
      warning: mismatch && t("coordinatorCard.automationResult.notBadge", { id: mismatch }),
    };
  }

  const scope = change.project ? `${change.project} · ` : "";
  if (change.kind === "setting") {
    return {
      icon: change.area === "exclusions" ? "changeHistory" : "settings",
      text: scope + t(`coordinatorCard.settingResult.${change.area}`),
    };
  }

  const { action, target, title } = change;
  const icon = KIND_ICON[target.kind];
  if (target.kind === "model-rule") {
    const key = modelRuleKeySchema.parse(JSON.parse(target.id));
    const row = modelRuleTargetLabel(history, key, projectsById, title ?? "");
    const unit = history(key.kind === "row" ? "field.modelRow" : "field.modelOrder");
    return { icon, text: [row, unit, actionLabel(history, action)].join(" · ") };
  }
  const thing = target.kind === "git" ? history("kind.git") : thingName(history, change);
  const what = action === "referenced" || action === "merged" || action === "committed" || action === "uncommitted"
    ? history(`git.did.${action}`, { thing }) : history(`line.what.${action}`, { thing });
  const check = target.kind === "check" ? [target.id, !isCheckFolder(target) && title] : [];
  return { icon, text: scope + [what, ...check].filter(Boolean).join(" · ") };
}
