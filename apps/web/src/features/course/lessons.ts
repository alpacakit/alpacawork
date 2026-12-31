import type { TFunction } from "i18next";
import { openAnalysis } from "@/features/analysis/open";
import { openAutomationsList } from "@/features/automations/open";
import { openSettings } from "@/state/dialog-store";
import { AnalysisPicture, AutomationPicture, ChecksPicture, ConversationsPicture, ModelPicture, PolicyPicture, ReviewPicture, SnippetPicture } from "./pictures";

/** Where what a page is about is set: each place with what is decided there, and a request that changes it from the input. */
export type LessonSetting = { places: readonly { name: string; what: string; open: () => void }[]; ask?: string };
type LessonExtra = { Picture: () => React.ReactNode; setting: (t: TFunction) => LessonSetting };

type Tab = "snippets" | "policy" | "checks" | "models";
const tab = (t: TFunction, id: Tab, what: string) => ({
  name: t("chrome:course.setting.place", { tab: {
    snippets: t("panels:settings.tabs.snippets"), policy: t("panels:settings.tabs.policy"),
    checks: t("panels:settings.tabs.checks"), models: t("panels:settings.tabs.models"),
  }[id] }),
  what,
  open: () => { openSettings(id); },
});

/** What a walkthrough's page shows besides its words, by the walkthrough's ID. One without (the first request) has neither. */
export const LESSONS: Partial<Record<string, LessonExtra>> = {
  snippet: { Picture: SnippetPicture, setting: t => ({ places: [tab(t, "snippets", t("chrome:course.setting.snippet"))], ask: t("panels:settings.ask.snippets.short") }) },
  policy: { Picture: PolicyPicture, setting: t => ({ places: [tab(t, "policy", t("chrome:course.setting.policy"))], ask: t("panels:settings.ask.policy.publish") }) },
  checks: { Picture: ChecksPicture, setting: t => ({ places: [tab(t, "checks", t("chrome:course.setting.checks"))], ask: t("panels:settings.ask.checks.links") }) },
  model: { Picture: ModelPicture, setting: t => ({ places: [tab(t, "models", t("chrome:course.setting.model"))], ask: t("panels:settings.ask.models.research") }) },
  review: { Picture: ReviewPicture, setting: t => ({ places: [tab(t, "policy", t("chrome:course.setting.reviewPolicy")), tab(t, "models", t("chrome:course.setting.reviewModel"))],
    ask: t("chrome:course.setting.reviewAsk") }) },
  conversations: { Picture: ConversationsPicture, setting: t => ({ places: [tab(t, "checks", t("chrome:course.setting.conversations"))], ask: t("panels:settings.ask.checks.history") }) },
  automation: { Picture: AutomationPicture, setting: t => ({ places: [{ name: t("automations:list.title"), what: t("chrome:course.setting.automation"), open: openAutomationsList }],
    ask: t("automations:examples.week") }) },
  analysis: { Picture: AnalysisPicture, setting: t => ({ places: [{ name: t("chrome:face.analysis"), what: t("chrome:course.setting.analysis"), open: openAnalysis }] }) },
};
