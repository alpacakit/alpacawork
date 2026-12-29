import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { SAMPLE_PROJECT_NAME } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { DisclosureBody, DisclosureRow } from "@/components/ui/disclosure";
import { Sentences } from "@/components/ui/sentences";
import { Tag } from "@/components/ui/tag";
import { useWorkspaceInfo } from "@/data/queries";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";
import { cn } from "@/lib/utils";
import { GUIDE_LEVELS, type GuideDefinition, type GuideLevel, type GuideOffer, type GuideScreen } from "./guide-definition";
import { askApartFromGuides, going, startGuide } from "./guide-state";
import { GUIDES } from "./guides";
import { useGuideScreen, useGuideStage } from "./use-guide";

type LearnAction = { label: string; run: () => void };
/**
 * A guide as the lists show it: the trouble it takes away (`title`), what the person gets, or can do now that it is cleared
 * (`lead`), about how long it takes, its button, and `restart` for one left partway. `tips`: further things to ask for on
 * the same subject.
 */
export type LearnRow = { key: string; level: GuideLevel; title: string; lead: string; minutes: number; done: boolean; action: LearnAction; restart?: LearnAction; tips: readonly LearnAction[] };

type Offered = GuideDefinition & { offer: GuideOffer };
/** Whether a guide's steps are said on this kind of screen. */
const isHere = (guide: GuideDefinition, screen: GuideScreen | null) => !guide.on || guide.on === screen;
/**
 * One row for each guide offered on this screen, in the order of `guides`: How to use, the next step and a guide's end
 * read the same ones. One whose steps are said on the other kind of screen only (the first request, on a phone) has its
 * request to send here, and a Task finished clears it. `before` runs ahead of a row's action (to close what the rows
 * stand in). `guides` is the same list every render.
 */
export function useGuideRows(before: () => void = () => {}, guides = GUIDES): LearnRow[] {
  const t = useTranslation(["chrome", "tree"]).t as TFunction;
  const screen = useGuideScreen();
  const finished = useWorkspaceInfo(info => (info.counts.closed.root?.finished ?? 0) > 0);
  return guides.filter((guide): guide is Offered => !!guide.offer).map(guide => {
    const { level, trouble, gain, cleared, minutes, request, tips = [], useShown } = guide.offer;
    // The list is fixed, so these are the same hooks every render.
    const stage = useGuideStage(guide), offered = !useShown || !!useShown(), here = isHere(guide, screen);
    const done = !!stage?.read || !here && !!stage && finished;
    // Put aside or still going, it goes on where it is; from its start only where that is asked for.
    const begun = here && !!stage && stage.stage !== "done";
    const start = (afresh?: boolean) => () => { before(); startGuide(guide.id, guides, afresh); };
    const ask = (words: (t: TFunction) => string) => () => { before(); askApartFromGuides(words(t)); };
    return { shown: offered && (here || !!request), key: guide.id, level, title: trouble(t), lead: (done ? cleared : gain)(t), minutes, done,
      action: { label: t(begun ? "chrome:howItWorks.resume" : done ? "chrome:howItWorks.again" : "chrome:howItWorks.try"), run: here || !request ? start() : ask(request) },
      ...begun && { restart: { label: t("chrome:howItWorks.restart"), run: start(true) } },
      tips: tips.map(({ label, request }) => ({ label: label(t), run: ask(request) })) };
  }).filter(row => row.shown);
}

/** What to go on to: the first guide not cleared yet after the last one that is (`ended` counts as such), or else before it. */
export const useNextRow = (ended?: string) => {
  const rows = useGuideRows(), over = (row: LearnRow) => row.done || row.key === ended;
  return rows.slice(rows.map(over).lastIndexOf(true) + 1).concat(rows).find(row => !over(row));
};

/**
 * Rows of things to learn: each one's trouble (marked once cleared) and what takes it away, then in a column of one width,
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
        {row.restart && <Button variant="ref" data-how-to-restart className="touch-target-y" onClick={row.restart.run}>{row.restart.label}</Button>}
      </span>
      <span className="flex flex-col items-stretch gap-1 text-center">
        <Button data-how-to-action variant={row.key === primary ? "primary" : "outline"} onClick={row.action.run}>{row.action.label}</Button>
        <span data-how-to-minutes className="text-xs text-muted">{t("tree:guide.minutes", { minutes: row.minutes })}</span>
      </span>
    </li>)}
  </ul>;
}

/**
 * Every guide by level, the one the person is on open: a level's name, how much of it is cleared, its rows, and under
 * them what else can be asked for on the same subjects. A level with nothing to offer on this screen is left out.
 */
export function LearnLevels({ rows }: { rows: readonly LearnRow[] }) {
  const { t } = useTranslation("chrome");
  const next = rows.find(row => !row.done);
  const [open, setOpen] = useState<GuideLevel | null>(next?.level ?? null);
  const id = useId();
  return <div className="flex flex-col divide-y divide-line">{GUIDE_LEVELS.map(level => {
    const own = rows.filter(row => row.level === level), cleared = own.filter(row => row.done).length;
    if (!own.length) return null;
    const shown = open === level, tips = own.flatMap(row => row.tips);
    return <section key={level} data-how-to-level={level} className="py-1.5 first:pt-0">
      <DisclosureRow open={shown} aria-controls={`${id}-${level}`} className="w-full py-1.5" onClick={() => setOpen(shown ? null : level)}
        count={cleared === own.length ? t("howItWorks.done") : cleared ? `${cleared}/${own.length}` : undefined}>
        <span className="font-semibold">{t(`howItWorks.level.${level}`)}</span>
        <span className="min-w-0 text-muted">{t(`howItWorks.levelLead.${level}`)}</span>
      </DisclosureRow>
      <DisclosureBody open={shown} id={`${id}-${level}`}>
        <div className="flex flex-col gap-2 pt-1 pb-2">
          {level !== "first" && <p className="m-0 text-xs text-muted"><Sentences words={t("howItWorks.practice", { project: SAMPLE_PROJECT_NAME })} /></p>}
          <LearnList rows={own} primary={next?.key} />
          {tips.length > 0 && <div data-how-to-tips className="border-t border-line pt-2">
            <span className="text-xs text-muted">{t("howItWorks.tips")}</span>
            <ul className="m-0 mt-1 flex list-none flex-col items-start gap-1 p-0">{tips.map(tip =>
              <li key={tip.label}><Button variant="ref" className="touch-target-y text-start" onClick={tip.run}>{tip.label}</Button></li>)}</ul>
          </div>}
        </div>
      </DisclosureBody>
    </section>;
  })}</div>;
}

/** Whether this browser put the next steps away. */
export const nextStepsHidden = deviceValue<boolean>("alpacawork.nextSteps", {
  read: raw => raw === "hidden" ? true : null,
  write: hidden => hidden ? "hidden" : "shown",
}, false);

/**
 * The next step is offered once any walkthrough is cleared here, while one is left that is not and none is going on, and
 * until hidden. One whose steps are not said on this kind of screen holds nothing back.
 */
export function useNextSteps(): boolean {
  const hidden = useDeviceValue(nextStepsHidden);
  const rows = useGuideRows(), left = !!useNextRow(), screen = useGuideScreen();
  // GUIDES is fixed, so these are the same hooks every render.
  const busy = GUIDES.map(guide => !!going(useGuideStage(guide)) && guide.kind === "course" && isHere(guide, screen)).some(Boolean);
  return !hidden && left && !busy && rows.some(row => row.done);
}

/** What to try next, in an empty part of the screen: one thing at a time, the rest under How to use. */
export function NextSteps({ className }: { className?: string }) {
  const { t } = useTranslation("chrome");
  const next = useNextRow();
  if (!next) return null;
  return <section data-next-steps className={cn("flex w-full max-w-130 flex-col gap-3 text-left text-sm", className)}>
    <div className="flex items-center gap-3">
      <h2 className="m-0 min-w-0 flex-1 text-base font-semibold">{t("howItWorks.next", { level: t(`howItWorks.level.${next.level}`) })}</h2>
      <Button variant="quiet" data-next-steps-hide className="flex-none" onClick={() => nextStepsHidden.set(true)}>{t("howItWorks.nextHide")}</Button>
    </div>
    <LearnList rows={[next]} primary={next.key} />
  </section>;
}
