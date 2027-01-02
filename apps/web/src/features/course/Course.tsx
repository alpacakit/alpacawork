import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SAMPLE_PROJECT_NAME } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { ExampleList } from "@/components/ui/example-list";
import { Icon, type IconName } from "@/components/ui/icon";
import { menuRow } from "@/components/ui/menu-rows";
import { Sentences } from "@/components/ui/sentences";
import { Tag } from "@/components/ui/tag";
import { GUIDE_LEVELS } from "@/features/guide/guide-definition";
import { askApartFromGuides, lastPutAside, leftPartway, putWalkthroughAside } from "@/features/guide/guide-state";
import { nextOf, useGuideRows, useOwnProject, type LearnRow } from "@/features/guide/learn";
import { howItWorksShown } from "@/features/chrome/how-it-works";
import { inboxTip } from "@/features/inbox/ui/tooltip";
import { useDeviceValue } from "@/lib/device-storage";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { giveFocusBackLater } from "@/lib/focus-return";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { openSettings } from "@/state/dialog-store";
import { closeCourse, courseState, foldCourse, openCourse, openFromPage, showApp, type CourseState } from "./course-state";
import { COURSE_MEASURES, isStrip, useTight } from "./course-surface";
import { LESSONS, type LessonSetting } from "./lessons";
import { RolesPage } from "./RolesPage";

const ROLES = "roles";
const CLOSED_TOAST = "course-closed";
/** Moves the focus on to the button that takes back what was pressed, once it is there. */
const focusOn = (selector: string) => giveFocusBackLater(() => [...document.querySelectorAll(selector)]);
const fold = (folded: boolean) => { foldCourse(folded); focusOn(folded ? "[data-course-unfold]" : "[data-course-fold]"); };

/** Back to the app from the page, the focus on the page's place in the contents unless what comes next takes it. */
const atPlace = () => focusOn("[data-course-item][aria-current], [data-course-unfold]");
const toApp = () => { showApp(); atPlace(); };
const openPlace = (open: () => void) => { openFromPage(open); atPlace(); };

/**
 * How to use as a course: its contents in a column of their own at the page's start, and the page picked from them over
 * the app, or the app itself while the page's walkthrough is tried in it.
 */
export function Course({ state }: { state: CourseState }) {
  const rows = useGuideRows(toApp), tight = useTight(), aside = useDeviceValue(lastPutAside);
  // Opened anew, it goes on with the walkthrough left partway last, as its closing said, and else with the next one.
  const left = rows.find(row => row.key === aside && row.restart);
  const at = state.page === ROLES ? ROLES : (rows.find(row => row.key === state.page) ?? left ?? nextOf(rows) ?? rows[0])?.key ?? ROLES;
  // Settled as it opens: what comes next moves on as walkthroughs start and end, and the page the person is on does not.
  useLayoutEffect(() => { if (state.page === null) courseState.set({ ...state, page: at }); }, [state, at]);
  // Open again, however it was: the way back its closing offered is over.
  useEffect(() => { notify.hide(CLOSED_TOAST); }, []);
  return <>
    {isStrip(state, tight) ? <Strip onUnfold={() => tight ? openCourse() : fold(false)} /> : <Contents rows={rows} at={at} reading={state.reading} />}
    {state.reading && <Page rows={rows} at={at} />}
  </>;
}

/**
 * Closes How to use and puts aside the walkthrough tried from it. Says where it is opened from again, and that it goes on
 * there where one is left partway, unless the person keeps it out of the menu, and takes both back.
 */
function useClose() {
  const { t } = useTranslation(["chrome", "tree"]);
  return () => {
    const before = courseState.get(), goOn = putWalkthroughAside();
    closeCourse();
    focusOn("[data-project-trigger]");
    notify.info(t("course.closed"), { id: CLOSED_TOAST, detail: howItWorksShown.get() ? t(leftPartway() ? "course.closedResume" : "course.closedDetail") : undefined,
      action: { label: t("tree:guide.reopen"), run: () => { courseState.set(before); goOn?.(); focusOn("[data-course-fold], [data-course-unfold]"); } } });
  };
}

function HeadButton({ icon, label, side, ...button }: { icon: IconName; label: string; side?: "right"; onClick: () => void; [data: `data-${string}`]: boolean }) {
  return <Button type="button" variant="quiet" size="icon" className="focus-inset" aria-label={label} {...inboxTip(label, side)} {...button}><Icon name={icon} className="size-4" /></Button>;
}

/** Folded: its name along the strip under the button that unfolds it, all one press, over the way out. */
function Strip({ onUnfold }: { onUnfold: () => void }) {
  const { t } = useTranslation("chrome"), close = useClose();
  return <aside data-course-pane data-course-strip aria-label={t("howItWorks.button")} style={COURSE_MEASURES}
    className="surface-list flex w-(--layout-strip-w) flex-none flex-col items-center gap-1 py-[calc((var(--header-h)-var(--control))/2)]">
    <Button type="button" variant="quiet" className="focus-inset h-auto w-(--control) flex-col gap-2 px-0 pt-2 pb-3 font-semibold text-ink" aria-label={t("course.unfold")}
      {...inboxTip(t("course.unfold"), "right")} data-course-unfold onClick={onUnfold}>
      <Icon name="sidebar" className="size-4 text-muted" /><span className="[writing-mode:vertical-rl]">{t("howItWorks.button")}</span>
    </Button>
    <HeadButton icon="close" label={t("course.close")} side="right" data-course-close onClick={close} />
  </aside>;
}

/** How far a walkthrough has come, in the marks a Task's state has; going on, or left partway, says so over having been cleared before, and in a word. */
const markOf = (row: LearnRow) => row.going ? { icon: "doing", tone: "text-working", says: "course.going" } as const
  : row.restart ? { icon: "doing", tone: "text-muted", says: "course.paused" } as const
  : row.done ? { icon: "done", tone: "text-done" } as const : { icon: "todo", tone: "text-soft" } as const;

function Contents({ rows, at, reading }: { rows: readonly LearnRow[]; at: string; reading: boolean }) {
  const { t } = useTranslation(["chrome", "tree"]), close = useClose();
  const own = useOwnProject(rows, showApp);
  // The one read, or the one tried in the app; beside anything else in the app, none is the place the person is at.
  const here = reading || rows.some(row => row.key === at && row.going) ? at : null;
  // A guide at its last words stands beside its own row, whichever page was read meanwhile.
  const place = rows.find(row => row.ending)?.key ?? at;
  const item = (key: string, label: string, run: () => void, mark: ReactNode, note?: string) =>
    <li key={key}><button type="button" data-course-item={key} data-course-place={key === place || undefined} aria-current={key === here ? "page" : undefined} onClick={run}
      className={cn(menuRow(key === here), "px-3", reading && key === at && "cursor-default")}>
      <span className="flex h-lh flex-none items-center self-start">{mark}</span>
      <span className="min-w-0 flex-1 text-pretty">{label}</span>
      {note && <span className="flex h-lh flex-none items-center self-start"><span data-course-note className="text-xs font-normal text-muted">{note}</span></span>}
    </button></li>;
  const list = "m-0 flex list-none flex-col gap-0.5 p-0";
  return <nav data-course-pane data-course-contents aria-label={t("howItWorks.button")} style={COURSE_MEASURES}
    className="surface-list flex w-(--layout-course-w) flex-none flex-col">
    <div data-course-head className="flex gap-0.5 ps-5 pe-1.5">
      <h2 className="m-0 min-w-0 flex-1 truncate text-base font-semibold">{t("howItWorks.button")}</h2>
      {!reading && <HeadButton icon="sidebar" label={t("course.fold")} data-course-fold onClick={() => fold(true)} />}
      <HeadButton icon="close" label={t("course.close")} data-course-close onClick={close} />
    </div>
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-2 pt-3 pb-2">
      {GUIDE_LEVELS.map(level => {
        const own = rows.filter(row => row.level === level);
        if (!own.length) return null;
        return <section key={level} data-course-level={level}>
          <h3 className="m-0 flex items-baseline gap-2 px-3 pb-1.5 text-xs font-normal text-muted">
            <span className="font-semibold text-ink">{t(`howItWorks.level.${level}`)}</span>
            <span className="min-w-0 flex-1">{t(`howItWorks.levelLead.${level}`)}</span>
            <span className="tabular-nums">{own.filter(row => row.done).length}/{own.length}</span>
          </h3>
          <ul className={list}>{own.map(row => { const { icon, tone, says } = markOf(row); return item(row.key, row.name, () => openCourse(row.key),
            <Icon name={icon} className={cn("size-4", tone)} {...icon === "done" ? { role: "img", "aria-hidden": undefined, "aria-label": t("howItWorks.done") } : { "aria-hidden": true }} />, says && t(says)); })}</ul>
        </section>;
      })}
      <section data-course-more className="mt-auto">
        <div className="mx-3 mb-2 border-t border-line" />
        <ul className={list}>
          {item(ROLES, t("howItWorks.title"), () => openCourse(ROLES), <Icon name="agent" className="size-4 text-muted" />)}
          {item("phone", t("howItWorks.phone"), () => openPlace(() => openSettings("apps")), <Icon name="share" className="size-4 text-muted" />)}
          {own && item("own", own.label, own.run, <Icon name="folder" className="size-4 text-muted" />)}
        </ul>
      </section>
    </div>
  </nav>;
}

/** The page, over the app: a window of its own to the keys, so none of them moves what is under it. */
function Page({ rows, at }: { rows: readonly LearnRow[]; at: string }) {
  const t = useTranslation(["chrome", "tree"]).t as TFunction;
  const scroller = useRef<HTMLDivElement>(null);
  // The app under it is out of reach only while there is a page to read in its place.
  useLayoutEffect(() => {
    const app = document.getElementById("main");
    app?.toggleAttribute("inert", true);
    return () => { app?.toggleAttribute("inert", false); };
  }, []);
  useEffect(() => { scroller.current?.focus({ preventScroll: true }); scroller.current?.scrollTo(0, 0); }, [at]);
  const leave = () => { showApp(); focusOn(`[data-course-item="${at}"], [data-course-unfold]`); };
  useEscapeLayer(true, ESCAPE_LAYER.dialog, leave);
  const row = rows.find(each => each.key === at);
  return <section data-course-pane data-course-page={at} aria-label={row?.name ?? t("howItWorks.title")} style={COURSE_MEASURES}
    className="surface-sheet absolute end-(--layout-gutter) top-(--screen-top) bottom-0 start-[calc(var(--layout-gutter)+var(--layout-course-w)+var(--desk-gutter))] z-(--layer-course) flex flex-col">
    <div data-course-head className="flex gap-2 ps-5 pe-1.5 text-sm text-muted">
      {row && <><span>{t(`howItWorks.level.${row.level}`)}</span>
        {row.done && <Tag data-how-to-done tone="ok-tint">{t("howItWorks.done")}</Tag>}</>}
      <Button variant="outline" data-course-app className="ms-auto me-1" onClick={leave}>{t("course.toApp")}</Button>
    </div>
    <div ref={scroller} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto px-8 py-8 outline-none">
      <div key={at} className="mx-auto flex max-w-160 animate-read-appearance flex-col gap-8">{row ? <Lesson row={row} rows={rows} /> : <RolesPage />}</div>
    </div>
    {row && <div className="flex-none border-t border-line px-8 py-3">
      <div className="mx-auto flex max-w-160 flex-wrap items-center gap-x-3 gap-y-2">
        <Button data-how-to-action onClick={row.action.run}>{row.action.label}</Button>
        {row.restart && <Button variant="outline" data-how-to-restart onClick={row.restart.run}>{row.restart.label}</Button>}
        <span className="flex-none text-sm">{t("tree:guide.minutes", { minutes: row.minutes })}</span>
        <p className="m-0 min-w-0 flex-1 basis-60 text-xs text-muted"><Sentences words={t(row.practice ? "howItWorks.practice" : "course.realAi", { project: SAMPLE_PROJECT_NAME })} /></p>
      </div>
    </div>}
  </section>;
}

function Lesson({ row, rows }: { row: LearnRow; rows: readonly LearnRow[] }) {
  const { t } = useTranslation("chrome"), all = useTranslation(["chrome", "panels", "automations"]).t as TFunction;
  const place = rows.indexOf(row), before = rows[place - 1], after = rows[place + 1];
  const extra = LESSONS[row.key], feature = extra?.feature(all);
  return <>
    <header className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <h1 className="m-0 text-display font-semibold">{row.name}</h1>
        {feature && <p data-lesson-feature className="m-0 flex flex-wrap items-baseline gap-x-3 text-md">
          <span className="font-semibold">{feature.name}</span><span>{feature.what}</span></p>}
      </div>
      <p className="m-0 flex flex-col text-read text-muted"><span><Sentences words={row.title} /></span><span><Sentences words={row.lead} /></span></p>
    </header>
    {extra?.Picture && <extra.Picture />}
    <section>
      <h2 className="m-0 mb-3 text-base font-semibold">{t("course.steps")}</h2>
      <ol className="m-0 flex list-none flex-col gap-3 p-0">{row.steps.map((step, index) => <li key={step} className="flex items-start gap-3 text-read">
        <span aria-hidden="true" className="flex size-6 flex-none items-center justify-center rounded-full border border-line text-xs font-semibold tabular-nums">{index + 1}</span>
        <span><Sentences words={step} /></span></li>)}</ol>
    </section>
    {extra?.setting && <Setting setting={extra.setting(all)} />}
    {row.tips.length > 0 && <section data-how-to-tips>
      <h2 className="m-0 text-base font-semibold">{t("howItWorks.tips")}</h2>
      <p className="m-0 mt-1 mb-3 text-sm text-muted"><Sentences words={t("course.tipsHint")} /></p>
      <ExampleList className="text-sm" examples={row.tips.map(({ label, request }) => ({ name: label(all), label: label(all), words: request(all) }))} onPick={askInApp} />
    </section>}
    <footer className="-mx-3 flex items-center justify-between gap-3">
      {before ? <Button variant="quiet" data-course-before onClick={() => openCourse(before.key)}><Icon name="left" className="size-4" />{before.name}</Button> : <span />}
      {after && <Button variant="quiet" data-course-after onClick={() => openCourse(after.key)}>{after.name}<Icon name="right" className="size-4" /></Button>}
    </footer>
  </>;
}

/** Puts a request the page offers in the input, back in the app. */
const askInApp = (words: string) => { toApp(); askApartFromGuides(words); };

/** Where the page's subject is set: each place opens over the app, and the last row asks for a change in the input. */
function Setting({ setting: { places, ask } }: { setting: LessonSetting }) {
  const { t } = useTranslation("chrome");
  return <section data-lesson-setting>
    <h2 className="m-0 text-base font-semibold">{t("course.setting.title")}</h2>
    <p className="m-0 mt-1 mb-3 text-sm text-muted"><Sentences words={t("course.setting.hint")} /></p>
    <ExampleList className="text-sm" examples={ask ? [{ name: "setting", lead: t("course.setting.ask"), label: ask, words: ask }] : []}
      onPick={askInApp}>
      {places.map(({ name, what, open }) => <li key={name} className="flex items-center gap-3 px-3 py-2">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5"><span>{name}</span><span className="text-soft"><Sentences words={what} /></span></span>
        <Button variant="outline" data-setting-open onClick={() => openPlace(open)}>{t("course.setting.open")}</Button>
      </li>)}
    </ExampleList>
  </section>;
}
