import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SNIPPET_MARK } from "@alpacawork/contract";
import { Icon, type IconName } from "@/components/ui/icon";
import { Sentences } from "@/components/ui/sentences";
import { Tag } from "@/components/ui/tag";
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
function Face({ who, large }: { who: Actor; large?: boolean }) {
  return <span aria-hidden="true" className={cn("inline-flex flex-none items-center justify-center", large ? "size-10" : "size-7", ACTOR[who].box)}>
    <Icon name={ACTOR[who].icon} className={large ? "size-6" : "size-4.5"} />
  </span>;
}
/** Who acts, and what they say or do, on no ground of its own. */
function Acts({ who, words, className }: { who: Actor; words: string; className?: string }) {
  return <span className={cn("flex min-w-0 items-center gap-3 text-xs text-muted", className)}><Face who={who} /><span className="min-w-0"><Sentences words={words} /></span></span>;
}
/** Whose it is. The one place a picture takes these two grounds from. */
const GROUND = { yours: "bg-tint", other: "bg-well" };
/** `who` acts in it, or `icon` marks what it is: before its name and words, or above them (`stacked`) where the card is narrow. */
function Card({ name, words, who, icon, yours = who === "you", stacked, className }: { name?: string; words: string; who?: Actor; icon?: IconName; yours?: boolean; stacked?: boolean; className?: string }) {
  return <div className={cn("flex min-w-0 items-center gap-3 rounded-control px-3 py-3", stacked && "flex-col justify-center gap-2 px-2 py-3 text-center", GROUND[yours ? "yours" : "other"], className)}>
    {who ? <Face who={who} /> : icon && <span className={cn("grid flex-none place-items-center text-muted", name && "w-7")}><Icon name={icon} className="size-4.5" /></span>}
    <span className={cn("flex min-w-0 flex-col gap-0.5", stacked && "items-center")}>
      {name && <span className="text-xs text-muted"><Sentences words={name} /></span>}
      <span className={cn(name && "font-medium")}><Sentences words={words} /></span>
    </span>
  </div>;
}

const HEAD = "size-3 flex-none stroke-2 text-control-off";
/** A line with its head from one card to the next, and a few words: over it where it runs across, beside it where it runs down. */
function Arrow({ dir, label }: { dir: "right" | "down" | "left"; label?: ReactNode }) {
  const head = <Icon name={dir} className={cn(HEAD, { right: "-ms-2", left: "-me-2", down: "-mt-2" }[dir])} />;
  if (dir === "down") return <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2">
    <span />
    <span aria-hidden="true" className="flex h-7 w-3 flex-col items-center"><span className="w-px flex-1 bg-control-off" />{head}</span>
    <span className="text-left text-xs text-muted">{label}</span>
  </div>;
  return <div className="relative w-full min-w-0 self-center">
    {label && <span className="absolute inset-x-0 bottom-full flex justify-center pb-1 text-center text-xs text-muted">{label}</span>}
    <span aria-hidden="true" className={cn("flex w-full items-center", dir === "left" && "flex-row-reverse")}><span className="h-px flex-1 bg-control-off" />{head}</span>
  </div>;
}

/** What is registered once, over what is typed each time and what the input then holds. */
export function SnippetPicture() {
  const { t } = useTranslation(["chrome", "tree"]);
  return <Frame id="snippet">
    <Card who="you" name={t("course.picture.snippet.setName")} words={t("tree:guide.shortRequest")} />
    <Arrow dir="down" label={t("course.picture.snippet.then")} />
    <div className="grid grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,2.2fr)] items-center">
      <Card who="you" name={t("course.picture.snippet.typedName")} words={t("course.picture.snippet.typed", { mark: SNIPPET_MARK })} />
      <Arrow dir="right" />
      {/* Outlined as the app's input is; what fills it is the person's own text. */}
      <div className={cn("flex min-w-0 flex-col gap-1 rounded-box border border-lit-line px-4 py-3", GROUND.yours)}>
        <span className="text-xs text-muted"><Sentences words={t("course.picture.snippet.filledName")} /></span>
        <span><Sentences words={t("tree:guide.shortRequest")} /></span>
        <Icon name="plane" className="mt-2 size-4.5 self-end text-accent" />
      </div>
    </div>
  </Frame>;
}

/** Which rules the AI of each project keeps: the global one runs down into every project, a project's own is inside it. */
export function PolicyPicture() {
  const { t } = useTranslation("chrome");
  const everywhere = t("course.picture.policy.globalRule"), own = t("course.picture.policy.projectRule");
  const project = (name: string, policy: ReactNode, keeps: string[]) => <div className="row-span-3 grid min-w-0 grid-rows-subgrid gap-y-3 rounded-box border border-line p-4">
    <span className="font-semibold">{name}</span>
    {policy}
    <div className="flex flex-col gap-2">
      <Acts who="ai" words={t("course.picture.policy.keeps")} />
      <ul className="m-0 flex list-none flex-col gap-1 p-0">{keeps.map(rule => <li key={rule} className="flex gap-3">
        <span aria-hidden="true" className="grid h-lh w-7 flex-none place-items-center"><span className="size-1.5 rounded-full bg-control-off" /></span><span className="min-w-0"><Sentences words={rule} /></span></li>)}</ul>
    </div>
  </div>;
  return <Frame id="policy">
    <Card who="you" name={t("course.picture.policy.global")} words={everywhere} />
    <div className="grid grid-cols-2 gap-3"><Arrow dir="down" /><Arrow dir="down" /></div>
    {/* The parts of the two stand on the same lines. */}
    <div className="grid grid-cols-2 grid-rows-[auto_auto_1fr] gap-x-3">
      {project(t("course.picture.policy.projectA"), <Card who="you" name={t("course.picture.policy.project")} words={own} />, [everywhere, own])}
      {project(t("course.picture.policy.projectB"), <span className="text-muted"><Sentences words={t("course.picture.policy.none")} /></span>, [everywhere])}
    </div>
  </Frame>;
}

/** What the person set once stands above; under it the AI makes, checks and hands over, with the way back where the check says NG. */
export function ChecksPicture() {
  const { t } = useTranslation("chrome");
  return <Frame id="checks">
    <div className="grid grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,1fr)_2.5rem_minmax(0,1fr)]">
      <Card who="you" name={t("course.picture.checks.check")} words={t("course.picture.checks.rule")} className="col-span-full" />
      <div className="col-start-3"><Arrow dir="down" /></div>
      <Card stacked who="ai" name={t("course.picture.checks.maker")} words={t("course.picture.checks.made")} className="col-start-1" />
      <Arrow dir="right" />
      <Card stacked who="ai" name={t("course.picture.checks.checker")} words={t("course.picture.checks.asked")} />
      <Arrow dir="right" label={<Tag tone="ok-tint">OK</Tag>} />
      <Card stacked who="you" name={t("course.picture.checks.yours")} words={t("course.picture.checks.received")} />
      {/* From under the check back to under the maker: in by half a card from each side of the three columns. */}
      <div className="relative col-span-3 col-start-1 mx-[calc((100%-2.5rem)/4)] flex flex-wrap items-center justify-center gap-3 rounded-b-box border-x border-b border-control-off px-2 pt-5 pb-3">
        <Icon name="up" className={cn(HEAD, "absolute -top-1 left-[-6.5px]")} />
        <Tag tone="ng-tint">NG</Tag>
        <Acts who="ai" words={t("course.picture.checks.again")} />
      </div>
    </div>
  </Frame>;
}

/** Which model the person gave which work, and how much each uses: a table under who decided it. */
export function ModelPicture() {
  const { t } = useTranslation("chrome");
  const rows = [
    { work: t("course.picture.model.research"), model: t("course.picture.model.fast"), share: "w-1/5", use: t("course.picture.model.little") },
    { work: t("course.picture.model.others"), model: t("course.picture.model.strong"), share: "w-4/5", use: t("course.picture.model.much") },
  ];
  // The last row adds nothing under itself: the frame's own room ends the card.
  const cell = "border-t border-line px-3 py-3 [tr:last-child>&]:pb-0";
  return <Frame id="model">
    <Card who="you" words={t("course.picture.model.decided")} />
    <table className="mt-1 w-full border-collapse text-left">
      <thead><tr className="text-xs text-muted">{[t("course.picture.model.work"), t("course.picture.model.model"), t("course.picture.model.use")].map(head =>
        <th key={head} scope="col" className="px-3 py-2 font-normal">{head}</th>)}</tr></thead>
      <tbody>{rows.map(({ work, model, share, use }) => <tr key={work}>
        <th scope="row" className={cn(cell, "w-1/4 font-semibold")}><Sentences words={work} /></th>
        <td className={cell}><span className="flex items-center gap-3"><Face who="ai" /><span className="min-w-0"><Sentences words={model} /></span></span></td>
        <td className={cn(cell, "w-1/4")}>
          <span className="text-xs">{use}</span>
          <span aria-hidden="true" className={cn("mt-1.5 block h-1.5 rounded-full bg-control-off", share)} />
        </td>
      </tr>)}</tbody>
    </table>
  </Frame>;
}

/** Two AIs passing the page between them before it is handed over, then on to the person. */
export function ReviewPicture() {
  const { t } = useTranslation("chrome");
  return <Frame id="review">
    <div className="flex flex-col gap-2 rounded-box border border-line p-4">
      <span className="text-xs text-muted">{t("course.picture.review.before")}</span>
      <div className="grid grid-cols-[minmax(0,1fr)_7.5rem_minmax(0,1fr)]">
        <Card stacked who="ai" name={t("course.picture.review.maker")} words={t("course.picture.review.make")} />
        <div className="flex flex-col justify-center gap-6 pt-4">
          <Arrow dir="right" label={<Sentences words={t("course.picture.review.page")} />} />
          <Arrow dir="left" label={<Sentences words={t("course.picture.review.finding")} />} />
        </div>
        <Card stacked who="ai" name={t("course.picture.review.reviewer")} words={t("course.picture.review.verify")} />
      </div>
    </div>
    <Arrow dir="down" label={<Sentences words={t("course.picture.review.hand")} />} />
    <Card who="you" name={t("course.picture.review.you")} words={t("course.picture.review.receive")} className="mx-auto w-fit" />
  </Frame>;
}

/** What the person said in past conversations, the same fix gathered by the AI, and the check it proposes to them. */
export function ConversationsPicture() {
  const { t } = useTranslation("chrome");
  const said = [
    { words: t("course.picture.conversations.first"), same: true },
    { words: t("course.picture.conversations.blue") },
    { words: t("course.picture.conversations.second"), same: true },
    { words: t("course.picture.conversations.table") },
    { words: t("course.picture.conversations.third"), same: true },
  ];
  const lead = "absolute -right-4 w-4 border-r border-control-off";
  return <Frame id="conversations">
    <Acts who="you" words={t("course.picture.conversations.past")} className="mb-3" />
    <div className="grid grid-cols-[minmax(0,1.3fr)_1.5rem_7rem_1.75rem_minmax(0,1fr)] items-center">
      {/* The same ones are led out to one line, which runs from the first of them to the last. Rows of one height keep the
          middle one level with the arrow however the words wrap. */}
      <ul className="m-0 grid list-none auto-rows-fr p-0 pr-4">{said.map(({ words, same }, at) => <li key={words} className="relative grid py-1">
        <div className={cn("flex items-center rounded-control px-3 py-1.5", GROUND.yours, same ? "font-medium" : "text-muted")}><span className="min-w-0"><Sentences words={words} /></span></div>
        {at === 0 ? <span aria-hidden="true" className={cn(lead, "top-1/2 bottom-0 rounded-tr-control border-t")} />
          : at === said.length - 1 ? <span aria-hidden="true" className={cn(lead, "top-0 bottom-1/2 rounded-br-control border-b")} />
            : <span aria-hidden="true" className={cn(lead, "inset-y-0")}>{same && <span className="absolute top-1/2 h-px w-full bg-control-off" />}</span>}
      </li>)}</ul>
      <Arrow dir="right" />
      <div className="flex flex-col items-center gap-2 px-1 text-center text-xs">
        <Face who="ai" large />
        <span className="flex flex-col"><span className="text-muted"><Sentences words={t("course.picture.conversations.finds")} /></span>
          <span className="font-semibold"><Sentences words={t("course.picture.conversations.repeated")} /></span></span>
      </div>
      <Arrow dir="right" />
      <div className="flex min-w-0 flex-col gap-1.5">
        <Card stacked icon="checks" name={t("course.picture.conversations.candidate")} words={t("course.picture.conversations.rule")} />
        <Card stacked who="you" words={t("course.picture.conversations.choose")} />
      </div>
    </div>
  </Frame>;
}

/** What was set up once, the AI starting on it by itself each morning, and all the person does. */
export function AutomationPicture() {
  const { t } = useTranslation("chrome");
  const days = [t("course.picture.automation.monday"), t("course.picture.automation.tuesday"), t("course.picture.automation.wednesday")];
  return <Frame id="automation">
    <Card who="you" name={t("course.picture.automation.name")} words={t("course.picture.automation.what")} />
    <ol className="m-0 mt-4 grid list-none grid-cols-3 gap-x-2 p-0">{days.map((day, at) => <li key={day} className="flex min-w-0 flex-col text-center">
      <span className="text-xs text-muted tabular-nums">{day}</span>
      <span aria-hidden="true" className="relative my-1 flex justify-center">
        <span className={cn("absolute top-1/2 h-px bg-line", at ? "-left-1" : "left-0", at < days.length - 1 ? "-right-1" : "right-0")} />
        <span className="relative rounded-control bg-sheet"><Face who="ai" large /></span>
      </span>
      <Arrow dir="down" />
      <Card icon="file" words={t("course.picture.automation.summary")} className="justify-center" />
    </li>)}</ol>
    {/* Each morning's goes to the person by itself: an arrow from every one, to a card under them all. */}
    <div className="grid grid-cols-3 gap-x-2">{days.map(day => <Arrow key={day} dir="down" />)}</div>
    <Card who="you" words={t("course.picture.automation.read")} className="justify-center" />
  </Frame>;
}

/** The figures read, what the AI proposes from them, and what the person's word sets. */
export function AnalysisPicture() {
  const { t } = useTranslation("chrome");
  const bars = [{ words: t("course.picture.analysis.research"), share: "w-full" }, { words: t("course.picture.analysis.pages"), share: "w-1/3" }];
  return <Frame id="analysis">
    <div className="grid grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,1.4fr)] items-center">
      <div className={cn("flex min-w-0 flex-col gap-4 rounded-control px-3 py-4", GROUND.other)}>
        <span className="text-xs text-muted"><Sentences words={t("course.picture.analysis.use")} /></span>
        {bars.map(({ words, share }) => <div key={words} className="flex flex-col gap-1.5">
          <span className="text-xs"><Sentences words={words} /></span>
          <span aria-hidden="true" className={cn("h-1.5 rounded-full bg-control-off", share)} />
        </div>)}
      </div>
      <Arrow dir="right" />
      <div className="flex min-w-0 flex-col">
        <Card who="ai" name={t("course.picture.analysis.proposal")} words={t("course.picture.analysis.ask")} />
        <Arrow dir="down" />
        <Card who="you" words={t("course.picture.analysis.goAhead")} />
        <Arrow dir="down" />
        <Card yours icon="sliders" name={t("course.picture.analysis.setting")} words={t("course.picture.analysis.rule")} />
      </div>
    </div>
  </Frame>;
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
