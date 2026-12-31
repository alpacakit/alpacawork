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
 * person as a filled round mark, an AI as a robot in a square one. The accent is what was set once, under the mark of the person who set it.
 */
function Frame({ id, children }: { id: string; children: ReactNode }) {
  return <figure data-lesson-picture={id} className="m-0 rounded-box bg-well p-6 text-sm">{children}</figure>;
}

/** `you`: the person's; `set`: what was set once. */
const TONE = {
  plain: { box: "border-line bg-raised", name: "text-muted" },
  you: { box: "border-lit-line bg-raised", name: "text-muted" },
  set: { box: "border-accent-line bg-accent-tint", name: "text-muted" },
};
const ACTOR = {
  you: { icon: "human", box: "rounded-full bg-ink-fill text-on-ink-fill" },
  ai: { icon: "agent", box: "rounded-control border border-lit-line bg-raised text-ink" },
} as const;
type Actor = keyof typeof ACTOR;
function Face({ who, large }: { who: Actor; large?: boolean }) {
  return <span aria-hidden="true" data-actor={who} className={cn("inline-flex flex-none items-center justify-center", large ? "size-10" : "size-6", ACTOR[who].box)}>
    <Icon name={ACTOR[who].icon} className={cn("stroke-2", large ? "size-6" : "size-4")} />
  </span>;
}
/** Who acts, and what they say or do. */
function Acts({ who, words, className }: { who: Actor; words: string; className?: string }) {
  return <span className={cn("flex min-w-0 items-center gap-2 text-xs text-muted", className)}><Face who={who} /><span className="min-w-0"><Sentences words={words} /></span></span>;
}
/** `who` acts in it, or `icon` marks what it is; both stand before its name, or before its words where it has none. */
function Card({ name, words, who, icon, tone = "plain", className, children }: { name?: string; words: string; who?: Actor; icon?: IconName; tone?: keyof typeof TONE; className?: string; children?: ReactNode }) {
  const mark = who ? <Face who={who} /> : icon && <Icon name={icon} className="size-4 flex-none text-muted" />;
  const said = <span className="min-w-0"><Sentences words={words} /></span>;
  return <div className={cn("flex min-w-0 flex-col justify-center gap-1 rounded-control border px-3 py-2", TONE[tone].box, className)}>
    {name && <span className={cn("flex min-w-0 items-center gap-1.5 text-xs", TONE[tone].name)}>{mark}<span className="min-w-0"><Sentences words={name} /></span></span>}
    {name || !mark ? said : <span className="flex items-center justify-center gap-2">{mark}{said}</span>}
    {children}
  </div>;
}

/** A line with its head, and a few words: over it where it runs across, beside it where it runs down. */
function Arrow({ dir, label }: { dir: "right" | "down" | "left"; label?: ReactNode }) {
  const head = <Icon name={dir} className={cn("size-3 flex-none stroke-2 text-soft", { right: "-ms-2", left: "-me-2", down: "-mt-2" }[dir])} />;
  if (dir === "down") return <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2">
    <span />
    <span aria-hidden="true" className="flex h-7 w-3 flex-col items-center"><span className="w-px flex-1 bg-soft" />{head}</span>
    <span className="text-left text-xs text-muted">{label}</span>
  </div>;
  return <div className="flex min-w-0 flex-col items-center gap-1 self-center">
    {label && <span className="text-center text-xs text-muted">{label}</span>}
    <span aria-hidden="true" className={cn("flex w-full items-center", dir === "left" && "flex-row-reverse")}><span className="h-px flex-1 bg-soft" />{head}</span>
  </div>;
}

/** What is typed, beside what the input then holds. */
export function SnippetPicture() {
  const { t } = useTranslation(["chrome", "tree"]);
  return <Frame id="snippet">
    <div className="grid grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,2.2fr)] items-center gap-x-2">
      <Card who="you" name={t("course.picture.snippet.typedName")} words={t("course.picture.snippet.typed", { mark: SNIPPET_MARK })} className="border-lit-line" />
      <Arrow dir="right" />
      <Card name={t("course.picture.snippet.filledName")} words={t("tree:guide.statusRequest")} className="rounded-box border-lit-line">
        <Icon name="plane" className="mt-3 size-4 self-end text-muted" />
      </Card>
    </div>
  </Frame>;
}

/** Which rules the AI of each project keeps: the global one runs down into every project, a project's own is inside it. */
export function PolicyPicture() {
  const { t } = useTranslation("chrome");
  const everywhere = t("course.picture.policy.globalRule"), own = t("course.picture.policy.projectRule");
  const project = (name: string, policy: ReactNode, keeps: string[]) => <div className="row-span-3 grid min-w-0 grid-rows-subgrid gap-y-3 rounded-control border border-line bg-raised p-3">
    <span className="font-semibold">{name}</span>
    {policy}
    <div className="flex flex-col gap-1.5 border-t border-line pt-3">
      <Acts who="ai" words={t("course.picture.policy.keeps")} />
      <ul className="m-0 flex list-none flex-col gap-1 p-0">{keeps.map(rule => <li key={rule} className="flex gap-1.5">
        <span aria-hidden="true" className="mx-1.5 mt-2 size-1.5 flex-none rounded-full bg-soft" /><span className="min-w-0"><Sentences words={rule} /></span></li>)}</ul>
    </div>
  </div>;
  return <Frame id="policy">
    <Card tone="set" who="you" name={t("course.picture.policy.global")} words={everywhere} />
    <div className="grid grid-cols-2 gap-3"><Arrow dir="down" /><Arrow dir="down" /></div>
    {/* The parts of the two stand on the same lines. */}
    <div className="grid grid-cols-2 grid-rows-[auto_auto_1fr] gap-x-3">
      {project(t("course.picture.policy.projectA"), <Card tone="set" who="you" name={t("course.picture.policy.project")} words={own} />, [everywhere, own])}
      {project(t("course.picture.policy.projectB"), <span className="text-muted"><Sentences words={t("course.picture.policy.none")} /></span>, [everywhere])}
    </div>
  </Frame>;
}

/** What the person set once stands above; under it the AI makes, checks and hands over, with the way back where the check says NG. */
export function ChecksPicture() {
  const { t } = useTranslation("chrome");
  return <Frame id="checks">
    <div className="grid grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,1fr)_2.5rem_minmax(0,1fr)] gap-x-2">
      <Card tone="set" who="you" name={t("course.picture.checks.check")} words={t("course.picture.checks.rule")} className="col-span-full" />
      <div className="col-start-3"><Arrow dir="down" /></div>
      <Card who="ai" name={t("course.picture.checks.maker")} words={t("course.picture.checks.made")} className="col-start-1" />
      <Arrow dir="right" />
      <Card who="ai" name={t("course.picture.checks.checker")} words={t("course.picture.checks.asked")} />
      <Arrow dir="right" label={<Tag tone="ok">OK</Tag>} />
      <Card tone="you" who="you" name={t("course.picture.checks.yours")} words={t("course.picture.checks.received")} />
      {/* From under the check back to under the maker: in by half a card from each side of the three columns. */}
      <div className="relative col-span-3 col-start-1 mx-[calc((100%-3.5rem)/4)] flex flex-col items-center gap-2 rounded-b-control border-x border-b border-soft px-2 pt-4 pb-3">
        <Icon name="up" className="absolute -top-1 left-[-6.5px] size-3 stroke-2 text-soft" />
        <Tag tone="ng">NG</Tag>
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
  const cell = "border-t border-line px-3 py-2";
  return <Frame id="model">
    <div className="overflow-hidden rounded-control border border-accent-line bg-raised">
      <Acts who="you" words={t("course.picture.model.decided")} className="border-b border-accent-line bg-accent-tint px-3 py-2" />
      <table className="w-full border-collapse text-left">
        <thead><tr className="text-xs text-muted">{[t("course.picture.model.work"), t("course.picture.model.model"), t("course.picture.model.use")].map(head =>
          <th key={head} scope="col" className="px-3 py-2 font-normal">{head}</th>)}</tr></thead>
        <tbody>{rows.map(({ work, model, share, use }) => <tr key={work}>
          <th scope="row" className={cn(cell, "w-1/4 font-semibold")}><Sentences words={work} /></th>
          <td className={cell}><span className="flex items-center gap-2"><Icon name="arrowRight" className="size-4 flex-none text-soft" /><Face who="ai" /><span className="min-w-0"><Sentences words={model} /></span></span></td>
          <td className={cn(cell, "w-1/4")}>
            <span className="text-xs">{use}</span>
            <span aria-hidden="true" className={cn("mt-1 block h-2 rounded-full bg-soft", share)} />
          </td>
        </tr>)}</tbody>
      </table>
    </div>
  </Frame>;
}

/** Two AIs passing the page between them before it is handed over, then on to the person. */
export function ReviewPicture() {
  const { t } = useTranslation("chrome");
  return <Frame id="review">
    <div className="flex flex-col gap-2 rounded-box border border-dashed border-lit-line p-3">
      <span className="text-xs text-muted">{t("course.picture.review.before")}</span>
      <div className="grid grid-cols-[minmax(0,1fr)_7rem_minmax(0,1fr)] gap-x-2">
        <Card who="ai" name={t("course.picture.review.maker")} words={t("course.picture.review.make")} />
        <div className="flex flex-col justify-center gap-2">
          <Arrow dir="right" label={<Sentences words={t("course.picture.review.page")} />} />
          <Arrow dir="left" label={<Sentences words={t("course.picture.review.finding")} />} />
        </div>
        <Card who="ai" name={t("course.picture.review.reviewer")} words={t("course.picture.review.verify")} />
      </div>
    </div>
    <Arrow dir="down" label={<Sentences words={t("course.picture.review.hand")} />} />
    <Card tone="you" who="you" name={t("course.picture.review.you")} words={t("course.picture.review.receive")} className="mx-auto w-fit" />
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
  return <Frame id="conversations">
    <Acts who="you" words={t("course.picture.conversations.past")} className="mb-2" />
    <div className="grid grid-cols-[minmax(0,1fr)_1.5rem_6.5rem_1.75rem_minmax(0,1.15fr)] items-center">
      {/* The same ones are led out to one line, which runs from the first of them to the last. */}
      <ul className="m-0 list-none p-0 pr-4">{said.map(({ words, same }, at) => <li key={words} className="relative py-1">
        <div className={cn("rounded-box rounded-tl-none border px-3 py-1.5", same ? "border-lit-line bg-raised font-semibold" : "border-line text-muted")}><Sentences words={words} /></div>
        <span aria-hidden="true" className={cn("absolute -right-4 w-px bg-soft", at ? "top-0" : "top-1/2", at < said.length - 1 ? "bottom-0" : "bottom-1/2")} />
        {same && <span aria-hidden="true" className="absolute top-1/2 -right-4 h-px w-4 bg-soft" />}
      </li>)}</ul>
      <Arrow dir="right" />
      <div className="flex flex-col items-center gap-2 px-1 text-center text-xs">
        <Face who="ai" large />
        <span className="flex flex-col"><span className="text-muted"><Sentences words={t("course.picture.conversations.finds")} /></span>
          <span className="font-semibold"><Sentences words={t("course.picture.conversations.repeated")} /></span></span>
      </div>
      <Arrow dir="right" />
      <div className="flex min-w-0 flex-col gap-3 pl-2">
        <Card tone="set" icon="checks" name={t("course.picture.conversations.candidate")} words={t("course.picture.conversations.rule")} />
        <Acts who="you" words={t("course.picture.conversations.choose")} />
      </div>
    </div>
  </Frame>;
}

/** What was set up once, the AI starting on it by itself each morning, and all the person does. */
export function AutomationPicture() {
  const { t } = useTranslation("chrome");
  const days = [t("course.picture.automation.monday"), t("course.picture.automation.tuesday"), t("course.picture.automation.wednesday")];
  return <Frame id="automation">
    <Card tone="set" who="you" name={t("course.picture.automation.name")} words={t("course.picture.automation.what")} />
    <ol className="m-0 mt-4 grid list-none grid-cols-3 gap-x-2 p-0">{days.map((day, at) => <li key={day} className="flex min-w-0 flex-col text-center">
      <span className="text-xs text-muted tabular-nums">{day}</span>
      <span aria-hidden="true" className="relative my-1 flex justify-center">
        <span className={cn("absolute top-1/2 h-px bg-soft", at ? "-left-1" : "left-0", at < days.length - 1 ? "-right-1" : "right-0")} />
        <span className="relative"><Face who="ai" large /></span>
      </span>
      <Arrow dir="down" />
      <Card icon="file" words={t("course.picture.automation.summary")} />
    </li>)}</ol>
    {/* Each morning's goes to the person by itself: an arrow from every one, to a card under them all. */}
    <div className="grid grid-cols-3 gap-x-2">{days.map(day => <Arrow key={day} dir="down" />)}</div>
    <Card tone="you" who="you" words={t("course.picture.automation.read")} />
  </Frame>;
}

/** The figures read, what the AI proposes from them, and what the person's word sets. */
export function AnalysisPicture() {
  const { t } = useTranslation("chrome");
  const bars = [{ words: t("course.picture.analysis.research"), share: "w-full" }, { words: t("course.picture.analysis.pages"), share: "w-1/3" }];
  return <Frame id="analysis">
    <div className="grid grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,1.4fr)] items-center gap-x-2">
      <div className="flex min-w-0 flex-col gap-3 rounded-control border border-line bg-raised p-3">
        <span className="text-xs text-muted"><Sentences words={t("course.picture.analysis.use")} /></span>
        {bars.map(({ words, share }) => <div key={words} className="flex flex-col gap-1">
          <span className="text-xs"><Sentences words={words} /></span>
          <span aria-hidden="true" className={cn("h-2 rounded-full bg-soft", share)} />
        </div>)}
      </div>
      <Arrow dir="right" />
      <div className="flex min-w-0 flex-col">
        <Card who="ai" name={t("course.picture.analysis.proposal")} words={t("course.picture.analysis.ask")} />
        <Arrow dir="down" />
        <Acts who="you" words={t("course.picture.analysis.goAhead")} className="justify-center" />
        <Arrow dir="down" />
        <Card tone="set" icon="sliders" name={t("course.picture.analysis.setting")} words={t("course.picture.analysis.rule")} />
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
    <Icon name={dir} className={cn("size-3 flex-none stroke-2 text-soft", dir === "left" ? "-me-2" : "-ms-2")} />
    <span aria-hidden="true" className="h-px flex-1 bg-soft" />
    <span className="absolute inset-x-0 bottom-1/2 pb-0.5 text-xs text-muted">{said(t("course.picture.roles.back"))}</span>
  </span>;
  const task = "row-start-5 mx-1.5 rounded-box border border-line";
  return <Frame id="roles">
    {/* Two columns for the tasks, and a rail on each side for what comes back up from their owners. */}
    <div className="grid grid-cols-[1rem_minmax(0,1fr)_minmax(0,1fr)_1rem] text-center">
      <div className="col-span-2 col-start-2 row-start-1 grid h-10 grid-cols-[minmax(0,1fr)_9rem_minmax(0,1fr)] items-center">
        {back("right")}
        <Card tone="you" who="you" words={you} className="h-full py-0" />
        {back("left")}
      </div>
      <div className="col-span-2 col-start-2 row-start-2"><Arrow dir="down" label={said(t("course.picture.roles.asks"))} /></div>
      <Card who="ai" words={coordinator} className="col-span-2 col-start-2 row-start-3 w-44 justify-self-center" />
      <div className="col-span-2 col-start-2 row-start-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-x-2">
          <span aria-hidden="true" className="col-start-2 h-6 w-px bg-soft" />
          <span className="self-center text-left text-xs text-muted">{said(t("course.picture.roles.hands"))}</span>
        </div>
        <div aria-hidden="true" className="relative mx-[25%] h-4 border-x border-t border-soft">
          <Icon name="down" className="absolute -bottom-1 left-[-6.5px] size-3 stroke-2 text-soft" />
          <Icon name="down" className="absolute right-[-6.5px] -bottom-1 size-3 stroke-2 text-soft" />
        </div>
      </div>
      <div aria-hidden="true" className={cn(task, "col-start-2 row-end-9")} />
      <div aria-hidden="true" className={cn(task, "col-start-3 row-end-9")} />
      {[1, 2].map(number => <span key={number} className={cn("row-start-5 py-1.5 text-xs text-muted", number === 1 ? "col-start-2" : "col-start-3")}>{t("course.picture.roles.task", { number })}</span>)}
      {[1, 2].map(number => <div key={number} className={cn("relative row-start-6 flex h-10 px-4", number === 1 ? "col-start-2" : "col-start-3")}>
        <Card who="ai" words={owner} className="flex-1 py-0" />
        <span aria-hidden="true" className={cn("absolute top-1/2 h-px w-4 -translate-y-px bg-soft", number === 1 ? "left-0" : "right-0")} />
      </div>)}
      <div className="col-start-2 row-start-7"><Arrow dir="down" label={said(t("course.picture.roles.helps"))} /></div>
      <div className="col-start-2 row-start-8 flex px-4 pb-4"><Card who="ai" words={member} className="flex-1" /></div>
      <div aria-hidden="true" className="col-start-1 row-start-1 row-end-7 my-5 border-y border-l border-soft" />
      <div aria-hidden="true" className="col-start-4 row-start-1 row-end-7 my-5 border-y border-r border-soft" />
    </div>
  </Frame>;
}
