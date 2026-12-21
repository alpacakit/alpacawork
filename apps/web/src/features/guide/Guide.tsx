import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Sentences } from "@/components/ui/sentences";
import { cn } from "@/lib/utils";
import { useDialogStore } from "@/state/dialog-store";
import { useCurrentReader } from "@/state/view-store";
import { giveFocusBack } from "@/lib/focus-return";
import { showHowReach, useShowHow } from "@/lib/show-how";
import { reducedMotion } from "@/lib/motion";
import { notify } from "@/lib/notify";
import {
  BALLOON_PRIMARY,
  BALLOON_SECONDARY,
  BalloonSurface,
  GuideRing,
  bringInAt,
  frontPart,
  placeBalloon,
  roomUnder,
  seenPart,
  useBalloonPlacement,
  type Placed,
} from "./balloon-frame";
import { closeGuide, going, guideStages, moveGuide, putAway, type GoingStage } from "./guide-state";
import { PARTS, SCREENS, shownAgainAt, stepsLeft, type GuideEntry, type GuideFacts, type GuideScreen } from "./guide-definition";
import { RolesPicture } from "./RolesPicture";
import { PhoneSwipePicture } from "./PhoneSwipePicture";
import { useGoingGuide, useGuide, useGuideScreen, useGuideStart } from "./use-guide";
import { useGuideOverNotice } from "./GuideHost";

export { bringInAt, frontPart, placeBalloon, roomUnder, seenPart };

function GuideExitDialog({ screen, dismiss, returnFocus }: { screen: GuideScreen; dismiss: () => void; returnFocus: () => void }) {
  const { t } = useTranslation("tree");
  const continueButton = useRef<HTMLButtonElement>(null);
  const canRestart = screen === "computer";
  const endTutorial = () => {
    const before = going(guideStages[screen].get());
    dismiss();
    if (!before) return;
    closeGuide(screen);
    notify.info(SCREENS[screen].closed(t as TFunction),
      { id: "guide-closed", action: { label: t("guide.reopen"), run: () => { moveGuide(screen, { stage: "done" }, before); notify.hide("guide-closed"); } } });
  };
  return <Dialog open onOpenChange={open => { if (!open) dismiss(); }}>
    <DialogContent {...(canRestart ? {} : { "aria-describedby": undefined })}
      onOpenAutoFocus={event => {
        event.preventDefault();
        continueButton.current?.focus();
      }}
      onCloseAutoFocus={event => {
        if (!going(guideStages[screen].get())) return;
        event.preventDefault();
        returnFocus();
      }}>
      <DialogHeading title={t("guide.confirmExitTitle")}
        description={canRestart ? t("guide.confirmExitDescription", shownAgainAt(t as TFunction)) : undefined} />
      <DialogBody>
        <DialogFooter className="mt-2 flex-wrap narrow:mt-2">
          <Button variant="outline" onClick={endTutorial}>{t("guide.end")}</Button>
          <DialogClose asChild><Button ref={continueButton}>{t("guide.continue")}</Button></DialogClose>
        </DialogFooter>
      </DialogBody>
    </DialogContent>
  </Dialog>;
}

/** How long a balloon stands before the motion of its step (`show`) begins: its words are read first. */
const SHOW_AFTER_MS = 1000;

/**
 * The guide's balloon, put once on the page: for the step that holds now (guide-definition.ts), beside the part it
 * names, with an arrow to it and a quiet ring round it. Nothing covers the page and nothing is held: only its buttons
 * take a press, so what is under the balloon stays pressable. It follows the part as the window is resized, scrolled or
 * redrawn, and is not drawn while that part is not seen or another dialog is over the page. Read out as a status;
 * focus returns to it when its exit confirmation is dismissed. It also starts the guide (useGuideStart), stores the
 * stage as it moves (useGuideStage) and says when it is over (useOverNotice); while no guide goes on, nothing else is read for it.
 */
export function GuideBalloon() {
  useGuideStart();
  // Each screen draws its own guide alone (useGuideScreen); one begun on another screen keeps its stage for it.
  const screen = useGuideScreen();
  const stage = useGoingGuide(screen ?? "computer");
  useGuideOverNotice(screen === "computer");
  // With no step left to say, nothing is read for it (stepsLeft).
  return stage && screen && stepsLeft(screen, stage.seen).length > 0 && <GoingBalloon key={screen} screen={screen} stage={stage} />;
}

export function GoingBalloon({ screen, stage }: { screen: GuideScreen; stage: GoingStage }) {
  const reads = useMemo(() => new Set(stepsLeft(screen, stage.seen).flatMap(entry => entry.reads ?? [])), [screen, stage]);
  const [shownStep, setShownStep] = useState<string | null>(null);
  const [restoreTick, setRestoreTick] = useState(0);
  const { entry, again, acknowledge, facts } = useGuide(screen, stage, reads, shownStep);
  const dialog = useDialogStore((state) => state.dialog);
  const part = entry?.part && !(dialog && dialog.kind !== "input") ? PARTS[entry.part] : null;
  const balloon = useRef<HTMLDivElement>(null);
  const [confirmExit, setConfirmExit] = useState(false);
  const returnToGuide = useRef(false);
  const covered = useRef(false);
  // Keep the balloon in place behind its own dialog, which makes the target temporarily unavailable to hit testing.
  useLayoutEffect(() => { covered.current = confirmExit; }, [confirmExit]);
  const demo = useRef<"idle" | "waiting" | "playing">("waiting");
  const clearSelectors = useMemo(() => (entry?.clear ?? []).map(name => PARTS[name]), [entry?.clear]);
  const placed = useBalloonPlacement({
    balloonRef: balloon,
    active: !!part && !!entry,
    stepId: entry?.id ?? null,
    selector: part,
    side: entry?.side ?? "top",
    align: entry?.align,
    clear: clearSelectors,
    // Reserve room until the demonstration is over, then point directly to the resting control.
    readReach: () => entry?.show && demo.current === "waiting" && !reducedMotion() ? showHowReach(entry.show) : 0,
    isPaused: () => demo.current === "playing" || covered.current,
    onMeasured: (next, measuredStep) => {
      setShownStep(measuredStep);
      if (next !== null && returnToGuide.current) setRestoreTick(tick => tick + 1);
    },
  });
  useShowStep(entry ?? null, placed !== null && !confirmExit, demo);
  // Return focus only after the position check has found a visible target since the dialog closed.
  useLayoutEffect(() => {
    if (!placed || !returnToGuide.current || confirmExit) return;
    const close = balloon.current?.querySelector<HTMLButtonElement>("[data-guide-close]");
    if (!close) return;
    returnToGuide.current = false;
    giveFocusBack([close]);
  }, [confirmExit, placed, restoreTick]);
  const ringTarget = entry && part && placed ? placed.target : null;
  return createPortal(<>
    {entry && part && <>
      <GuideRing target={ringTarget} />
      <div ref={balloon} data-guide-balloon={entry.id} data-guide-again={again || undefined} data-guide-side={placed?.side}
        className={cn("pointer-events-none fixed z-(--layer-guide) w-max max-w-[min(31rem,calc(100vw-16px))]", !placed && "invisible")}
        style={placed ? { left: placed.x, top: placed.y } : { left: 0, top: 0 }}>
        <BalloonBody screen={screen} entry={entry} facts={facts} again={again} acknowledge={acknowledge} placed={placed}
          onExit={() => setConfirmExit(true)} />
      </div>
    </>}
    {confirmExit && <GuideExitDialog screen={screen} dismiss={() => setConfirmExit(false)} returnFocus={() => { returnToGuide.current = true; }} />}
  </>, document.body);
}

/**
 * The motion of a step with one (`show`), played by its part's owner (show-how) a moment after its balloon stands and
 * the owner offers it (a finger lifted, the part able to do it again: offerWhileFree): once each time the balloon stands
 * on a card, stopped or not. Stopped when the balloon goes, the step changes or another card is opened.
 */
function useShowStep(entry: GuideEntry | null, standing: boolean, demo: RefObject<"idle" | "waiting" | "playing">) {
  const card = useCurrentReader(reader => reader.task);
  const kind = entry?.show;
  const offered = useShowHow((state) => !!kind && !!state[kind]);
  // The standing it was played in: the step, on the card; none while no balloon with a motion stands.
  const key = kind && standing ? `${entry!.id}:${card ?? ""}` : null;
  const played = useRef<string | null>(null);
  useEffect(() => {
    if (!key) { played.current = null; return; }
    if (!offered || played.current === key) { demo.current = "idle"; return; }
    demo.current = "waiting";
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      const play = useShowHow.getState()[kind!];
      if (!play) { demo.current = "idle"; return; }
      played.current = key;
      demo.current = "playing";
      stop = play(() => { demo.current = "idle"; });
    }, SHOW_AFTER_MS);
    return () => { clearTimeout(timer); stop?.(); demo.current = "idle"; };
  }, [key, offered, demo]);
}

function BalloonBody({ screen, entry, facts, again, acknowledge, placed, onExit }: { screen: GuideScreen; entry: GuideEntry; facts: GuideFacts; again: boolean; acknowledge: boolean; placed: Placed | null; onExit: () => void }) {
  const { t } = useTranslation("tree");
  const say = again && entry.again ? entry.again(t as TFunction) : entry.say(t as TFunction, facts);
  const next = (!!entry.next || acknowledge) && !again;
  // The balloon is as wide as its longest line: words broken at a sentence's or a phrase's end (Sentences) leave no
  // empty room at their right.
  const words = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const lines = words.current;
      if (!lines) return;
      lines.style.maxWidth = "";
      const boxes = [...lines.querySelectorAll("span")].flatMap(sentence => {
        const range = document.createRange();
        range.selectNodeContents(sentence);
        return [...range.getClientRects()];
      });
      if (boxes.length) lines.style.maxWidth = `${Math.ceil(Math.max(...boxes.map(box => box.right)) - Math.min(...boxes.map(box => box.left)))}px`;
    };
    fit();
    // The lines break anew when the window's width or the font changes.
    let live = true;
    void document.fonts?.ready.then(() => { if (live) fit(); });
    addEventListener("resize", fit);
    return () => { live = false; removeEventListener("resize", fit); };
  }, [say]);
  // Read and put away, by "Got it" or by doing what the step offers: the guide goes on.
  const read = () => { putAway(screen, entry.id); };
  return <BalloonSurface placed={placed}>
    {/* At Send, the picture stands over the buttons over the input: a press on it stops there, never reaching them. */}
    {entry.roles && !again && <div className={cn(entry.part === "send" && "pointer-events-auto")}><RolesPicture lit={entry.roles} /></div>}
    <div className="flex items-start gap-1">
      {/* A little room between sentences, so a sentence's own second line reads as part of it; a lead bold as a whole
          stands a little further apart. */}
      <p ref={words} className="m-0 flex-1 py-1.5 text-sm [&>span]:py-0.5 [&>span[data-bold]:first-child]:mb-1">
        <Sentences words={say} />
      </p>
      <Button variant="quiet" size="icon" data-guide-close aria-haspopup="dialog" aria-label={t("guide.close")} title={t("guide.close")}
        className="pointer-events-auto flex-none text-bg/60 hover:bg-bg/15 hover:text-bg"
        onClick={event => { event.currentTarget.focus({ preventScroll: true }); onExit(); }}>
        <Icon name="close" className="size-3.5" />
      </Button>
    </div>
    {entry.picture === "phone-swipe" && !again && <PhoneSwipePicture />}
    {/* Its buttons side by side at the right; one under the other where they do not fit beside each other. */}
    {(next || entry.action) && <div className="mt-1.5 flex flex-wrap justify-end gap-2 pr-1">
      {entry.action && <Button variant={next ? "outline" : "default"} data-guide-action
        className={next ? BALLOON_SECONDARY : BALLOON_PRIMARY}
        onClick={() => { read(); entry.action!.run(t as TFunction); }}>{entry.action.label(t as TFunction)}</Button>}
      {next && <Button data-guide-next className={BALLOON_PRIMARY} onClick={read}>{t("guide.next")}</Button>}
    </div>}
  </BalloonSurface>;
}
