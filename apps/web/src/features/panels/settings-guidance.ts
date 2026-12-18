import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useProjects } from "@/data/queries";
import { settingsFaceKind, useDialogStore, type OpenDialog } from "@/state/dialog-store";
import { useNarrow } from "@/state/view-store";
import { projectSettingsTarget } from "./settings-face";

type Guidance = { placeholder: string; examples: string[] };

/** Each page either offers both kinds of help or uses the ordinary input hint. */
export function settingsGuidance(t: TFunction<"panels">, dialog: OpenDialog | null, narrow: boolean,
  projects: readonly { id: string; title: string }[]): Guidance | null {
  const face = settingsFaceKind(dialog, narrow);
  if (face === "create") return {
    placeholder: t("settings.ask.create.placeholder"),
    examples: [t("settings.ask.create.project"), t("settings.ask.create.child"), t("settings.ask.create.color")],
  };
  if (face === "project" && dialog?.kind === "project") {
    const id = projectSettingsTarget(dialog, projects);
    const project = projects.find(each => each.id === id);
    if (!project) return null;
    const values = { project: project.title };
    return {
      placeholder: t("settings.ask.project.placeholder", values),
      examples: [t("settings.ask.project.rename", values), t("settings.ask.project.color", values)],
    };
  }
  if (face !== "settings" || dialog?.kind !== "settings") return null;
  switch (dialog.tab) {
    case "ai": return {
      placeholder: t("settings.ask.ai.placeholder"),
      examples: [t("settings.ask.ai.tasks"), t("settings.ask.ai.coordinator"), t("settings.ask.ai.fallback")],
    };
    case "snippets": return {
      placeholder: t("settings.ask.snippets.placeholder"),
      examples: [t("settings.ask.snippets.add")],
    };
    case "notifications": return {
      placeholder: t("settings.ask.notifications.placeholder"),
      examples: [t("settings.ask.notifications.done"), t("settings.ask.notifications.review"), t("settings.ask.notifications.quiet")],
    };
    case "general": return {
      placeholder: t("settings.ask.general.placeholder"),
      examples: [t("settings.ask.general.theme"), t("settings.ask.general.language"), t("settings.ask.general.parallel")],
    };
    default: return null;
  }
}

export function useSettingsGuidance() {
  const { t } = useTranslation("panels");
  const narrow = useNarrow();
  const dialog = useDialogStore(state => settingsFaceKind(state.dialog, narrow) ? state.dialog : null);
  return settingsGuidance(t, dialog, narrow, useProjects());
}
