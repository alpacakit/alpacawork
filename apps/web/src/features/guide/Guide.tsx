import { useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { tutorialOver } from "./tutorial-over";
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
import { closeGuide, going, guideStages, moveGuide, putAway, type GoingStage } from "./guide-state";
import { PARTS, stepsLeft, type GuideEntry, type GuideFacts, type GuideId } from "./guide-definition";
import { RolesPicture } from "./RolesPicture";
import { PhoneSwipePicture } from "./PhoneSwipePicture";
import { useGuide } from "./use-guide";

export { bringInAt, frontPart, placeBalloon, roomUnder, seenPart };

function GuideExitDialog({ guide, dismiss, returnFocus }: { guide: GuideId; dismiss: () => void; returnFocus: () => void }) {
  const { t } = useTranslation("tree");
  const continueButton = useRef<HTMLButtonElement>(null);
  const canRestart = guide === "computer";
  const endTutorial = () => {
    const before = going(guideStages[guide].get());
    dismiss();
    if (!before) return;
    closeGuide(guide);
    tutorialOver(t, { label: t("guide.reopen"), run: () => { moveGuide(guide, { stage: "done" }, before); notify.hide("guide-closed"); } });
  };
  return <Dialog open onOpenChange={open => { if (!open) dismiss(); }}>
    <DialogContent {...(canRestart ? {} : { "aria-describedby": undefined })}
      onOpenAutoFocus={event => {
        event.preventDefault();
        continueButton.current?.focus();
      }}
      onCloseAutoFocus={event => {
        if (!going(guideStages[guide].get())) return;
        event.preventDefault();
        returnFocus();
      }}>
      <DialogHeading title={t("guide.confirmExitTitle")}
        description={canRestart ? t("guide.confirmExitDescription") : undefined} />
      <DialogBody>
        <DialogFooter className="mt-2 flex-wrap narrow:mt-2">
          <Button variant="outline" onClick={endTutorial}>{t("guide.end")}</Button>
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
export function GoingBalloon({ guide, stage }: { guide: GuideId; stage: GoingStage }) {
  const reads = useMemo(() => new Set(stepsLeft(guide, stage.seen).flatMap(entry => entry.reads ?? [])), [guide, stage]);
  const [shownStep, setShownStep] = useState<string | null>(null);
  const [restoreTick, setRestoreTick] = useState(0);
  const { entry, again, acknowledge, facts } = useGuide(guide, stage, reads, shownStep);
  const dialog = useDialogStore((state) => state.dialog);
  const named = entry?.part ? PARTS[entry.part].replace("{made}", facts.made ?? "") : null;
  // While settings (or another face) lie over the page, only what they hold is pointed at.
  const part = named && dialog && dialog.kind !== "input" ? `[data-settings-column] :is(${named})` : named;
  const balloon = useRef<HTMLDivElement>(null);
  const [confirmExit, setConfirmExit] = useState(false);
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
        <BalloonBody guide={guide} entry={entry} facts={facts} again={again} acknowledge={acknowledge} placed={placed}
          onExit={() => setConfirmExit(true)} />
      </div>
    </>}
    {confirmExit && <GuideExitDialog guide={guide} dismiss={() => setConfirmExit(false)} returnFocus={() => { returnToGuide.current = true; }} />}
  </>, document.body);
}

function BalloonBody({ guide, entry, facts, again, acknowledge, placed, onExit }: { guide: GuideId; entry: GuideEntry; facts: GuideFacts; again: boolean; acknowledge: boolean; placed: Placed | null; onExit: () => void }) {
  const { t } = useTranslation("tree");
  const say = again && entry.again ? entry.again(t as TFunction) : entry.say(t as TFunction, facts);
  const next = ((typeof entry.next === "function" ? entry.next(facts) : !!entry.next) || acknowledge) && !again;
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
  // Read and put away, by "Got it" or by doing what the step offers: the guide goes on.
  const read = () => { putAway(guide, entry.id); };
  return <BalloonSurface placed={placed}>
    {/* At Send, the picture stands over the buttons over the input: a press on it stops there, never reaching them. */}
    {entry.roles && !again && <div className={cn(entry.part === "send" && "pointer-events-auto")}><RolesPicture lit={entry.roles} /></div>}
    <div className="flex items-start gap-1">
      {/* A little room between sentences, so a sentence's own second line reads as part of it; a lead bold as a whole
          stands a little further apart. */}
      <p ref={words} className="m-0 flex-1 py-1.5 text-sm [&>span]:py-0.5 [&>span[data-bold]:first-child]:mb-1">
        <Sentences words={say} />
      </p>
      <BalloonClose data-guide-close aria-haspopup="dialog" aria-label={t("guide.close")} title={t("guide.close")}
        onClick={event => { event.currentTarget.focus({ preventScroll: true }); onExit(); }} />
    </div>
    {entry.picture && !again && <PhoneSwipePicture answer={entry.picture(facts)} />}
    {/* Its buttons side by side at the right; one under the other where they do not fit beside each other. */}
    {(next || action) && <div className="mt-1.5 flex flex-wrap justify-end gap-2 pr-1">
      {action && <Button variant={next ? "outline" : "primary"} data-guide-action
        className={next ? BALLOON_SECONDARY : BALLOON_PRIMARY}
        onClick={() => { read(); action.run(t as TFunction, facts); }}>{action.label(t as TFunction)}</Button>}
      {next && <Button data-guide-next className={BALLOON_PRIMARY} onClick={() => { read(); entry.leave?.(); }}>{entry.nextLabel?.(t as TFunction) ?? t("guide.next")}</Button>}
    </div>}
  </BalloonSurface>;
}
