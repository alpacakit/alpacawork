import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { Sentences } from "@/components/ui/sentences";
import { Tag } from "@/components/ui/tag";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";
import { cn } from "@/lib/utils";
import type { GuideDefinition, GuideOffer } from "./guide-definition";
import { askApartFromGuides, startGuide } from "./guide-state";
import { GUIDES } from "./guides";
import { useGuideScreen, useGuideStage } from "./use-guide";

type LearnAction = { label: string; run: () => void };
/**
 * A thing to learn: the trouble it takes away (`title`), what the person gets (`lead`), about how long its walkthrough
 * takes (`minutes`, none where it only opens a screen), and its button. `links` are other ways into the same thing,
 * offered under the row's line.
 */
export type LearnRow = { key: string; title: string; lead: string; minutes?: number; done?: boolean; action: LearnAction; links?: readonly LearnAction[] };

/** A guide read to its end on this browser. */
const useDone = (guide: GuideDefinition) => {
  return !!useGuideStage(guide)?.read;
};

type Offered = GuideDefinition & { offer: GuideOffer };
/**
 * One row for each guide offered on this screen, in the order of `guides`: How to use and the next steps show the same
 * ones. `before` runs ahead of a row's action (to close what the rows stand in). `guides` is the same list every render.
 */
export function useGuideRows(before: () => void = () => {}, guides = GUIDES): (LearnRow & { starts: boolean })[] {
  const t = useTranslation(["chrome", "panels", "tree"]).t as TFunction;
  const screen = useGuideScreen();
  return guides.filter((guide): guide is Offered => !!guide.offer).map(guide => {
    const { trouble, gain, minutes, also } = guide.offer;
    // The list is fixed, so these are the same hooks every render.
    const stage = useGuideStage(guide), shown = also?.useShown();
    // Put aside or still going, it goes on where it is; from its start only where that is asked for.
    const begun = !!stage && stage.stage !== "done";
    const start = (afresh?: boolean) => () => { before(); startGuide(guide.id, guides, afresh); };
    return { key: guide.id, title: trouble(t), lead: gain(t), minutes, done: !!stage?.read, starts: !!guide.starts, on: guide.on,
      action: { label: begun ? t("chrome:howItWorks.resume") : t("chrome:howItWorks.try"), run: start() },
      links: [...begun ? [{ label: t("chrome:howItWorks.restart"), run: start(true) }] : [],
        ...also && shown ? [{ label: also.label(t), run: () => { before(); askApartFromGuides(also.request(t)); } }] : []] };
  }).filter(row => !row.on || row.on === screen);
}

/**
 * Rows of things to learn: each one's trouble (marked once done) and what takes it away, then in a column of one width,
 * so they line up down the rows, its button and about how long it takes.
 */
export function LearnList({ rows, primary }: { rows: readonly LearnRow[]; primary?: string }) {
  const { t } = useTranslation(["chrome", "tree"]);
  return <ul className="m-0 list-none divide-y divide-line p-0">
    {rows.map(row => <li key={row.key} data-how-to-row={row.key} className="grid grid-cols-[minmax(0,1fr)_5.5rem] items-start gap-x-3 py-2 first:pt-0">
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        {/* Spaced by a gap, so a mark that drops under a long title starts where the title does. */}
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-semibold"><span><Sentences words={row.title} /></span>
          {row.done && <Tag data-how-to-done tone="ok-tint">{t("howItWorks.done")}</Tag>}</span>
        <span className="text-muted"><Sentences words={row.lead} /></span>
        {!!row.links?.length && <span className="flex flex-wrap gap-x-4">{row.links.map(link =>
          <Button key={link.label} variant="ref" data-how-to-also className="touch-target-y" onClick={link.run}>{link.label}</Button>)}</span>}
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

/**
 * The next steps are offered once any walkthrough is read to its end here, while one the person starts themselves is
 * untried, and until hidden.
 */
export function useNextSteps(): boolean {
  const hidden = useDeviceValue(nextStepsHidden);
  // GUIDES is fixed, so these are the same hooks every render.
  const guides = GUIDES.map(guide => ({ guide, done: useDone(guide) }));
  return !hidden && guides.some(({ guide, done }) => done && guide.kind === "course")
    && guides.some(({ guide, done }) => !done && !!guide.offer && !guide.starts);
}

/** What to try next, in an empty part of the screen. */
export function NextSteps({ className }: { className?: string }) {
  const { t } = useTranslation("chrome");
  const rows = useGuideRows().filter(row => !row.starts);
  return <section data-next-steps className={cn("flex w-full max-w-130 flex-col gap-3 text-left text-sm", className)}>
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <h2 className="m-0 text-base font-semibold">{t("howItWorks.next")}</h2>
        <p className="m-0 text-muted"><Sentences words={t("howItWorks.nextLead")} /></p>
      </div>
      <Button variant="quiet" data-next-steps-hide className="flex-none" onClick={() => nextStepsHidden.set(true)}>{t("howItWorks.nextHide")}</Button>
    </div>
    <LearnList rows={rows} primary={rows.find(row => !row.done)?.key} />
  </section>;
}
