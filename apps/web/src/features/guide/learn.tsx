import { useTranslation } from "react-i18next";
import { SAMPLE_PROJECT_NAME } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { Sentences } from "@/components/ui/sentences";
import { useDialogStore } from "@/state/dialog-store";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";
import { cn } from "@/lib/utils";
import { saidOn, type GuideDefinition, type GuideLevel, type GuideOffer, type GuideTip } from "./guide-definition";
import { askApartFromGuides, atLastWords, going, startGuide } from "./guide-state";
import { GUIDES } from "./guides";
import { useHasOwnProject, useIsPractised, usePracticeProject } from "./practice";
import { openCourse, useCourse } from "@/features/course/course-state";
import { useGuideScreen, useGuideStage } from "./use-guide";

type LearnAction = { label: string; run: () => void };
/**
 * A guide as the lists show it: the trouble it takes away (`title`), what the person gets, or can do now that it is cleared
 * (`lead`), about how long it takes, its button, and `restart` and where it goes on (`goesOn`) for one left partway. `ending`: at its last words. `tips`: further things to ask for on
 * the same subject. `name` and `steps`: what How to use calls it, and what its page says is done in it.
 */
export type LearnRow = { key: string; level: GuideLevel; name: string; title: string; lead: string; steps: readonly string[]; practice: boolean; minutes: number; done: boolean; going: boolean; ending: boolean; action: LearnAction; restart?: LearnAction; goesOn?: string; tips: readonly GuideTip[] };

type Offered = GuideDefinition & { offer: GuideOffer };
/**
 * One row for each guide offered on this screen, in the order of `guides`: How to use, the next step and a guide's end
 * read the same ones. One whose steps are said on the other kind of screen only (the first request, on a phone) has its
 * request to send here (useClearElsewhere). `before` runs ahead of a row's action (to close what the rows
 * stand in). `guides` is the same list every render.
 */
export function useGuideRows(before: () => void = () => {}, guides = GUIDES): LearnRow[] {
  const t = useTranslation(["chrome", "tree"]).t as TFunction;
  const screen = useGuideScreen(), practice = usePracticeProject(), practised = useIsPractised(practice);
  return guides.filter((guide): guide is Offered => !!guide.offer).map(guide => {
    const { level, name, trouble, gain, cleared, does, minutes, request, tips = [], useShown } = guide.offer;
    // The list is fixed, so these are the same hooks every render.
    const stage = useGuideStage(guide), offered = useShown?.() !== false, here = saidOn(guide, screen);
    const done = !!stage?.read;
    // Put aside or still going, it goes on where it is; from its start only where that is asked for, or it was begun in a practice project gone since.
    const over = atLastWords(guide, stage);
    const begun = here && (!guide.practice || !!practice && practised) && !!stage && stage.stage !== "done" && (stage.seen.length > 0 || !!stage.paused) && !over;
    const start = (afresh?: boolean) => () => { before(); startGuide(guide.id, guides, afresh); };
    const ask = (words: (t: TFunction) => string, of?: GuideDefinition) => () => { before(); askApartFromGuides(words(t), of); };
    return { shown: offered && (here || !!request), key: guide.id, level, name: name(t), title: trouble(t), lead: (done ? cleared : gain)(t), steps: does(t), practice: !!guide.practice, minutes, done, going: !!going(stage) && !over, ending: !!going(stage) && over,
      action: { label: t(begun ? "chrome:howItWorks.resume" : done ? "chrome:howItWorks.again" : "chrome:howItWorks.try"), run: here || !request ? start(over) : ask(request, guide) },
      ...begun && { restart: { label: t("chrome:howItWorks.restart"), run: start(true) }, goesOn: (guide.steps.find(step => step.id === stage.cursor) ?? guide.steps.find(step => step.goesOn))?.goesOn?.(t) }, tips };
  }).filter(row => row.shown);
}

/** What to go on to: the first guide not cleared yet after the last one that is (`ended` counts as such), or else before it. */
export const nextOf = (rows: readonly LearnRow[], ended?: string) => {
  const over = (row: LearnRow) => row.done || row.key === ended;
  return rows.slice(rows.map(over).lastIndexOf(true) + 1).concat(rows).find(row => !over(row));
};
/** Offered only on a computer: How to use, where it leads, opens nowhere else. */
export function useNextRow(ended?: string) {
  const next = nextOf(useGuideRows(), ended), screen = useGuideScreen();
  return screen === "computer" ? next : undefined;
}

/**
 * On from the practice project: a project of their own is made once a walkthrough is cleared; where there is one, what to
 * carry over to it is asked once something was set. None before.
 */
export function useOwnProject(rows: readonly LearnRow[], before: () => void = () => {}): LearnAction | null {
  const t = useTranslation(["chrome", "tree"]).t as TFunction;
  const own = useHasOwnProject();
  if (!rows.some(row => row.done && (!own || row.level !== "first"))) return null;
  return own ? { label: t("chrome:howItWorks.own"), run: () => { before(); askApartFromGuides(t("tree:guide.ownRequest", { project: SAMPLE_PROJECT_NAME })); } }
    : { label: t("chrome:howItWorks.ownFirst"), run: () => { before(); useDialogStore.getState().openProject(); } };
}

/** Whether this browser put the next steps away. */
export const nextStepsHidden = deviceValue<boolean>("alpacawork.nextSteps", {
  read: raw => raw === "hidden" ? true : null,
  write: hidden => hidden ? "hidden" : "shown",
}, false);

/**
 * The next step is offered once any walkthrough is cleared here, while one is left that is not and none is going on, and
 * until hidden; not beside How to use, open, which lists it itself. One whose steps are not said on this kind of screen
 * holds nothing back.
 */
export function useNextSteps(): boolean {
  const hidden = useDeviceValue(nextStepsHidden), course = useCourse();
  const rows = useGuideRows(), left = !!useNextRow(), screen = useGuideScreen();
  // GUIDES is fixed, so these are the same hooks every render.
  const busy = GUIDES.map(guide => !!going(useGuideStage(guide)) && guide.kind === "course" && saidOn(guide, screen)).some(Boolean);
  return !hidden && !course && left && !busy && rows.some(row => row.done);
}

/** Whether a walkthrough is at its last words, whose own button leads then. */
export const useGuideEnding = () => GUIDES.map(guide => atLastWords(guide, useGuideStage(guide))).some(Boolean);

/** What to try next, in an empty part of the screen: one thing at a time, or taking what was tried to their own work; the rest under How to use. */
export function NextSteps({ className }: { className?: string }) {
  const { t } = useTranslation(["chrome", "tree"]);
  const rows = useGuideRows(), next = nextOf(rows), own = useOwnProject(rows);
  if (!next) return null;
  return <section data-next-steps className={cn("flex w-full max-w-130 flex-col gap-3 text-left text-sm", className)}>
    <div className="flex items-center gap-3">
      <h2 className="m-0 min-w-0 flex-1 text-base font-semibold">{t("howItWorks.next")}</h2>
      <Button variant="quiet" data-next-steps-hide className="-me-3 flex-none" onClick={() => nextStepsHidden.set(true)}>{t("howItWorks.nextHide")}</Button>
    </div>
    <div data-how-to-row={next.key} className="grid grid-cols-[minmax(0,1fr)_5.5rem] items-start gap-x-3 pb-2">
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <span className="font-semibold"><Sentences words={next.title} /></span>
        <span className="text-muted"><Sentences words={next.lead} /></span>
      </span>
      <span className="flex flex-col items-stretch gap-1 text-center">
        <Button variant="primary" data-how-to-action onClick={() => openCourse(next.key)}>{t("course.see")}</Button>
        <span data-how-to-minutes className="text-xs text-muted">{next.restart ? t("course.paused") : t("tree:guide.minutes", { minutes: next.minutes })}</span>
      </span>
    </div>
    {own && <div><Button variant="ref" data-next-own className="touch-target-y text-start" onClick={own.run}><Sentences words={own.label} /></Button></div>}
  </section>;
}
