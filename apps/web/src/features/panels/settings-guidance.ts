import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { Example } from "@/components/ui/example-list";
import { useProjects, useWorkspaceWritable } from "@/data/queries";
import { SETTINGS_TABS, settingsSurfaceKind, type OpenDialog, type SettingsTab } from "@/state/dialog-store";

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
  general: ["settings.ask.general.parallel", "settings.ask.general.runMinutes", "settings.ask.general.theme"],
  ai: ["settings.ask.ai.add", "settings.ask.ai.signIn", "settings.ask.ai.models"],
  models: ["settings.ask.models.coordinator", "settings.ask.models.research", "settings.ask.models.fallback"],
  skills: ["settings.ask.skills.recommend", "settings.ask.skills.browser", "settings.ask.skills.update"],
  snippets: ["settings.ask.snippets.short", "settings.ask.snippets.review", "settings.ask.snippets.past"],
  checks: ["settings.ask.checks.links", "settings.ask.checks.phone", "settings.ask.checks.history"],
  policy: ["settings.ask.policy.publish", "settings.ask.policy.tidy", "settings.ask.policy.history"],
  projects: ["settings.ask.projects.create", "settings.ask.projects.folder", "settings.ask.projects.rename"],
  notifications: ["settings.ask.notifications.night", "settings.ask.notifications.load", "settings.ask.notifications.done"],
  apps: ["settings.ask.apps.connect", "settings.ask.apps.trouble"],
  host: ["settings.ask.host.slow", "settings.ask.host.lower", "settings.ask.host.running"],
  update: ["settings.ask.update.news", "settings.ask.update.pause"],
} as const satisfies Record<SettingsTab, readonly string[]>;

const PROJECT_EXAMPLE_KEYS = ["settings.ask.project.policy", "settings.ask.project.notifications", "settings.ask.project.summary"] as const;
const CREATE_EXAMPLE_KEYS = ["settings.ask.create.blog", "settings.ask.create.child"] as const;

/** A request shown whole on its row, and the same words put into the draft. */
const example = (name: string, words: string): Example => ({ name, label: words, words });

/** The settings' tabs share one placeholder; each page lists requests of its own, short enough to read on its row. */
export function settingsGuidance(t: TFunction<"panels">, dialog: OpenDialog | null,
  projects: readonly { id: string; title: string }[]): Guidance | null {
  const face = settingsSurfaceKind(dialog);
  if (face === "create") return {
    placeholder: t("settings.ask.create.placeholder"),
    examples: CREATE_EXAMPLE_KEYS.map(key => example(key, t(key))),
  };
  if (face === "project" && dialog?.kind === "project") {
    const project = projects.find(each => each.id === dialog.project);
    if (!project) return null;
    const display = { project: shortProjectName(project.title) };
    return {
      placeholder: t("settings.ask.project.placeholder", display),
      // The row says "this project"; the words sent name it, as whoever reads them does not see this page.
      examples: PROJECT_EXAMPLE_KEYS.map(key => ({ name: key, label: t(key, { project: t("settings.ask.thisProject") }),
        words: t(key, { project: `${project.title} (${project.id})` }) })),
    };
  }
  if (face !== "settings" || dialog?.kind !== "settings") return null;
  const tab = dialog.tab ?? SETTINGS_TABS[0];
  return {
    placeholder: t("settings.ask.placeholder"),
    examples: TAB_EXAMPLE_KEYS[tab].map(key => example(key, t(key))),
  };
}

/**
 * The examples go into the draft, which is the device's own, so they stand wherever the draft can be written: a
 * connection being opened again takes nothing away, and nothing under them moves when it is back.
 */
export function useSettingsGuidance(dialog: OpenDialog | null) {
  const { t } = useTranslation("panels");
  const writable = useWorkspaceWritable(), projects = useProjects();
  return writable ? settingsGuidance(t, dialog, projects) : null;
}
