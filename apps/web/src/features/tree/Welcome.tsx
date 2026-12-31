import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Sentences } from "@/components/ui/sentences";
import { cn } from "@/lib/utils";
import { askApartFromGuides, startGuide } from "@/features/guide/guide-state";
import { reviewTab } from "@/features/guide/guide-definition";
import { FIRST_GUIDE, firstRequest } from "@/features/guide/guides";
import { NextSteps, useGuideRows, useNextSteps, useOwnProject } from "@/features/guide/learn";
import { openCourse } from "@/features/course/course-state";
import { useCourseInSight } from "@/features/course/course-surface";
import { useCoordinatorBusy, useGoingGuide, useGuideScreen, useGuideStage } from "@/features/guide/use-guide";
import { useHasOwnProject, usePracticeProject } from "@/features/guide/practice";
import { useListPlace, useProjects } from "@/data/queries";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { useNarrow, useViewStore } from "@/state/view-store";

/** On a wide screen the welcome stands in the column beside the list, which keeps its own place, empty. */
export function useWelcomeBeside(): boolean {
  const narrow = useNarrow(), place = useListPlace();
  return !narrow && place === "welcome";
}

/**
 * Shown while no project is there, or the scope in view holds no Task at all (counts.tasks; live, finished or archived):
 * a welcome, one line on what this place is for, a picture of how work goes (WorkPicture) and the ways on from it
 * (WelcomeActions), in one column a little above the middle of its place (by the screen's height alone, so it never
 * moves when the input at the foot grows). On a wide screen it is beside the list (useWelcomeBeside); on a narrow one
 * it is in the list's place and starts near the top, so the picture ends above the input. This is the first screen a
 * new person sees. A phone has no column beside the list, so the next steps after a walkthrough that made no Task stand
 * here too.
 */
export function Welcome() {
  const { t } = useTranslation("tree");
  const next = useNextSteps(), narrow = useNarrow();
  // It rises into place in three parts, each a little after the one above, every time it is put on the screen
  // (motion.css, animate-welcome).
  return <section data-welcome className="@container/welcome flex justify-center px-5 pb-6">
    <div className={cn("w-[min(100%,52rem)] text-ink", narrow ? "pt-[clamp(16px,calc(40dvh-240px),96px)]" : "pt-[clamp(24px,calc(40dvh-190px),160px)]")}>
      <h2 className="m-0 animate-welcome text-center font-welcome text-display font-black"><Sentences words={t("welcome.title")} /></h2>
      <p className="mx-auto mt-3 mb-0 max-w-md animate-welcome text-center font-welcome text-md font-bold text-muted [animation-delay:calc(var(--motion-fast)/2)] motion-reduce:[animation-delay:0s]"><Sentences words={t("welcome.lead")} /></p>
      <div className="animate-welcome [animation-delay:var(--motion-fast)] motion-reduce:[animation-delay:0s]">
        <WorkPicture />
      </div>
      <WelcomeActions />
      {next && narrow && <NextSteps className="mx-auto mt-6" />}
    </div>
  </section>;
}

/**
 * The ways on from the welcome, nothing while the first guide goes on. Trying it out first, until the person has a
 * project of their own and is in it: a computer walks them through, elsewhere, where that guide is not shown
 * (useGuideScreen), a button puts its request in the input, and what was sent is said to be on its way until its Task is
 * listed. In a project of their own, only where to ask.
 */
function WelcomeActions() {
  const { t } = useTranslation(["tree", "panels"]);
  const going = !!useGoingGuide(FIRST_GUIDE), walked = useGuideScreen() === "computer", busy = useCoordinatorBusy();
  const projects = useProjects(), practice = usePracticeProject(), inView = useViewStore(state => state.project);
  const own = useHasOwnProject(), trying = !own || inView !== null && inView === practice;
  const learned = !!useGuideStage(FIRST_GUIDE)?.read;
  // How to use, its contents in sight beside it, has the walkthrough, and their own project once a walkthrough is cleared.
  const beside = useCourseInSight() && walked, ownThere = !!useOwnProject(useGuideRows()) && beside;
  const offersOwn = !own && !ownThere, none = !projects.length;
  if (walked && going || beside && !offersOwn && !none) return null;
  if (!walked && busy) return <Note words={t("welcome.sent")} />;
  if (!trying) return <Note words={t("welcome.ask")} />;
  return <div className="mt-8 text-center @max-[40rem]/welcome:mt-5">
    {(!beside || offersOwn) && <div className="flex flex-wrap justify-center gap-3">
      {!beside && (walked ? <Button size="touch" variant={learned && !own ? "outline" : "primary"} data-welcome-learn className="px-6" onClick={() => learned ? openCourse() : startGuide(FIRST_GUIDE.id)}>{t("welcome.learn")}</Button>
        : <Button size="touch" data-welcome-try className="px-6" onClick={() => askApartFromGuides(firstRequest(t as TFunction), FIRST_GUIDE)}>{t("welcome.try")}</Button>)}
      {offersOwn && <Button size="touch" variant={walked && learned ? "primary" : "outline"} data-welcome-own className={cn(walked && learned && "order-first")} onClick={() => useDialogStore.getState().openProject()}>{t("welcome.own")}</Button>}
    </div>}
    {!beside && (!walked || practice) && <p className="mt-3 mb-0 text-sm text-muted"><Sentences words={t(walked ? "welcome.practice" : "welcome.tryNote")} /></p>}
    {none && <Button variant="quiet" size="small" data-welcome-projects className="mt-3" onClick={() => openSettings("projects")}>{t("panels:archive.empty.open")}</Button>}
  </div>;
}
const Note = ({ words }: { words: string }) => <p data-welcome-note className="mt-8 mb-0 text-center text-sm text-muted @max-[40rem]/welcome:mt-5"><Sentences words={words} /></p>;

/**
 * How work goes, in three small line drawings joined by arrows, each with a few words under it: a request is sent from
 * the input; AIs split the work and do it at once; what needs the person comes under Awaiting review. Side by side in a wide column, one under
 * another in a narrow column (the drawing left of its words). The drawings carry no meaning the words do not, so they are
 * hidden from a screen reader; the words are read in order. Drawn in the screen's colours, their stroke at the icon
 * set's 1.5px.
 */
function WorkPicture() {
  const { t } = useTranslation("tree");
  const parts: { name: string; picture: ReactNode; words: string }[] = [
    { name: "send", picture: <SendPicture />, words: t("welcome.picture.send") },
    { name: "split", picture: <SplitPicture />, words: t("welcome.picture.split") },
    { name: "listed", picture: <ListedPicture />, words: t("welcome.picture.listed", { section: reviewTab(t) }) },
  ];
  return <ol data-welcome-picture className="mx-auto mt-8 mb-0 flex list-none items-start justify-center gap-2 p-0 @max-[40rem]/welcome:mt-4 @max-[40rem]/welcome:w-fit @max-[40rem]/welcome:flex-col @max-[40rem]/welcome:items-stretch @max-[40rem]/welcome:gap-1">
    {parts.map((part, at) => <li key={part.name} data-welcome-picture-part={part.name} className="contents">
      {/* The arrow centres on the pictures beside it: a box as high as they are, in a wide column. */}
      {at > 0 && <span className={`flex ${PICTURE_HEIGHT} flex-none items-center @max-[40rem]/welcome:h-auto @max-[40rem]/welcome:ml-[3.25rem]`}><Icon name="arrowRight" aria-hidden="true" className="size-4 text-soft @max-[40rem]/welcome:rotate-90" /></span>}
      <div className="flex max-w-56 flex-1 flex-col items-center gap-2 text-center @max-[40rem]/welcome:max-w-none @max-[40rem]/welcome:flex-row @max-[40rem]/welcome:gap-4 @max-[40rem]/welcome:text-left">
        {part.picture}
        <span className="text-sm text-ink"><Sentences words={part.words} /></span>
      </div>
    </li>)}
  </ol>;
}

const PICTURE_HEIGHT = "h-16";
const PICTURE = `${PICTURE_HEIGHT} w-[7.5rem] flex-none`;
function Drawing({ children }: { children: ReactNode }) {
  return <svg viewBox="0 0 120 64" aria-hidden="true" fill="none" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className={PICTURE}>
    {children}
  </svg>;
}

/** The input: a rounded box with a label at its left end and a line of words. */
function SendPicture() {
  return <Drawing>
    <rect x="6" y="21" width="108" height="22" rx="11" className="fill-surface stroke-muted" />
    <rect x="13" y="27" width="28" height="10" rx="3" className="fill-ink/12 stroke-none" />
    <path d="M48 32h36" className="stroke-soft" />
  </Drawing>;
}

/** The coordinator: one circle, its lines going out to three boxes. */
function SplitPicture() {
  return <Drawing>
    <circle cx="24" cy="32" r="11" className="fill-surface stroke-ink" />
    <path d="M36 28 78 12M36 32h42M36 36l42 16" className="stroke-soft" />
    <g className="fill-surface stroke-muted">
      <rect x="80" y="5" width="34" height="14" rx="3" />
      <rect x="80" y="25" width="34" height="14" rx="3" />
      <rect x="80" y="45" width="34" height="14" rx="3" />
    </g>
  </Drawing>;
}

/** The list: three rows, the middle one in the colour of the person's turn. */
function ListedPicture() {
  return <Drawing>
    <path d="M22 14h88M22 50h88" className="stroke-soft" />
    <circle cx="13" cy="14" r="2.5" className="fill-soft stroke-none" />
    <circle cx="13" cy="50" r="2.5" className="fill-soft stroke-none" />
    <rect x="6" y="24" width="108" height="16" rx="3" className="fill-turn-wash stroke-turn" />
    <circle cx="16" cy="32" r="3" className="fill-turn stroke-none" />
    <path d="M26 32h60" className="stroke-turn" />
  </Drawing>;
}
