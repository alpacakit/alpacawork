import type { TFunction } from "i18next";
import type { IconName } from "@/components/ui/icon";
import { KIND_ICON, isCheckFolder, thingName } from "@/features/change-history/format";
import { openAutomationBeside, openChangesBeside } from "@/features/inbox/state";
import type { SlipChange } from "./handoff";
import { openChange } from "./open-change";

type ChangeSlip = { icon: IconName; text: string; warning?: string; link: string; open: () => void };

export function changeSlip(change: SlipChange, t: TFunction<"ui">, history: TFunction<"changes">): ChangeSlip {
  if (change.kind === "automation") {
    const { id, action, mismatch } = change;
    const deleted = action === "deleted";
    return {
      icon: mismatch ? "caution" : "automation",
      text: t(`coordinatorCard.automationResult.${action}`, { id }),
      warning: mismatch && t("coordinatorCard.automationResult.notBadge", { id: mismatch }),
      link: deleted ? t("coordinatorCard.handoff.openHistory") : history("detail.openAutomation"),
      open: deleted ? () => openChangesBeside({ kind: "automation", target: id }) : () => openAutomationBeside(id),
    };
  }

  const scope = change.project ? `${change.project} · ` : "";
  const open = () => openChange(change);
  const settings = t("coordinatorCard.handoff.openSettings");
  if (change.kind === "setting") {
    const excluded = change.area === "exclusions";
    return {
      icon: excluded ? "changeHistory" : "settings",
      text: scope + t(`coordinatorCard.settingResult.${change.area}`),
      link: excluded ? t("coordinatorCard.handoff.openHistory") : settings,
      open,
    };
  }

  const { action, target } = change;
  const check = target.kind === "check";
  // Only check IDs and folder paths are display names. Model targets, for instance, are serialized keys.
  const thing = target.kind === "git" ? history("kind.git") : thingName(history, change);
  const what = action === "referenced" || action === "merged" || action === "committed" || action === "uncommitted"
    ? history(`git.did.${action}`, { thing }) : history(`line.what.${action}`, { thing });
  let link = settings;
  if (check || target.kind === "automation") {
    link = action === "removed" ? t("coordinatorCard.handoff.openHistory")
      : history(!check ? "detail.openAutomation" : isCheckFolder(target) ? "detail.openFolder" : "detail.openCheck");
  } else if (target.kind === "git" || target.kind === "file" || target.kind === "skill") {
    link = t("coordinatorCard.handoff.openHistory");
  }
  return { icon: KIND_ICON[target.kind], text: scope + what + (check ? ` · ${target.id}` : ""), link, open };
}
