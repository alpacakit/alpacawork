import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useProjects, useWriteDisabled } from "@/data/queries";
import { settingsFaceKind, useDialogStore, type OpenDialog, type SettingsTab } from "@/state/dialog-store";
import { useNarrow } from "@/state/view-store";
import { projectSettingsTarget } from "./settings-face";

type Example = { label: string; words: string };
type Guidance = { placeholder: string; examples: Example[] };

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
  models: ["settings.ask.ai.fallback"],
  ai: ["settings.ask.ai.setup", "settings.ask.ai.specialist"],
  snippets: ["settings.ask.snippets.review"],
  skills: [],
  notifications: ["settings.ask.notifications.actionOnly", "settings.ask.notifications.quiet", "settings.ask.notifications.mobile"],
  projects: [],
  general: ["settings.ask.general.timeout"],
  apps: [],
  host: ["settings.ask.host.load"],
  update: [],
} as const satisfies Record<SettingsTab, readonly string[]>;

const PROJECT_EXAMPLE_KEYS = ["settings.ask.project.policy", "settings.ask.project.field", "settings.ask.project.summary"] as const;
const CREATE_EXAMPLE_KEYS = ["settings.ask.create.fromGoal", "settings.ask.create.child"] as const;

const labeledExample = (t: TFunction<"panels">, key: string, values?: Record<string, string>): Example => ({
  label: t(`${key}.label`),
  words: values ? t(`${key}.words`, values) : t(`${key}.words`),
});

/** Desktop settings tabs share one always-available placeholder; tabs with quick-insert prompts also list short-labeled examples. */
export function settingsGuidance(t: TFunction<"panels">, dialog: OpenDialog | null, narrow: boolean,
  projects: readonly { id: string; title: string }[]): Guidance | null {
  const face = settingsFaceKind(dialog, narrow);
  if (face === "create") return {
    placeholder: t("settings.ask.create.placeholder"),
    examples: CREATE_EXAMPLE_KEYS.map(key => labeledExample(t, key)),
  };
  if (face === "project" && dialog?.kind === "project") {
    const id = projectSettingsTarget(dialog, projects);
    const project = projects.find(each => each.id === id);
    if (!project) return null;
    const values = { project: project.title, id: project.id };
    const display = { project: shortProjectName(project.title) };
    return {
      placeholder: t("settings.ask.project.placeholder", display),
      examples: PROJECT_EXAMPLE_KEYS.map(key => labeledExample(t, key, values)),
    };
  }
  if (face !== "settings" || dialog?.kind !== "settings") return null;
  const tab = dialog.tab ?? "ai";
  return {
    placeholder: t("settings.ask.placeholder"),
    examples: TAB_EXAMPLE_KEYS[tab].map(key => labeledExample(t, key)),
  };
}

export function useSettingsGuidance() {
  const { t } = useTranslation("panels");
  const narrow = useNarrow();
  const dialog = useDialogStore(state => settingsFaceKind(state.dialog, narrow) ? state.dialog : null);
  const disabled = useWriteDisabled(), projects = useProjects();
  return disabled ? null : settingsGuidance(t, dialog, narrow, projects);
}
