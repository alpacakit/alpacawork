import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SNIPPET_MARK } from "@alpacawork/contract";
import { Icon, type IconName } from "@/components/ui/icon";
import { Sentences } from "@/components/ui/sentences";
import { cn } from "@/lib/utils";

/**
 * The pictures of How to use's pages, each the kind of figure that shows its subject best. They share four parts: the
 * frame, who acts, a card and an arrow. Whoever says or does something is drawn, the same way in every picture: the
 * person as a round mark, an AI as a robot in a square one. Colour says whose it is, in every picture: what the
 * person says, sets or receives is blue, what an AI does or makes is grey (`GROUND`). A card has no outline; an outline
 * groups cards, as a project or a task does, or draws the app's input.
 */
function Frame({ id, children }: { id: string; children: ReactNode }) {
  return <figure data-lesson-picture={id} className="m-0 rounded-box border border-line p-6 text-sm">{children}</figure>;
}

const ACTOR = {
  you: { icon: "human", box: "rounded-full bg-accent text-on-accent" },
  ai: { icon: "agent", box: "rounded-control bg-day-band text-ink" },
} as const;
type Actor = keyof typeof ACTOR;
function Face({ who }: { who: Actor }) {
  return <span aria-hidden="true" className={cn("inline-flex size-7 flex-none items-center justify-center", ACTOR[who].box)}>
    <Icon name={ACTOR[who].icon} className="size-4.5" />
  </span>;
}
/** Whose it is. The one place a picture takes these two grounds from. */
const GROUND = { yours: "bg-tint", other: "bg-well" };
/** `who` acts in it, or `icon` marks what it is: before its name and words, or above them (`stacked`) where the card is narrow. */
function Card({ name, words, who, icon, yours = who === "you", stacked, className }: { name?: string; words: string; who?: Actor; icon?: IconName; yours?: boolean; stacked?: boolean; className?: string }) {
  return <div className={cn("flex min-w-0 items-center gap-3 rounded-control px-3 py-3", stacked && "flex-col justify-center gap-2 px-2 py-3 text-center", GROUND[yours ? "yours" : "other"], className)}>
    {who ? <Face who={who} /> : icon && <span className="grid size-7 flex-none place-items-center text-muted"><Icon name={icon} className="size-4.5" /></span>}
    <span className={cn("flex min-w-0 flex-col gap-0.5", stacked && "items-center")}>
      {name && <span className="text-xs text-muted"><Sentences words={name} /></span>}
      <span className={cn(name && "font-medium")}><Sentences words={words} /></span>
    </span>
  </div>;
}

const HEAD = "size-3 flex-none stroke-2 text-control-off";
/** A line with its head from one card to the next; where it runs down, a few words beside it. */
function Arrow({ dir, label }: { dir: "right" | "down"; label?: ReactNode }) {
  const head = <Icon name={dir} className={cn(HEAD, dir === "right" ? "-ms-2" : "-mt-2")} />;
  if (dir === "down") return <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2">
    <span />
    <span aria-hidden="true" className="flex h-7 w-3 flex-col items-center"><span className="w-px flex-1 bg-control-off" />{head}</span>
    <span className="text-left text-xs text-muted">{label}</span>
  </div>;
  return <span aria-hidden="true" className="flex w-full min-w-0 items-center self-center"><span className="h-px flex-1 bg-control-off" />{head}</span>;
}

/** What is pressed and chosen in the input, and the words that come of it there. */
export function SnippetPicture() {
  const { t } = useTranslation("tree");
  return <Frame id="snippet">
    <div className="grid grid-cols-[auto_2.5rem_minmax(0,1fr)] items-center">
      <span className="rounded-control bg-well px-3 py-2 font-mono font-medium">{SNIPPET_MARK}{t("guide.snippetName")}</span>
      <Arrow dir="right" />
      {/* Outlined as the app's input is; what fills it is the person's own text. */}
      <div className={cn("flex min-w-0 items-center gap-3 rounded-box border border-lit-line px-4 py-3", GROUND.yours)}>
        <span className="min-w-0 flex-1"><Sentences words={t("guide.snippetText")} /></span>
        <Icon name="plane" className="size-4.5 flex-none text-accent" />
      </div>
    </div>
  </Frame>;
}

type Stage = { who?: Actor; icon?: IconName; name?: string; words: string };
/** Three cards in a row, from what the person set or said to what comes of it. */
function Flow({ id, stages }: { id: string; stages: readonly [Stage, Stage, Stage] }) {
  return <Frame id={id}>
    <div className="grid grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,1fr)_2.5rem_minmax(0,1fr)]">
      {stages.map((stage, at) => <Fragment key={stage.words}>{at > 0 && <Arrow dir="right" />}<Card stacked {...stage} /></Fragment>)}
    </div>
  </Frame>;
}

/** What is asked for, made in its task and handed back. */
export function RequestPicture() {
  const { t } = useTranslation("chrome");
  return <Flow id="computer" stages={[
    { who: "you", name: t("course.picture.computer.ask"), words: t("course.picture.computer.example") },
    { who: "ai", name: t("course.picture.computer.task"), words: t("course.picture.computer.work") },
    { who: "you", name: t("course.picture.toReview"), words: t("course.picture.computer.back") },
  ]} />;
}

/** A rule once registered, kept in whatever is asked for. */
export function PolicyPicture() {
  const { t } = useTranslation("chrome");
  return <Flow id="policy" stages={[
    { who: "you", name: t("course.picture.policy.policy"), words: t("course.picture.policy.rule") },
    { who: "ai", name: t("course.picture.policy.any"), words: t("course.picture.policy.keeps") },
    { who: "you", name: t("course.picture.toReview"), words: t("course.picture.policy.report") },
  ]} />;
}

/** A check once registered, which the AI goes through and mends by before it hands the work over. */
export function ChecksPicture() {
  const { t } = useTranslation("chrome");
  return <Flow id="checks" stages={[
    { who: "you", name: t("course.picture.checks.check"), words: t("course.picture.checks.rule") },
    { who: "ai", name: t("course.picture.before"), words: t("course.picture.checks.mends") },
    { who: "you", name: t("course.picture.toReview"), words: t("course.picture.checks.received") },
  ]} />;
}

/** Each kind of work and the model it goes to, one under the other. */
export function ModelPicture() {
  const { t } = useTranslation("chrome");
  const rows = [
    { work: t("course.picture.model.research"), model: t("course.picture.model.fast") },
    { work: t("course.picture.model.making"), model: t("course.picture.model.strong") },
  ];
  return <Frame id="model">
    <div className="mx-auto grid max-w-110 grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,1.4fr)] gap-y-3">{rows.map(({ work, model }) => <Fragment key={work}>
      <Card yours words={work} className="justify-center" /><Arrow dir="right" /><Card who="ai" words={model} />
    </Fragment>)}</div>
  </Frame>;
}

/** What one AI made, looked over by another before it is handed over. */
export function ReviewPicture() {
  const { t } = useTranslation("chrome");
  return <Flow id="review" stages={[
    { who: "ai", name: t("course.picture.review.maker"), words: t("course.picture.review.make") },
    { who: "ai", name: t("course.picture.review.reviewer"), words: t("course.picture.review.verify") },
    { who: "you", name: t("course.picture.toReview"), words: t("course.picture.review.receive") },
  ]} />;
}

/** What the person said again and again, the check the AI makes of it, and who decides on it. */
export function ConversationsPicture() {
  const { t } = useTranslation("chrome");
  return <Flow id="conversations" stages={[
    { who: "you", name: t("course.picture.conversations.past"), words: t("course.picture.conversations.said") },
    { who: "ai", name: t("course.picture.conversations.candidate"), words: t("course.picture.conversations.rule") },
    { who: "you", name: t("course.picture.conversations.you"), words: t("course.picture.conversations.choose") },
  ]} />;
}

/** The time it starts at, what the AI does by itself then, and where it arrives. */
export function AutomationPicture() {
  const { t } = useTranslation("chrome");
  return <Flow id="automation" stages={[
    { icon: "calendar", name: t("course.picture.automation.every"), words: t("course.picture.automation.time") },
    { who: "ai", name: t("course.picture.automation.itself"), words: t("course.picture.automation.what") },
    { who: "you", name: t("course.picture.toReview"), words: t("course.picture.automation.summary") },
  ]} />;
}

/** The figures read, what the AI proposes from them, and the word that sets it. */
export function AnalysisPicture() {
  const { t } = useTranslation("chrome");
  return <Flow id="analysis" stages={[
    { icon: "activity", name: t("course.picture.analysis.records"), words: t("course.picture.analysis.use") },
    { who: "ai", name: t("course.picture.analysis.proposal"), words: t("course.picture.analysis.ask") },
    { who: "you", name: t("course.picture.analysis.answer"), words: t("course.picture.analysis.goAhead") },
  ]} />;
}

/** Who hands what to whom, as a tree, and the way back up to the person. */
export function RolesPicture() {
  const { t } = useTranslation(["chrome", "reader"]);
  const you = t("reader:reportFeed.row.tag.you"), coordinator = t("reader:reportFeed.row.tag.coordinator");
  const owner = t("reader:reportFeed.row.tag.self"), member = t("reader:reportFeed.row.tag.member");
  const said = (words: string) => <Sentences words={words} />;
  const back = (dir: "left" | "right") => <span className={cn("relative flex h-full items-center", dir === "right" && "flex-row-reverse")}>
    <Icon name={dir} className={cn(HEAD, dir === "left" ? "-me-2" : "-ms-2")} />
    <span aria-hidden="true" className="h-px flex-1 bg-control-off" />
    <span className="absolute inset-x-0 bottom-1/2 pb-0.5 text-xs text-muted">{said(t("course.picture.roles.back"))}</span>
  </span>;
  const task = "row-start-5 mx-1.5 rounded-box border border-line";
  return <Frame id="roles">
    {/* Two columns for the tasks, and a rail on each side for what comes back up from their owners. */}
    <div className="grid grid-cols-[1rem_minmax(0,1fr)_minmax(0,1fr)_1rem] text-center">
      <div className="col-span-2 col-start-2 row-start-1 grid h-10 grid-cols-[minmax(0,1fr)_9rem_minmax(0,1fr)] items-center">
        {back("right")}
        <Card who="you" words={you} className="h-full justify-center py-0" />
        {back("left")}
      </div>
      <div className="col-span-2 col-start-2 row-start-2"><Arrow dir="down" label={said(t("course.picture.roles.asks"))} /></div>
      <Card who="ai" words={coordinator} className="col-span-2 col-start-2 row-start-3 w-44 justify-center justify-self-center" />
      <div className="col-span-2 col-start-2 row-start-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-x-2">
          <span aria-hidden="true" className="col-start-2 h-6 w-px bg-control-off" />
          <span className="self-center text-left text-xs text-muted">{said(t("course.picture.roles.hands"))}</span>
        </div>
        <div aria-hidden="true" className="relative mx-[25%] h-4 border-x border-t border-control-off">
          <Icon name="down" className={cn(HEAD, "absolute -bottom-1 left-[-6.5px]")} />
          <Icon name="down" className={cn(HEAD, "absolute right-[-6.5px] -bottom-1")} />
        </div>
      </div>
      <div aria-hidden="true" className={cn(task, "col-start-2 row-end-9")} />
      <div aria-hidden="true" className={cn(task, "col-start-3 row-end-9")} />
      {[1, 2].map(number => <span key={number} className={cn("row-start-5 py-1.5 text-xs text-muted", number === 1 ? "col-start-2" : "col-start-3")}>{t("course.picture.roles.task", { number })}</span>)}
      {[1, 2].map(number => <div key={number} className={cn("relative row-start-6 flex h-10 px-4", number === 1 ? "col-start-2" : "col-start-3")}>
        <Card who="ai" words={owner} className="flex-1 justify-center py-0" />
        <span aria-hidden="true" className={cn("absolute top-1/2 h-px w-4 -translate-y-px bg-control-off", number === 1 ? "left-0" : "right-0")} />
      </div>)}
      <div className="col-start-2 row-start-7"><Arrow dir="down" label={said(t("course.picture.roles.helps"))} /></div>
      <div className="col-start-2 row-start-8 flex px-4 pb-4"><Card who="ai" words={member} className="h-10 flex-1 justify-center py-0" /></div>
      <div aria-hidden="true" className="col-start-1 row-start-1 row-end-7 my-5 border-y border-l border-control-off" />
      <div aria-hidden="true" className="col-start-4 row-start-1 row-end-7 my-5 border-y border-r border-control-off" />
    </div>
  </Frame>;
}
