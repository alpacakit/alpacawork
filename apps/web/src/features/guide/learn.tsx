import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { useConversationSources } from "@/features/checks/conversation-sources";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";
import { cn } from "@/lib/utils";
import { TOURS, TOUR_OFFERS, askOnHome, conversationRequest, firstGuideRead, type GuideId, type GuideTour } from "./guide-definition";
import { guideStages, startTour } from "./guide-state";

type LearnAction = { label: string; run: () => void };
/**
 * A thing to learn: the trouble it takes away (`title`), what the person gets (`lead`), about how long its walkthrough
 * takes (`minutes`, none where it only opens a screen), and its button. `also` is a second way into the same thing,
 * offered as a link under the row's line.
 */
export type LearnRow = { key: string; title: string; lead: string; minutes?: number; done?: boolean; action: LearnAction; also?: LearnAction };

/** A walkthrough read to its end on this browser. */
export const useDone = (guide: GuideId) => {
  const stage = useDeviceValue(guideStages[guide]);
  return stage?.stage === "done" && !!stage.read;
};

/**
 * One row for each feature that can be tried, in the order they are offered: How to use and the next steps show the same
 * ones. `before` runs ahead of a row's action (to close what the rows stand in).
 */
export function useFeatureRows(before: () => void = () => {}): LearnRow[] {
  const { t } = useTranslation(["chrome", "panels", "tree"]);
  const conversations = useConversationSources();
  // Each written out, so the extractor reads the keys.
  const words: Record<GuideTour, readonly [title: string, lead: string]> = {
    policy: [t("howItWorks.policy"), t("howItWorks.policyLead")],
    checks: [t("howItWorks.checks"), t("howItWorks.checksLead")],
    model: [t("howItWorks.model"), t("howItWorks.modelLead")],
    automation: [t("howItWorks.automation"), t("howItWorks.automationLead")],
    analysis: [t("howItWorks.analysis"), t("howItWorks.analysisLead")],
  };
  // TOURS is fixed, so these are the same hooks every render.
  return TOURS.map(tour => {
    const [title, lead] = words[tour];
    const action = { label: t("howItWorks.try"), run: () => { before(); startTour(tour); } };
    // Checks can also be found in the person's past conversations, where this PC has any.
    const also = tour === "checks" && conversations ? { label: t("panels:settings.checks.fromConversations"),
      run: () => { before(); askOnHome(conversationRequest(t as TFunction)); } } : undefined;
    return { key: tour, title, lead, minutes: TOUR_OFFERS[tour].minutes, done: useDone(tour), action, also };
  });
}

/**
 * Rows of things to learn: each one's trouble (marked once done) and what takes it away, then in a column of one width,
 * so they line up down the rows, its button and about how long it takes.
 */
export function LearnList({ rows, primary }: { rows: readonly LearnRow[]; primary?: string }) {
  const { t } = useTranslation(["chrome", "tree"]);
  return <ul className="m-0 list-none divide-y divide-line p-0">
    {rows.map(row => <li key={row.key} data-how-to-row={row.key} className="grid grid-cols-[minmax(0,1fr)_5.5rem] items-start gap-x-3 py-2.5 first:pt-0">
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <span className="font-semibold text-balance [word-break:auto-phrase]">{row.title}
          {row.done && <Tag data-how-to-done tone="ok-tint" className="ms-2">{t("howItWorks.done")}</Tag>}</span>
        <span className="text-muted [word-break:auto-phrase]">{row.lead}</span>
        {row.also && <Button variant="ref" data-how-to-also className="touch-target-y" onClick={row.also.run}>{row.also.label}</Button>}
      </span>
      <span className="flex flex-col items-stretch gap-1 text-center">
        <Button data-how-to-action variant={row.key === primary ? "primary" : "outline"} onClick={row.action.run}>{row.action.label}</Button>
        {row.minutes && <span data-how-to-minutes className="text-xs text-muted">{t("tree:guide.minutes", { minutes: row.minutes })}</span>}
      </span>
    </li>)}
  </ul>;
}

/** Whether this browser put the next steps away. */
export const nextStepsHidden = deviceValue<boolean>("alpacawork.nextSteps", {
  read: raw => raw === "hidden" ? true : null,
  write: hidden => hidden ? "hidden" : "shown",
}, false);

/** The next steps are offered once the first guide is read to its end here, while a feature is untried and until hidden. */
export function useNextSteps(): boolean {
  const computer = useDeviceValue(guideStages.computer), phone = useDeviceValue(guideStages.phone);
  const hidden = useDeviceValue(nextStepsHidden);
  // TOURS is fixed, so these are the same hooks every render.
  const done = TOURS.map(useDone);
  return !hidden && firstGuideRead(computer, phone) && done.includes(false);
}

/** What to try after the first guide, in an empty part of the screen. */
export function NextSteps({ className }: { className?: string }) {
  const { t } = useTranslation("chrome");
  const rows = useFeatureRows();
  return <section data-next-steps className={cn("flex w-full max-w-130 flex-col gap-3 text-left text-sm", className)}>
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <h2 className="m-0 text-base font-semibold">{t("howItWorks.next")}</h2>
        <p className="m-0 text-muted [word-break:auto-phrase]">{t("howItWorks.nextLead")}</p>
      </div>
      <Button variant="quiet" data-next-steps-hide className="flex-none" onClick={() => nextStepsHidden.set(true)}>{t("howItWorks.nextHide")}</Button>
    </div>
    <LearnList rows={rows} primary={rows.find(row => !row.done)?.key} />
  </section>;
}
