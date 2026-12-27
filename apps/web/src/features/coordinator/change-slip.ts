import { modelRuleKeySchema } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import type { IconName } from "@/components/ui/icon";
import { KIND_ICON, isCheckFolder, modelRuleTargetLabel, thingName } from "@/features/change-history/format";
import type { SlipChange } from "./handoff";

const projectsById = new Map<string, string>();

/** Keep names available to the link and the expanded receipt without lengthening the button. */
export type ChangeLine = { change: SlipChange; icon: IconName; text: string; subject?: string; warning?: string };

export function changeSlip(change: SlipChange, t: TFunction<"ui">, history: TFunction<"changes">): ChangeLine {
  if (change.kind === "automation") {
    const { id, name, action, mismatch } = change;
    return {
      change, icon: "automation", subject: name,
      text: t(`coordinatorCard.automationResult.${action}`, { id }),
      warning: mismatch && t("coordinatorCard.automationResult.notBadge", { id: mismatch }),
    };
  }

  if (change.kind === "setting") {
    return {
      change, icon: change.area === "exclusions" ? "changeHistory" : "settings",
      text: t(`coordinatorCard.settingResult.${change.area}`), subject: change.project ?? undefined,
    };
  }

  const { action, target, title } = change;
  const icon = KIND_ICON[target.kind];
  const operation = (thing: string) => action === "referenced" || action === "merged" || action === "committed" || action === "uncommitted"
    ? history(`git.did.${action}`, { thing })
    : action === "activated" || action === "deactivated" ? history(`line.what.${action}`, { thing })
    : t(`coordinatorCard.historyResult.${action}`, { thing });
  if (target.kind === "model-rule") {
    const key = modelRuleKeySchema.parse(JSON.parse(target.id));
    const subject = modelRuleTargetLabel(history, key, projectsById, title ?? key.work ?? "", t("coordinatorCard.handoff.global"));
    const text = key.kind === "row" ? operation(history("field.modelRow")) : t("coordinatorCard.settingResult.models");
    return { change, icon, subject, text };
  }

  const check = target.kind === "check";
  const folder = isCheckFolder(target);
  if (target.kind === "automation-approval") {
    return { change, icon, subject: change.project ?? undefined, text: t("coordinatorCard.settingResult.approval") };
  }
  const kind = target.kind === "git" ? history("kind.git") : thingName(history, change);
  const thing = check && !folder ? `${kind} ${target.id}` : kind;
  const subject = folder ? target.id : check ? title : change.project ?? undefined;
  const text = operation(thing);
  return { change, icon, subject, text };
}
