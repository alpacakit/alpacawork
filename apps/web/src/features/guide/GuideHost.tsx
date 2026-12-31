import { useRef } from "react";
import { inputSetAside } from "@/features/coordinator/editor/draft";
import { useDeviceValue } from "@/lib/device-storage";
import { defineLazySurface } from "@/lib/lazy-surface";
import { going } from "./guide-state";
import { saidOn, type GuideDefinition } from "./guide-definition";
import { GUIDES } from "./guides";
import { useClearElsewhere, useGuideScreen, useGuideStage, useGuideStart, useReturnSetAside } from "./use-guide";

const goingBalloonSurface = defineLazySurface(
  () => import("./Guide"),
  (module) => module.GoingBalloon,
);
const LazyGoingBalloon = goingBalloonSurface.Surface;

/**
 * Lightweight startup host for the guides: tracks stage transitions and only loads the balloon UI while a guide goes on
 * for the current screen.
 */
export function GuideHost() {
  useGuideStart();
  const screen = useGuideScreen();
  // GUIDES is fixed, so these are the same hooks every render.
  const under = GUIDES.map(guide => ({ guide, stage: going(useGuideStage(guide)) })).filter(each => each.stage);
  const shown = under.filter(each => saidOn(each.guide, screen));
  // A walkthrough stands before a word said in passing, which also waits for another load of the page once a
  // walkthrough has been on it. Either stays mounted while it goes on: reading its last step leaves nothing to say, and
  // only the balloon's own pass then stores it as read.
  const course = shown.find(each => each.guide.kind === "course");
  const walked = useRef(false);
  walked.current ||= !!course;
  const current = course ?? (walked.current ? undefined : shown[0]);
  const aside = useDeviceValue(inputSetAside);
  return <>
    {aside && !course && <ReturnSetAside />}
    {under.filter(each => each.guide.offer?.request && !shown.includes(each)).map(({ guide }) => <ClearElsewhere key={guide.id} guide={guide} />)}
    {current?.stage ? <LazyGoingBalloon key={current.guide.id} guide={current.guide} stage={current.stage} /> : null}
  </>;
}

/** Mounted while writing of the person's is set aside and no walkthrough goes on here. */
function ReturnSetAside() {
  useReturnSetAside();
  return null;
}

/** Mounted while a guide goes on whose steps are not said on this kind of screen, but whose request can be sent from it. */
function ClearElsewhere({ guide }: { guide: GuideDefinition }) {
  useClearElsewhere(guide);
  return null;
}
