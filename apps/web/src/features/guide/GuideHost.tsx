import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useDeviceValue } from "@/lib/device-storage";
import { defineLazySurface } from "@/lib/lazy-surface";
import { going, guideStages } from "./guide-state";
import { TOURS, stepsLeft, type GuideId } from "./guide-definition";
import { tutorialOver } from "./tutorial-over";
import { useGoingGuide, useGuideScreen, useGuideStart } from "./use-guide";

const goingBalloonSurface = defineLazySurface(
  () => import("./Guide"),
  (module) => module.GoingBalloon,
);
const LazyGoingBalloon = goingBalloonSurface.Surface;

/**
 * Says that a guide is over when it is read to its end: it never just stops showing. Said once, where the person read
 * its last step: saw it going and then read to its end (whichever tab stored that), on a screen that shows it (`shown`),
 * in the window they are working in. Closed by hand, the close mark says so itself, there alone.
 */
function useGuideOverNotice(guide: GuideId, shown: boolean) {
  const { t } = useTranslation("tree");
  const stage = useDeviceValue(guideStages[guide]);
  const was = useRef(stage);
  useEffect(() => {
    const before = was.current;
    was.current = stage;
    if (stage?.stage === "done" && stage.read && going(before) && shown && document.hasFocus()) tutorialOver(t);
  }, [stage]);
}

/**
 * Lightweight startup host for the onboarding guide: tracks stage transitions and only loads the balloon UI when
 * there are remaining steps to show on the current screen.
 */
export function GuideHost() {
  useGuideStart();
  const screen = useGuideScreen();
  const own = useGoingGuide(screen ?? "computer");
  // TOURS is fixed, so these are the same hooks every render.
  const tours = TOURS.map(tour => [tour, useGoingGuide(tour)] as const);
  useGuideOverNotice("computer", screen === "computer");
  for (const tour of TOURS) useGuideOverNotice(tour, true);
  // A tour the person started stands before the screen's own guide. It stays mounted to its end (where it is stored
  // as read); a screen's guide with nothing left to say is not.
  const tour = tours.find(([, stage]) => stage);
  const guide = tour?.[0] ?? (screen && own && stepsLeft(screen, own.seen).length > 0 ? screen : null);
  const stage = tour ? tour[1] : own;
  return guide && stage ? <LazyGoingBalloon key={guide} guide={guide} stage={stage} /> : null;
}
