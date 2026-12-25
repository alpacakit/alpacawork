import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useDeviceValue } from "@/lib/device-storage";
import { defineLazySurface } from "@/lib/lazy-surface";
import { notify } from "@/lib/notify";
import { going, guideStages } from "./guide-state";
import { shownAgainAt, stepsLeft } from "./guide-definition";
import { useGoingGuide, useGuideScreen, useGuideStart } from "./use-guide";

const goingBalloonSurface = defineLazySurface(
  () => import("./Guide"),
  (module) => module.GoingBalloon,
);
const LazyGoingBalloon = goingBalloonSurface.Surface;

/**
 * Says that the computer's guide is over when it is read to its end: it never just stops showing (no other guide is
 * ever over by being read: SCREENS). Said once, where the person read its last step: on a computer's screen (`shown`),
 * saw it going and then read to its end (whichever tab stored that), and is the window they are working in. Closed by
 * hand, the close mark says so itself, there alone.
 */
function useGuideOverNotice(shown: boolean) {
  const { t } = useTranslation("tree");
  const stage = useDeviceValue(guideStages.computer);
  const was = useRef(stage);
  useEffect(() => {
    const before = was.current;
    was.current = stage;
    if (stage?.stage === "done" && stage.read && going(before) && shown && document.hasFocus())
      notify.info(t("guide.over", shownAgainAt(t as TFunction)), { id: "guide-closed" });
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
  const automation = useGoingGuide("automation"), checks = useGoingGuide("checks");
  useGuideOverNotice(screen === "computer");
  // A tour the person started stands before the screen's own guide. It stays mounted to its end (where it is stored
  // as read); a screen's guide with nothing left to say is not.
  const tour = automation ? "automation" : checks ? "checks" : null;
  const guide = tour ?? (screen && own && stepsLeft(screen, own.seen).length > 0 ? screen : null);
  const stage = tour === "automation" ? automation : tour === "checks" ? checks : own;
  return guide && stage ? <LazyGoingBalloon key={guide} guide={guide} stage={stage} /> : null;
}
