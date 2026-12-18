import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useProjects, useWriteDisabled } from "@/data/queries";
import { settingsFaceKind, useDialogStore, type OpenDialog, type SettingsTab } from "@/state/dialog-store";
import { useNarrow } from "@/state/view-store";
import { projectSettingsTarget } from "./settings-face";

type Example = { label: string; words: string };
type Guidance = { placeholder: string; examples: Example[] };

const example = (words: string, label = words): Example => ({ words, label });
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function shortProjectName(title: string) {
  let visible = "", count = 0;
  for (const { segment } of segmenter.segment(title.trim())) {
    if (count++ === 18) return `${visible.trimEnd()}…`;
    visible += segment;
  }
  return visible;
}

const TAB_EXAMPLE_KEYS = {
  ai: ["settings.ask.ai.tasks", "settings.ask.ai.coordinator", "settings.ask.ai.fallback"],
  snippets: ["settings.ask.snippets.add"],
  skills: [],
  notifications: ["settings.ask.notifications.done", "settings.ask.notifications.review", "settings.ask.notifications.quiet"],
  projects: [],
  general: ["settings.ask.general.theme", "settings.ask.general.language", "settings.ask.general.parallel"],
  apps: [],
  host: [],
  update: [],
} as const satisfies Record<SettingsTab, readonly string[]>;

/** Each settings page gives a tailored input placeholder; tabs with quick-insert prompts also list examples. */
export function settingsGuidance(t: TFunction<"panels">, dialog: OpenDialog | null, narrow: boolean,
  projects: readonly { id: string; title: string }[]): Guidance | null {
  const face = settingsFaceKind(dialog, narrow);
  if (face === "create") return {
    placeholder: t("settings.ask.create.placeholder"),
    examples: [t("settings.ask.create.project"), t("settings.ask.create.child"), t("settings.ask.create.color")].map(words => example(words)),
  };
  if (face === "project" && dialog?.kind === "project") {
    const id = projectSettingsTarget(dialog, projects);
    const project = projects.find(each => each.id === id);
    if (!project) return null;
    const values = { project: project.title };
    const display = { project: shortProjectName(project.title) };
    return {
      placeholder: t("settings.ask.project.placeholder", display),
      examples: [
        example(t("settings.ask.project.rename", values), t("settings.ask.project.rename", display)),
        example(t("settings.ask.project.color", values), t("settings.ask.project.color", display)),
      ],
    };
  }
  if (face !== "settings" || dialog?.kind !== "settings") return null;
  const tab = dialog.tab ?? "ai";
  return {
    placeholder: t(`settings.ask.${tab}.placeholder`),
    examples: TAB_EXAMPLE_KEYS[tab].map(key => example(t(key))),
  };
}

export function useSettingsGuidance() {
  const { t } = useTranslation("panels");
  const narrow = useNarrow();
  const dialog = useDialogStore(state => settingsFaceKind(state.dialog, narrow) ? state.dialog : null);
  const disabled = useWriteDisabled(), projects = useProjects();
  return disabled ? null : settingsGuidance(t, dialog, narrow, projects);
}
