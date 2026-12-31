import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { Sentences } from "@/components/ui/sentences";
import { askApartFromGuides } from "@/features/guide/guide-state";
import { reviewTab } from "@/features/guide/guide-definition";
import { FIRST_GUIDE, firstRequest } from "@/features/guide/guides";
import { NextSteps, useNextSteps } from "@/features/guide/learn";
import { useCoordinatorBusy, useGoingGuide, useGuideScreen } from "@/features/guide/use-guide";
import { useNarrow } from "@/state/view-store";

/**
 * The list's place while the scope in view holds no Task at all (counts.tasks; live, finished or archived): a welcome,
 * one line on what this place is for, and a picture of how work goes (WorkPicture), in one column a little above
 * the middle of the list's place (by the screen's height alone, so it never moves when the input at the foot grows),
 * clear of that input; in a narrow column it starts near the top, so the picture ends above the input. This is the first screen
 * a new person sees; on a computer the guide's one balloon then points at the input, and elsewhere, where the computer's
 * guide is not shown (useGuideScreen), a button under the picture puts its request in the input, and what was sent is
 * said to be on its way until its Task is listed. A
 * phone has no column beside the list, so the next steps after a walkthrough that made no Task stand here too.
 */
export function Welcome() {
  const { t } = useTranslation("tree");
  const going = !!useGoingGuide(FIRST_GUIDE), shown = useGuideScreen() === "computer", sent = useCoordinatorBusy();
  const next = useNextSteps(), narrow = useNarrow();
  // It rises into place in three parts, each a little after the one above, every time it is put on the screen
  // (motion.css, animate-welcome).
  return <section data-welcome className="@container/welcome flex justify-center px-5 pb-6">
    <div className="w-[min(100%,52rem)] pt-[clamp(24px,calc(40dvh-190px),160px)] text-ink @max-[40rem]/welcome:pt-[clamp(8px,calc(100dvh-836px),96px)]">
      <h2 className="m-0 animate-welcome text-center text-display font-semibold"><Sentences words={t("welcome.title")} /></h2>
      <p className="mx-auto mt-3 mb-0 max-w-md animate-welcome text-center text-md text-muted [animation-delay:calc(var(--motion-fast)/2)] motion-reduce:[animation-delay:0s]"><Sentences words={t("welcome.lead")} /></p>
      <div className="animate-welcome [animation-delay:var(--motion-fast)] motion-reduce:[animation-delay:0s]">
        <WorkPicture />
      </div>
      {going && !shown && <div className="mt-6 text-center">
        {!sent && <Button data-welcome-try onClick={() => askApartFromGuides(firstRequest(t as TFunction), FIRST_GUIDE)}>{t("welcome.try")}</Button>}
        <p className={cn("m-0 text-sm text-muted", !sent && "mt-3")}><Sentences words={t(sent ? "welcome.sent" : "welcome.tryNote")} /></p>
      </div>}
      {next && narrow && <NextSteps className="mx-auto mt-6" />}
    </div>
  </section>;
}

/**
 * How work goes, in three small pictures joined by arrows, each with a few words under it: a request is sent from
 * the input; AIs split the work and do it at once; what needs the person comes under Awaiting review. One example goes
 * through all three, in the shapes the screen has. Side by side in a wide column, one under
 * another in a narrow column (the picture left of its words, narrower where the words would break mid-phrase). The words say what the pictures show, so the pictures are
 * hidden from a screen reader; the words are read in order.
 */
function WorkPicture() {
  const { t } = useTranslation("tree");
  const parts: { name: string; picture: ReactNode; words: string }[] = [
    { name: "send", picture: <SendPicture />, words: t("welcome.picture.send") },
    { name: "split", picture: <SplitPicture />, words: t("welcome.picture.split") },
    { name: "listed", picture: <ListedPicture />, words: t("welcome.picture.listed", { section: reviewTab(t) }) },
  ];
  return <ol data-welcome-picture className="m-0 mt-8 flex list-none items-start justify-center gap-2 p-0 @max-[40rem]/welcome:mt-4 @max-[40rem]/welcome:flex-col @max-[40rem]/welcome:items-stretch @max-[40rem]/welcome:gap-1">
    {parts.map((part, at) => <li key={part.name} data-welcome-picture-part={part.name} className="contents">
      {/* The arrow centres on the pictures it joins: a box as high as they are in a wide column, as wide as they are in a narrow one. */}
      {at > 0 && <span className={`flex ${PICTURE_HEIGHT} flex-none items-center @max-[40rem]/welcome:h-auto @max-[40rem]/welcome:w-38 @max-[40rem]/welcome:justify-center @max-[19rem]/welcome:w-32`}><Icon name="arrowRight" aria-hidden="true" className="size-4 text-soft @max-[40rem]/welcome:rotate-90" /></span>}
      <div className="flex max-w-56 flex-1 flex-col items-center gap-2 text-center @max-[40rem]/welcome:max-w-none @max-[40rem]/welcome:flex-row @max-[40rem]/welcome:gap-4 @max-[40rem]/welcome:text-left @max-[19rem]/welcome:gap-3">
        {part.picture}
        <span className="text-sm text-ink"><Sentences words={part.words} /></span>
      </div>
    </li>)}
  </ol>;
}

const PICTURE_HEIGHT = "h-24";
function Picture({ children }: { children: ReactNode }) {
  return <div aria-hidden="true" className={cn(PICTURE_HEIGHT, "flex w-38 flex-none flex-col justify-center gap-1 text-left text-xs @max-[19rem]/welcome:w-32")}>{children}</div>;
}
const ROW = "flex items-center gap-1.5 rounded-control border px-2 py-1";

/** The input, a request in it, and its send button. */
function SendPicture() {
  const { t } = useTranslation("tree");
  return <Picture><span className={cn(ROW, "border-soft bg-surface py-2")}>
    <span className="min-w-0 flex-1"><Sentences words={t("welcome.picture.request")} /></span><Icon name="plane" className="size-3.5 flex-none text-muted" /></span></Picture>;
}

/** The work it was split into, each part being done by an AI. */
function SplitPicture() {
  const { t } = useTranslation("tree");
  return <Picture>{[t("welcome.picture.research"), t("welcome.picture.write"), t("welcome.picture.design")].map(part =>
    <span key={part} className={cn(ROW, "border-line bg-surface")}><Icon name="doing" className="size-3.5 flex-none text-working" /><span className="min-w-0"><Sentences words={part} /></span></span>)}</Picture>;
}

/** Awaiting review, with the result in the colour of the person's turn. */
function ListedPicture() {
  const { t } = useTranslation("tree");
  return <Picture>
    <span className="text-muted">{reviewTab(t as TFunction)}</span>
    <span className={cn(ROW, "border-turn bg-turn-wash py-2")}><span className="size-1.5 flex-none rounded-full bg-turn" /><span className="min-w-0"><Sentences words={t("welcome.picture.result")} /></span></span></Picture>;
}
