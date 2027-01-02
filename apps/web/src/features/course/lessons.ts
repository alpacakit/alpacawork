import type { TFunction } from "i18next";
import { openAutomationsList } from "@/features/automations/open";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { AnalysisPicture, AutomationPicture, ChecksPicture, ModelPicture, PolicyPicture, RequestPicture, SnippetPicture } from "./pictures";

/**
 * Where what a page is about is set: each place with what is decided there, and a request that changes it from the input.
 * `hint`: how it is changed, where not both on the screen and by asking.
 */
export type LessonSetting = { places: readonly { name: string; what: string; open: () => void }[]; ask?: string; hint?: string };
type LessonExtra = { Picture: () => React.ReactNode; setting?: (t: TFunction, project: InView) => LessonSetting };
/** The project in view: what is set for it alone stands in its own settings. */
type InView = { id: string; title: string } | null;

type Tab = "snippets" | "policy" | "checks" | "models";
const tabName = (t: TFunction, id: Tab) => ({
  snippets: t("panels:settings.tabs.snippets"), policy: t("panels:settings.tabs.policy"),
  checks: t("panels:settings.tabs.checks"), models: t("panels:settings.tabs.models"),
})[id];
const tab = (t: TFunction, id: Tab, what: string) => ({
  name: t("chrome:course.setting.place", { tab: tabName(t, id) }),
  what,
  open: () => { openSettings(id); },
});
/** The models: in the settings of the project in view, where the order tried stands, or for all with none in view. */
const models = (t: TFunction, project: InView) => ({ ...tab(t, "models", t("chrome:course.setting.model")), ...project && {
  name: t("chrome:course.setting.placeIn", { project: project.title, tab: tabName(t, "models") }),
  open: () => useDialogStore.getState().openProject(project.id, "models"),
} });

/** What a walkthrough's page shows besides its words, by the walkthrough's ID. One that sets nothing has no `setting`. */
export const LESSONS: Partial<Record<string, LessonExtra>> = {
  computer: { Picture: RequestPicture },
  snippet: { Picture: SnippetPicture, setting: t => ({ places: [tab(t, "snippets", t("chrome:course.setting.snippet"))], ask: t("chrome:course.setting.snippetAsk") }) },
  policy: { Picture: PolicyPicture, setting: t => ({ places: [tab(t, "policy", t("chrome:course.setting.policy"))], ask: t("chrome:course.setting.policyAsk") }) },
  checks: { Picture: ChecksPicture, setting: t => ({ places: [tab(t, "checks", t("chrome:course.setting.checks"))], ask: t("chrome:course.setting.checksAsk"), hint: t("chrome:course.setting.checksHint") }) },
  model: { Picture: ModelPicture, setting: (t, project) => ({ places: [models(t, project)], ask: t("chrome:course.setting.modelAsk") }) },
  automation: { Picture: AutomationPicture, setting: t => ({ places: [{ name: t("automations:list.title"), what: t("chrome:course.setting.automation"), open: openAutomationsList }],
    ask: t("chrome:course.setting.automationAsk") }) },
  analysis: { Picture: AnalysisPicture },
};
