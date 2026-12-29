import { useRef } from "react";
import { inputSetAside } from "@/features/coordinator/editor/draft";
import { useDeviceValue } from "@/lib/device-storage";
import { defineLazySurface } from "@/lib/lazy-surface";
import { going, guideStage } from "./guide-state";
import { GUIDES } from "./guides";
import { useGuideScreen, useGuideStage, useGuideStart, useReturnSetAside } from "./use-guide";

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
  const shown = GUIDES.map(guide => {
    const stage = useGuideStage(guide), here = !guide.on || guide.on === screen;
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
