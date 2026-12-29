import { useEffect, useRef } from "react";
import { inputSetAside } from "@/features/coordinator/editor/draft";
import { useDeviceValue } from "@/lib/device-storage";
import { useTranslation } from "react-i18next";
import { defineLazySurface } from "@/lib/lazy-surface";
import { going, guideStage } from "./guide-state";
import type { GuideDefinition } from "./guide-definition";
import { GUIDES } from "./guides";
import { tutorialOver } from "./tutorial-over";
import { useGuideScreen, useGuideStage, useGuideStart, useReturnSetAside } from "./use-guide";

const goingBalloonSurface = defineLazySurface(
  () => import("./Guide"),
  (module) => module.GoingBalloon,
);
const LazyGoingBalloon = goingBalloonSurface.Surface;

/**
 * Says that a word said in passing is over when it is read to its end: it never just stops showing (a walkthrough's own
 * last step says so itself). Said once, where the person read
 * its last step: saw it going and then read to its end (whichever tab stored that), on a screen that shows it (`shown`),
 * in the window they are working in. Put aside by hand, the close mark says so itself, there alone.
 */
function useGuideOverNotice(guide: GuideDefinition, stage: ReturnType<typeof useGuideStage>, shown: boolean) {
  const { t } = useTranslation("tree");
  const was = useRef(stage);
  useEffect(() => {
    const before = was.current;
    was.current = stage;
    if (guide.kind === "hint" && stage?.stage === "done" && going(before) && shown && document.hasFocus()) tutorialOver(t, guide);
  }, [stage]);
}

/**
 * Lightweight startup host for the guides: tracks stage transitions and only loads the balloon UI while a guide goes on
 * for the current screen.
 */
export function GuideHost() {
  useGuideStart();
  const screen = useGuideScreen();
  // GUIDES is fixed, so these are the same hooks every render.
  const shown = GUIDES.map(guide => {
    const stage = useGuideStage(guide), here = !guide.on || guide.on === screen;
    useGuideOverNotice(guide, stage, here);
    return { guide, stage: here ? going(stage) : null };
  }).filter(each => each.stage);
  // A walkthrough stands before a word said in passing, which also waits for another load of the page once a
  // walkthrough has been on it. Either stays mounted while it goes on: reading its last step leaves nothing to say, and
  // only the balloon's own pass then stores it as read.
  const course = shown.find(each => each.guide.kind === "course");
  const walked = useRef(false);
  walked.current ||= !!course;
  const current = course ?? (walked.current ? undefined : shown[0]);
  const aside = useDeviceValue(inputSetAside);
  const free = !GUIDES.some(guide => guide.kind === "course" && going(guideStage(guide).get()));
  return <>
    {aside && free && <ReturnSetAside />}
    {current?.stage ? <LazyGoingBalloon key={current.guide.id} guide={current.guide} stage={current.stage} /> : null}
  </>;
}

/** Mounted while writing of the person's is set aside and no walkthrough goes on. */
function ReturnSetAside() {
  useReturnSetAside();
  return null;
}
