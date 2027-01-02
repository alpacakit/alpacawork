import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { Sentences } from "@/components/ui/sentences";
import { cn } from "@/lib/utils";
import { useDialogStore } from "@/state/dialog-store";
import { giveFocusBack } from "@/lib/focus-return";
import { notify } from "@/lib/notify";
import {
  BALLOON_PRIMARY,
  BALLOON_SECONDARY,
  BalloonClose,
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
import { endGuide, going, guideStage, pauseGuide, putAway, resumeGuide, type GoingStage } from "./guide-state";
import { askToClear, clearPractice, useClearablePractice } from "./clear-practice";
import { useNextRow } from "./learn";
import { PARTS, partSelector, showHome, stepsLeft, type GuideDefinition, type GuideFacts, type GuideStep } from "./guide-definition";
import { PhoneSwipePicture } from "./PhoneSwipePicture";
import { RolesPicture } from "./RolesPicture";
import { openCourse, useCourse } from "@/features/course/course-state";
import { useCourseInSight } from "@/features/course/course-surface";
import { useGuide } from "./use-guide";

export { bringInAt, frontPart, placeBalloon, roomUnder, seenPart };

function GuideExitDialog({ guide, dismiss, returnFocus }: { guide: GuideDefinition; dismiss: () => void; returnFocus: () => void }) {
  const { t } = useTranslation("tree");
  const continueButton = useRef<HTMLButtonElement>(null);
  // One the lists offer goes on from here when it is started there again.
  const offered = !!guide.offer;
  const clears = !!useClearablePractice() && !!guide.practice;
  const endTutorial = () => {
    const before = going(guideStage(guide).get());
    dismiss();
    if (!before) return;
    pauseGuide(guide);
    notify.info(offered ? t("guide.paused") : t("guide.over"), { id: "guide-closed", detail: offered ? t("guide.pausedDetail") : undefined,
      action: { label: t("guide.reopen"), run: () => { resumeGuide(guide, before); notify.hide("guide-closed"); } } });
  };
  return <Dialog open onOpenChange={open => { if (!open) dismiss(); }}>
    <DialogContent {...(offered ? {} : { "aria-describedby": undefined })}
      onOpenAutoFocus={event => {
        event.preventDefault();
        continueButton.current?.focus();
      }}
      onCloseAutoFocus={event => {
        if (!going(guideStage(guide).get())) return;
        event.preventDefault();
        returnFocus();
      }}>
      <DialogHeading title={offered ? t("guide.confirmPauseTitle") : t("guide.confirmExitTitle")}
        description={clears ? t("guide.clear.pauseDescription") : offered ? t("guide.confirmPauseDescription") : undefined} />
      <DialogBody>
        <DialogFooter className="mt-2 flex-wrap narrow:mt-2">
          {clears && <Button variant="outline" data-guide-clear className="me-auto" onClick={() => { dismiss(); clearPractice(); }}>{t("guide.clear.stop")}</Button>}
          <Button variant="outline" onClick={endTutorial}>{offered ? t("guide.pause") : t("guide.end")}</Button>
          <DialogClose asChild><Button ref={continueButton}>{t("guide.continue")}</Button></DialogClose>
        </DialogFooter>
      </DialogBody>
    </DialogContent>
  </Dialog>;
}

/**
 * The guide's balloon (GuideHost puts it once on the page): for the step that holds now (guide-definition.ts), beside
 * the part it names, with an arrow to it and a quiet ring round it. Nothing covers the page and nothing is held: only
 * its buttons take a press, so what is under the balloon stays pressable. It follows the part as the window is resized,
 * scrolled or redrawn, and is not drawn while that part is not seen or another dialog is over the page. Read out as a
 * status; focus returns to it when its exit confirmation is dismissed.
 */
export function GoingBalloon({ guide, stage }: { guide: GuideDefinition; stage: GoingStage }) {
  const reads = useMemo(() => new Set(stepsLeft(guide, stage.seen).flatMap(entry => entry.reads ?? [])), [guide, stage]);
  const [shownStep, setShownStep] = useState<string | null>(null);
  const [restoreTick, setRestoreTick] = useState(0);
  const [confirmExit, setConfirmExit] = useState(false);
  const reading = useCourse()?.reading === true;
  // The exit dialog and a page of How to use put the app aside, so what is on the screen is held as it was meanwhile.
  const { entry, again, facts, closed } = useGuide(guide, stage, reads, shownStep, confirmExit || reading);
  const over = useDialogStore(({ dialog, settingsShown }) => dialog ? dialog.kind !== "input" : settingsShown);
  useEffect(() => { if (closed) showHome(); }, [closed]);
  // A page of How to use opened by the person at the last words is going on from them.
  useEffect(() => { if (entry?.last && reading) endGuide(guide, entry, facts); });
  const named = entry?.part ? partSelector(entry.part, facts.made) : null;
  // While the settings are in front, only what they hold is pointed at.
  const part = named && over ? `[data-settings-column] :is(${named})` : named;
  const balloon = useRef<HTMLDivElement>(null);
  const returnToGuide = useRef(false);
  const covered = useRef(false);
  // Keep the balloon in place behind its own dialog, which makes the target temporarily unavailable to hit testing.
  useLayoutEffect(() => { covered.current = confirmExit; }, [confirmExit]);
  const clearSelectors = useMemo(() => (entry?.clear ?? []).map(name => PARTS[name]), [entry?.clear]);
  const placed = useBalloonPlacement({
    balloonRef: balloon,
    active: !!part && !!entry,
    stepId: entry?.id ?? null,
    selector: part,
    side: entry?.side ?? "top",
    align: entry?.align,
    clear: clearSelectors,
    isPaused: () => covered.current,
    onMeasured: (next, measuredStep) => {
      setShownStep(measuredStep);
      if (next !== null && returnToGuide.current) setRestoreTick(tick => tick + 1);
    },
  });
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
        <BalloonBody guide={guide} entry={entry} facts={facts} again={again} placed={placed}
          onExit={() => setConfirmExit(true)} />
      </div>
    </>}
    {confirmExit && <GuideExitDialog guide={guide} dismiss={() => setConfirmExit(false)} returnFocus={() => { returnToGuide.current = true; }} />}
  </>, document.body);
}

function BalloonBody({ guide, entry, facts, again, placed, onExit }: { guide: GuideDefinition; entry: GuideStep; facts: GuideFacts; again: boolean; placed: Placed | null; onExit: () => void }) {
  const { t } = useTranslation("tree");
  const say = again && entry.again ? entry.again(t as TFunction, facts) : entry.say(t as TFunction, facts);
  const next = (typeof entry.next === "function" ? entry.next(facts) : !!entry.next) && !again;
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
  const action = entry.action;
  // The action leads where there is no button to put the step away, or where it is what the step is for.
  const leads = !!action && (!next || !!action.primary);
  // Read and put away, by "Got it" or by doing what the step offers: the guide goes on.
  const read = () => { putAway(guide, entry.id); };
  const end = () => { endGuide(guide, entry, facts); entry.leave?.(); };
  // Done with the tutorials for now, not going on to the next: what they were tried in can go.
  const finish = () => { end(); if (guide.practice) askToClear(); };
  // Over with its last words, there is nothing left to put aside: the × ends it as Finish does.
  const exit = entry.last ? t("guide.finishTour") : guide.offer ? t("guide.pause") : t("guide.close");
  return <BalloonSurface placed={placed}>
    {/* The × has a column of its own, so it keeps the top right corner beside words and pictures alike. */}
    <div className="flex items-start gap-1">
      <div className="min-w-0 flex-1">
        {/* At Send, the picture stands over the buttons over the input: a press on it stops there, never reaching them. */}
        {entry.roles && !again && <div className={cn(entry.part === "send" && "pointer-events-auto")}><RolesPicture lit={entry.roles} /></div>}
        {/* A little room between sentences, so a sentence's own second line reads as part of it; a lead bold as a whole
            stands a little further apart. */}
        <p ref={words} className="m-0 py-1.5 text-sm [&>span]:py-0.5 [&>span[data-bold]:first-child]:mb-1">
          <Sentences words={say} />
        </p>
        {entry.swipe && !again && <PhoneSwipePicture />}
      </div>
      <BalloonClose data-guide-close aria-haspopup={entry.last ? undefined : "dialog"} aria-label={exit} title={exit}
        onClick={event => { if (entry.last) return finish(); event.currentTarget.focus({ preventScroll: true }); onExit(); }} />
    </div>
    {entry.last && <Ending guide={guide} end={end} finish={finish} />}
    {/* Its buttons side by side at the right, the leading one last; one under the other where they do not fit beside each
        other. */}
    {(next || action) && <div className="mt-1.5 flex flex-wrap items-center justify-end gap-2 pr-1">
      {action && <Button variant={leads ? "primary" : "outline"} data-guide-action
        className={cn(leads ? BALLOON_PRIMARY : BALLOON_SECONDARY, action.primary && "order-last")}
        onClick={() => { if (action.run(t as TFunction, facts) === false) return; read(); }}>{action.label(t as TFunction)}</Button>}
      {next && <Button variant={action?.primary ? "outline" : "primary"} data-guide-next className={action?.primary ? BALLOON_SECONDARY : BALLOON_PRIMARY}
        onClick={() => { read(); entry.leave?.(); }}>{entry.nextLabel?.(t as TFunction) ?? t("guide.next")}</Button>}
    </div>}
  </BalloonSurface>;
}

/** Under a guide's last words: ending here, or going on in How to use, named as such while its contents are not in sight. */
function Ending({ guide, end, finish }: { guide: GuideDefinition; end: () => void; finish: () => void }) {
  const { t } = useTranslation(["tree", "chrome"]);
  const next = useNextRow(guide.id), open = useCourseInSight();
  return <div data-guide-ending className="mt-1.5 flex flex-wrap items-center justify-end gap-2 pr-1">
    <Button variant="outline" data-guide-end className={next ? BALLOON_SECONDARY : BALLOON_PRIMARY} onClick={finish}>{t("guide.finishTour")}</Button>
    {next && <Button variant="primary" data-guide-on className={BALLOON_PRIMARY} onClick={() => { end(); openCourse(next.key); }}>{open ? t("guide.goOn") : t("chrome:course.unfold")}</Button>}
  </div>;
}
