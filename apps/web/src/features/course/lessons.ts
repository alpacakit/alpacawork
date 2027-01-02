import type { TFunction } from "i18next";
import { SNIPPET_MARK } from "@alpacawork/contract";
import { openAutomationsList } from "@/features/automations/open";
import { openSettings } from "@/state/dialog-store";
import { AnalysisPicture, AutomationPicture, ChecksPicture, ConversationsPicture, ModelPicture, PolicyPicture, ReviewPicture, SnippetPicture } from "./pictures";

/** Where what a page is about is set: each place with what is decided there, and a request that changes it from the input. */
export type LessonSetting = { places: readonly { name: string; what: string; open: () => void }[]; ask?: string };
/** The feature a page is about, by the name the app gives it, and what it is for. `plain`: the page is headed by these alone. */
export type LessonFeature = { name: string; what: string; plain?: true };
type LessonExtra = { feature: (t: TFunction) => LessonFeature; Picture?: () => React.ReactNode; setting?: (t: TFunction) => LessonSetting };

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

/** What a walkthrough's page shows besides its words, by the walkthrough's ID. The first request has no picture, and one that sets nothing has no `setting`. */
export const LESSONS: Partial<Record<string, LessonExtra>> = {
  computer: { feature: t => ({ name: t("chrome:face.use"), what: t("chrome:course.feature.task") }) },
  snippet: { feature: t => ({ name: tabName(t, "snippets"), what: t("chrome:course.feature.snippets", { mark: SNIPPET_MARK }), plain: true }),
    Picture: SnippetPicture, setting: t => ({ places: [tab(t, "snippets", t("chrome:course.setting.snippet"))], ask: t("chrome:course.setting.snippetAsk") }) },
  policy: { feature: t => ({ name: tabName(t, "policy"), what: t("chrome:course.feature.policy") }),
    Picture: PolicyPicture, setting: t => ({ places: [tab(t, "policy", t("chrome:course.setting.policy"))], ask: t("chrome:course.setting.policyAsk") }) },
  checks: { feature: t => ({ name: tabName(t, "checks"), what: t("chrome:course.feature.checks") }),
    Picture: ChecksPicture, setting: t => ({ places: [tab(t, "checks", t("chrome:course.setting.checks"))], ask: t("chrome:course.setting.checksAsk") }) },
  model: { feature: t => ({ name: tabName(t, "models"), what: t("chrome:course.feature.models") }),
    Picture: ModelPicture, setting: t => ({ places: [tab(t, "models", t("chrome:course.setting.model"))], ask: t("chrome:course.setting.modelAsk") }) },
  review: { feature: t => ({ name: t("chrome:course.feature.both", { one: tabName(t, "policy"), other: tabName(t, "models") }), what: t("chrome:course.feature.review") }),
    Picture: ReviewPicture, setting: t => ({ places: [tab(t, "policy", t("chrome:course.setting.reviewPolicy")), tab(t, "models", t("chrome:course.setting.reviewModel"))],
    ask: t("chrome:course.setting.reviewAsk") }) },
  conversations: { feature: t => ({ name: tabName(t, "checks"), what: t("chrome:course.feature.checks") }),
    Picture: ConversationsPicture, setting: t => ({ places: [tab(t, "checks", t("chrome:course.setting.conversations"))], ask: t("chrome:course.setting.conversationsAsk") }) },
  automation: { feature: t => ({ name: t("automations:list.title"), what: t("chrome:course.feature.automations") }),
    Picture: AutomationPicture, setting: t => ({ places: [{ name: t("automations:list.title"), what: t("chrome:course.setting.automation"), open: openAutomationsList }],
    ask: t("chrome:course.setting.automationAsk") }) },
  analysis: { feature: t => ({ name: t("chrome:face.analysis"), what: t("chrome:course.feature.analysis") }),
    Picture: AnalysisPicture },
};
