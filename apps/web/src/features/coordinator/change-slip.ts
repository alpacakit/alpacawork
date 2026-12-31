import { modelRuleKeySchema } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import type { IconName } from "@/components/ui/icon";
import { capitalized } from "@/domain/day-clock";
import { KIND_ICON, isCheckFolder, modelRuleTargetLabel, thingName } from "@/features/change-history/format";
import type { HandoffSlip, SlipChange } from "./handoff";

const projectsById = new Map<string, string>();

export type ChangeLine = { change: SlipChange; icon: IconName; text: string; subject?: string; work?: string; warning?: string };

function changeSlip(change: SlipChange, t: TFunction<"ui">, history: TFunction<"changes">): ChangeLine {
  const project = change.kind === "automation" ? null : change.project;
  const scoped = change.kind === "history" && change.target.kind === "policy"
    || change.kind === "setting" && (change.area === "behavior" || change.area === "notifications");
  const scope = project ?? (scoped ? history("scope.global") : null);
  const scopedText = (text: string) => scope ? `${scope}·${text}` : text;

  if (change.kind === "automation") {
    const { id, name, action, mismatch } = change;
    return {
      change, icon: "automation", subject: name,
      text: t(`coordinatorCard.automationResult.${action}`, { id }),
      warning: mismatch && t("coordinatorCard.automationResult.notBadge", { id: mismatch }),
    };
  }
  if (change.kind === "setting") {
    return { change, icon: change.area === "exclusions" ? "changeHistory" : "settings",
      text: scopedText(t(`coordinatorCard.settingResult.${change.area}`)) };
  }

  const { action, target, title } = change;
  const icon = KIND_ICON[target.kind];
  const operation = (thing: string) => {
    if (action === "referenced" || action === "merged" || action === "committed" || action === "uncommitted")
      return history(`git.did.${action}`, { thing });
    if (action === "activated" || action === "deactivated") return history(`line.what.${action}`, { thing });
    return t(`coordinatorCard.historyResult.${action}`, { thing });
  };
  if (target.kind === "model-rule") {
    const key = modelRuleKeySchema.parse(JSON.parse(target.id));
    const subject = modelRuleTargetLabel(history, key, projectsById, title ?? key.work ?? "");
    const text = key.kind === "row" ? operation(history("field.modelRow")) : t("coordinatorCard.settingResult.models");
    return { change, icon, subject, work: key.work ?? undefined, text: scopedText(text) };
  }
  if (target.kind === "automation-approval") {
    const setting = t("automations:approval.projectLabel");
    return { change, icon, text: scopedText(t("coordinatorCard.settingResult.approval", { setting })) };
  }

  const kind = target.kind === "git" ? history("kind.git") : capitalized(thingName(history, change));
  const folder = isCheckFolder(target);
  const check = target.kind === "check" && !folder;
  const thing = check ? t("coordinatorCard.historyResult.check", { kind, id: target.id }) : kind;
  return { change, icon, subject: folder ? target.id : check ? title : undefined, text: scopedText(operation(thing)) };
}

// Only qualify identical captions in this reply. Count repeats per target, even across renames.
export function displaySlips(slips: HandoffSlip[], t: TFunction<"ui">, history: TFunction<"changes">) {
  const captions = new Map<string, Map<string, ChangeLine[]>>();
  const rows = slips.map(slip => {
    if (!("changes" in slip)) return slip;
    const lines = slip.changes.map(change => changeSlip(change, t, history));
    const row = { ...slip, lines };
    const line = lines[0]!;
    const { change, text } = line;
    if (change.kind === "setting" || change.seq === null) return row;
    const id = change.kind === "automation" ? change.id : JSON.stringify([change.project, change.target.kind, change.target.id]);
    const targets = captions.get(text) ?? new Map<string, ChangeLine[]>();
    const repeats = targets.get(id) ?? [];
    repeats.push(line);
    targets.set(id, repeats);
    captions.set(text, targets);
    return row;
  });
  for (const targets of captions.values()) {
    const names = new Map<string, Set<string>>();
    for (const [id, repeats] of targets) {
      for (const { subject } of repeats) {
        if (!subject) continue;
        const ids = names.get(subject) ?? new Set<string>();
        names.set(subject, ids.add(id));
      }
    }
    for (const repeats of targets.values()) {
      repeats.forEach((line, index) => {
        if (targets.size > 1 && line.subject) {
          line.text += ` · ${line.subject}`;
          if (line.work && names.get(line.subject)!.size > 1) line.text += ` (${line.work})`;
        }
        if (repeats.length > 1) line.text += ` · ${t("coordinatorCard.handoff.occurrence", { number: index + 1 })}`;
      });
    }
  }
  return rows;
}
