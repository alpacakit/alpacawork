import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SNIPPET_MARK } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { Sentences } from "@/components/ui/sentences";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";

/**
 * The pictures of How to use's pages, each the kind of figure that shows its subject best. They share three parts: the
 * frame, a card and an arrow.
 */
function Frame({ id, children }: { id: string; children: ReactNode }) {
  return <figure data-lesson-picture={id} className="m-0 rounded-box border border-line bg-well p-5 text-sm">{children}</figure>;
}

/** `you`: the person's, with the dot their turn has in the app's lists; `set`: what was set once. */
const TONE = {
  plain: { box: "border-line bg-raised", name: "text-muted" },
  you: { box: "border-lit-line bg-raised", name: "text-muted" },
  set: { box: "border-transparent bg-ink text-raised", name: "opacity-70" },
};
function Card({ name, words, tone = "plain", className, children }: { name?: string; words: string; tone?: keyof typeof TONE; className?: string; children?: ReactNode }) {
  return <div className={cn("flex min-w-0 flex-col justify-center gap-0.5 rounded-control border px-3 py-2", TONE[tone].box, className)}>
    {name && <span className={cn("text-xs", TONE[tone].name)}><Sentences words={name} /></span>}
    {tone === "you" ? <span className="flex max-w-full items-start gap-1.5 self-start in-[.text-center]:self-center">
      <span aria-hidden="true" className="mt-[.5em] size-1.5 flex-none rounded-full bg-turn" />
      <span className="min-w-0"><Sentences words={words} /></span>
    </span> : <span><Sentences words={words} /></span>}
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
  const { t } = useTranslation("chrome");
  return <Frame id="snippet">
    <div className="grid grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,2.2fr)] items-center gap-x-2">
      <Card name={t("course.picture.snippet.typedName")} words={t("course.picture.snippet.typed", { mark: SNIPPET_MARK })} className="border-lit-line" />
      <Arrow dir="right" />
      <Card name={t("course.picture.snippet.filledName")} words={t("course.picture.snippet.filled")} className="rounded-box border-lit-line">
        <Icon name="plane" className="mt-3 size-4 self-end text-muted" />
      </Card>
    </div>
  </Frame>;
}

/** Which tasks a rule reaches: one box inside another. */
export function PolicyPicture() {
  const { t } = useTranslation("chrome");
  const box = "flex min-w-0 flex-col gap-2 rounded-control border border-line bg-well p-3";
  return <Frame id="policy">
    <div className="flex flex-col gap-3 rounded-box border border-lit-line bg-raised p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Card tone="set" name={t("course.picture.policy.global")} words={t("course.picture.policy.globalRule")} />
        <span className="ms-auto text-xs text-muted"><Sentences words={t("course.picture.policy.everywhere")} /></span>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className={box}>
          <span className="font-semibold">{t("course.picture.policy.projectA")}</span>
          <Card tone="set" name={t("course.picture.policy.project")} words={t("course.picture.policy.projectRule")} />
          <span className="mt-auto text-xs"><Sentences words={t("course.picture.policy.reachesA")} /></span>
        </div>
        <div className={box}>
          <span className="font-semibold">{t("course.picture.policy.projectB")}</span>
          <span className="text-muted"><Sentences words={t("course.picture.policy.none")} /></span>
          <span className="mt-auto text-xs"><Sentences words={t("course.picture.policy.reachesB")} /></span>
        </div>
      </div>
    </div>
  </Frame>;
}

/** Made, checked, handed over, with the way back where the check says NG. */
export function ChecksPicture() {
  const { t } = useTranslation("chrome");
  return <Frame id="checks">
    <div className="grid grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,1fr)_2.5rem_minmax(0,1fr)] gap-x-2">
      <Card name={t("course.picture.checks.maker")} words={t("course.picture.checks.made")} />
      <Arrow dir="right" />
      <Card tone="set" name={t("course.picture.checks.check")} words={t("course.picture.checks.rule")} />
      <Arrow dir="right" label={<Tag tone="ok">OK</Tag>} />
      <Card tone="you" name={t("course.picture.checks.yours")} words={t("course.picture.checks.received")} />
      {/* From under the check back to under the maker: in by half a card from each side of the three columns. */}
      <div className="relative col-span-3 col-start-1 mx-[calc((100%-3.5rem)/4)] flex flex-wrap items-center justify-center gap-1 rounded-b-control border-x border-b border-soft px-2 pt-4 pb-2 text-center text-xs text-muted">
        <Icon name="up" className="absolute -top-1 left-[-6.5px] size-3 stroke-2 text-soft" />
        <Tag tone="ng">NG</Tag>
        <span><Sentences words={t("course.picture.checks.again")} /></span>
      </div>
    </div>
  </Frame>;
}

/** Which model does which work, and how much of the plan's allowance it takes: a table. */
export function ModelPicture() {
  const { t } = useTranslation("chrome");
  const rows = [
    { work: t("course.picture.model.others"), model: t("course.picture.model.strong"), share: "w-4/5", use: t("course.picture.model.much") },
    { work: t("course.picture.model.research"), model: t("course.picture.model.fast"), share: "w-1/5", use: t("course.picture.model.little"), set: true },
  ];
  const cell = "border-t border-line px-3 py-2";
  return <Frame id="model">
    <div className="overflow-hidden rounded-control border border-line bg-raised">
      <table className="w-full border-collapse text-left">
        <thead><tr className="text-xs text-muted">{[t("course.picture.model.work"), t("course.picture.model.model"), t("course.picture.model.use")].map(head =>
          <th key={head} scope="col" className="px-3 py-2 font-normal">{head}</th>)}</tr></thead>
        <tbody>{rows.map(({ work, model, share, use, set }) => <tr key={work} className={cn(set && "bg-ink text-raised")}>
          <th scope="row" className={cn(cell, "w-2/5 font-semibold")}><Sentences words={work} /></th>
          <td className={cell}><Sentences words={model} /></td>
          <td className={cn(cell, "w-1/4")}>
            <span className="text-xs">{use}</span>
            <span aria-hidden="true" className={cn("mt-1 block h-2 rounded-full bg-current/60", share)} />
          </td>
        </tr>)}</tbody>
      </table>
    </div>
  </Frame>;
}

/** Two AIs passing the page between them, then on to the person. */
export function ReviewPicture() {
  const { t } = useTranslation("chrome");
  return <Frame id="review">
    <div className="grid grid-cols-[minmax(0,1fr)_7rem_minmax(0,1fr)] gap-x-2">
      <Card name={t("course.picture.review.maker")} words={t("course.picture.review.make")} />
      <div className="flex flex-col justify-center gap-2">
        <Arrow dir="right" label={<Sentences words={t("course.picture.review.page")} />} />
        <Arrow dir="left" label={<Sentences words={t("course.picture.review.finding")} />} />
      </div>
      <Card tone="set" name={t("course.picture.review.reviewer")} words={t("course.picture.review.verify")} />
      <div className="flex flex-col">
        <Arrow dir="down" label={<Sentences words={t("course.picture.review.hand")} />} />
        <Card tone="you" name={t("course.picture.review.you")} words={t("course.picture.review.receive")} />
      </div>
    </div>
  </Frame>;
}

/** What was said in past conversations, the same fix picked out, made into a check. */
export function ConversationsPicture() {
  const { t } = useTranslation("chrome");
  const said = [
    { words: t("course.picture.conversations.first"), dated: true },
    { words: t("course.picture.conversations.blue") },
    { words: t("course.picture.conversations.second"), dated: true },
    { words: t("course.picture.conversations.table") },
    { words: t("course.picture.conversations.third"), dated: true },
  ];
  return <Frame id="conversations">
    <p className="m-0 mb-2 text-xs text-muted"><Sentences words={t("course.picture.conversations.past")} /></p>
    <div className="grid grid-cols-[minmax(0,1fr)_7rem_minmax(0,1.2fr)] items-center gap-x-2">
      <div className="flex flex-col gap-1.5">
        {said.map(({ words, dated }) => <Card key={words} words={words} className={cn("py-1", dated ? "border-ink" : "text-muted")} />)}
      </div>
      <Arrow dir="right" label={<Sentences words={t("course.picture.conversations.repeated")} />} />
      <div className="flex min-w-0 flex-col gap-2">
        <Card tone="set" name={t("course.picture.conversations.candidate")} words={t("course.picture.conversations.rule")} />
        <span className="text-xs text-muted"><Sentences words={t("course.picture.conversations.choose")} /></span>
      </div>
    </div>
  </Frame>;
}

/** What was set up once, and what arrives each day along the time. */
export function AutomationPicture() {
  const { t } = useTranslation("chrome");
  const days = [t("course.picture.automation.monday"), t("course.picture.automation.tuesday"), t("course.picture.automation.wednesday")];
  return <Frame id="automation">
    <Card tone="set" name={t("course.picture.automation.name")} words={t("course.picture.automation.what")} />
    <ol className="m-0 mt-4 grid list-none grid-cols-3 gap-x-2 p-0">{days.map(day => <li key={day} className="flex min-w-0 flex-col text-center">
      <span className="text-xs text-muted tabular-nums">{day}</span>
      <span aria-hidden="true" className="relative mb-1 h-4">
        <span className="absolute -inset-x-1 top-1/2 h-px bg-soft" />
        <span className="absolute top-1 bottom-0 left-1/2 w-px bg-soft" />
      </span>
      <Card tone="you" name={t("course.picture.automation.arrives")} words={t("course.picture.automation.summary")} />
    </li>)}</ol>
  </Frame>;
}

/** The figures read, what the AI proposes from them, and what the person's word sets. */
export function AnalysisPicture() {
  const { t } = useTranslation("chrome");
  const bars = [{ words: t("course.picture.analysis.date"), share: "w-full" }, { words: t("course.picture.analysis.total"), share: "w-1/3" }];
  return <Frame id="analysis">
    <div className="grid grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,1.4fr)] items-center gap-x-2">
      <div className="flex min-w-0 flex-col gap-3 rounded-control border border-line bg-raised p-3">
        <span className="text-xs text-muted"><Sentences words={t("course.picture.analysis.reasons")} /></span>
        {bars.map(({ words, share }) => <div key={words} className="flex flex-col gap-1">
          <span className="text-xs"><Sentences words={words} /></span>
          <span aria-hidden="true" className={cn("h-2 rounded-full bg-soft", share)} />
        </div>)}
      </div>
      <Arrow dir="right" />
      <div className="flex min-w-0 flex-col">
        <Card name={t("course.picture.analysis.proposal")} words={t("course.picture.analysis.ask")} />
        <Arrow dir="down" label={<Sentences words={t("course.picture.analysis.goAhead")} />} />
        <Card tone="set" name={t("course.picture.analysis.check")} words={t("course.picture.analysis.rule")} />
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
        <Card tone="you" words={you} className="h-full" />
        {back("left")}
      </div>
      <div className="col-span-2 col-start-2 row-start-2"><Arrow dir="down" label={said(t("course.picture.roles.asks"))} /></div>
      <Card words={coordinator} className="col-span-2 col-start-2 row-start-3 w-36 justify-self-center" />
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
        <Card words={owner} className="flex-1" />
        <span aria-hidden="true" className={cn("absolute top-1/2 h-px w-4 -translate-y-px bg-soft", number === 1 ? "left-0" : "right-0")} />
      </div>)}
      <div className="col-start-2 row-start-7"><Arrow dir="down" label={said(t("course.picture.roles.helps"))} /></div>
      <div className="col-start-2 row-start-8 flex px-4 pb-4"><Card words={member} className="flex-1" /></div>
      <div aria-hidden="true" className="col-start-1 row-start-1 row-end-7 my-5 border-y border-l border-soft" />
      <div aria-hidden="true" className="col-start-4 row-start-1 row-end-7 my-5 border-y border-r border-soft" />
    </div>
  </Frame>;
}
