import { modelRuleKeySchema } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import type { IconName } from "@/components/ui/icon";
import { capitalized } from "@/domain/day-clock";
import { KIND_ICON, isCheckFolder, modelRuleTargetLabel, thingName } from "@/features/change-history/format";
import type { SlipChange } from "./handoff";

const projectsById = new Map<string, string>();

/** Scope stays on the face of a receipt. Names belong to the link and its expanded details. */
export type ChangeLine = { change: SlipChange; icon: IconName; text: string; short: string; subject?: string; warning?: string };

export function changeSlip(change: SlipChange, t: TFunction<"ui">, history: TFunction<"changes">): ChangeLine {
  const project = change.kind === "automation" ? null : change.project;
  const scoped = change.kind === "history" && change.target.kind === "policy"
    || change.kind === "setting" && (change.area === "behavior" || change.area === "notifications");
  const scope = project ?? (scoped ? history("scope.global") : null);
  const words = (label: (context?: "short") => string) => {
    const prefix = scope ? `${scope} · ` : "";
    return { text: prefix + label(), short: (scope ? `${scope}·` : "") + label("short") };
  };
  const setting = (area: Extract<SlipChange, { kind: "setting" }>["area"] | "models") =>
    words(context => t(`coordinatorCard.settingResult.${area}`, { context }));

  if (change.kind === "automation") {
    const { id, name, action, mismatch } = change;
    return {
      change, icon: "automation", subject: name,
      ...words(context => t(`coordinatorCard.automationResult.${action}`, { id, context })),
      warning: mismatch && t("coordinatorCard.automationResult.notBadge", { id: mismatch }),
    };
  }
  if (change.kind === "setting") {
    return { change, icon: change.area === "exclusions" ? "changeHistory" : "settings", ...setting(change.area) };
  }

  const { action, target, title } = change;
  const icon = KIND_ICON[target.kind];
  const operation = (thing: string, short = thing) => words(context => {
    if (action === "referenced" || action === "merged" || action === "committed" || action === "uncommitted")
      return history(`git.did.${action}`, { thing });
    if (action === "activated" || action === "deactivated") return history(`line.what.${action}`, { thing });
    return t(`coordinatorCard.historyResult.${action}`, { thing: context ? short : thing, context });
  });
  if (target.kind === "model-rule") {
    const key = modelRuleKeySchema.parse(JSON.parse(target.id));
    const subject = modelRuleTargetLabel(history, key, projectsById, title ?? key.work ?? "");
    const label = key.kind === "row" ? operation(history("field.modelRow"), t("coordinatorCard.historyResult.row")) : setting("models");
    return { change, icon, subject, ...label };
  }
  if (target.kind === "automation-approval") {
    const name = t("automations:approval.projectLabel");
    return { change, icon, ...words(context => t("coordinatorCard.settingResult.approval", { setting: name, context })) };
  }

  const kind = target.kind === "git" ? history("kind.git") : capitalized(thingName(history, change));
  if (isCheckFolder(target)) {
    return { change, icon, subject: target.id, ...operation(kind, t("coordinatorCard.historyResult.folder")) };
  }
  if (target.kind === "check") return { change, icon, subject: title, ...operation(t("coordinatorCard.historyResult.check", { kind, id: target.id })) };
  return { change, icon, ...operation(kind) };
}
