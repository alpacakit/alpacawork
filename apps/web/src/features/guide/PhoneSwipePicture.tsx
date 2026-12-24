import { useTranslation } from "react-i18next";
import { Stamp } from "@/features/reader/stamp";
import type { GuidePicture } from "./guide-definition";

/**
 * Answering on a phone, drawn small in a guide balloon's colours and played over and over. On a question's card
 * ("send") a finger picks a choice and swipes the card to the right; a report's card ("done") has nothing to pick and
 * is only swiped. The stamp of that swipe is drawn and fills, the card goes, and the next card comes. Words are
 * skimmed; this shows at a glance what the phone is for. The stamp and its word are the phone's own (the reader's
 * swipe), smaller. The balloon's words say the same, so the picture is hidden from a screen reader.
 * With motion reduced it stands still at the swipe, stamp on (styles/parts.css).
 */
export function PhoneSwipePicture({ answer }: { answer: GuidePicture }) {
  const { t } = useTranslation("reader");
  return <div aria-hidden="true" data-guide-phone-swipe={answer} className="flex justify-center pt-1 pb-2">
    {/* The phone: its outline, and the screen in it, which the card does not leave. */}
    <div className="relative h-36 w-22 overflow-hidden rounded-surface border-2 border-raised/60 bg-raised/10">
      <span className="absolute top-1.5 left-1/2 h-1 w-6 -translate-x-1/2 rounded-full bg-raised/40" />
      {/* The next card behind, blank until its turn. */}
      <span className="absolute inset-x-3 top-6 bottom-3 rounded-control bg-raised/80" />
      <div data-guide-swipe-card className="absolute inset-x-2 top-5 bottom-3 flex flex-col gap-1.5 rounded-control bg-raised p-1.5">
        <span className="h-1.5 w-4/5 rounded-full bg-ink/70" />
        <span className="h-1 w-3/5 rounded-full bg-ink/25" />
        {answer === "send" ? <>
          <span data-guide-swipe-choice className="relative mt-1 h-4 overflow-hidden rounded-mark border border-ink/25" />
          <span className="h-4 rounded-mark border border-ink/25" />
        </> : <>
          <span className="mt-1 h-1 w-full rounded-full bg-ink/25" />
          <span className="h-1 w-full rounded-full bg-ink/25" />
          <span className="h-1 w-4/5 rounded-full bg-ink/25" />
          <span className="h-1 w-2/5 rounded-full bg-ink/25" />
        </>}
      </div>
      {/* The stamp stays in the middle of the small screen, off the moving card, so its word is never cut. */}
      <span data-guide-swipe-stamp className="absolute top-0 left-1/2 block -translate-x-1/2">
        <span className="block scale-50"><Stamp answer={answer} words={t(answer === "send" ? "swipe.send" : "nextQuestion.done")} /></span>
      </span>
      {/* The finger: a round mark where it touches. */}
      <span data-guide-swipe-finger className="absolute top-0 left-0 size-5 rounded-full border-2 border-ink/45 bg-ink/15 outline-2 outline-bg" />
    </div>
  </div>;
}
