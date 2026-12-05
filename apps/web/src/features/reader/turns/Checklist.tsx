import { createContext, memo, useContext, useState, type ReactNode } from "react";
import type { CheckStatus, ChecklistSummary, TaskChecklistView } from "@alpacawork/contract";
import { HEAD_MARK } from "@/components/ui/button";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TextMark } from "@/components/ui/text-mark";
import { agentModelName } from "@/domain/agent-label";
import { openCheckCatalog } from "@/state/check-catalog";
import { FeedTask } from "../WaitingReportActions";
import { keepPressedRow } from "../reading-position";
import { useChecklistRead, type Result } from "./turn-checks";
import { useTurnWords } from "./turn-words";

type Group = TaskChecklistView["groups"][number];
type Item = Group["items"][number];
type Event = Item["events"][number];
type Senders = TaskChecklistView["senders"];

/** An item's state in the colour the rest of the screen gives it: passed, sent back, still to check, set aside. */
const TONE = { ok: "text-done", ng: "text-(--sent-back)", unchecked: "text-ink", excluded: "text-muted" } as const satisfies Record<CheckStatus, string>;
/** Drawn as one family with the task states (done, to do): a ring, and what became of the check inside it. */
const MARK = { ok: "done", ng: "failed", unchecked: "todo", excluded: "setAside" } as const satisfies Record<CheckStatus, IconName>;
/** What is to be checked: everything but what was set aside. */
const counted = (summary: ChecklistSummary) => summary.ok + summary.ng + summary.unchecked;
const ROW = "group/row flex w-full min-w-0 gap-2 text-left hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink";
/**
 * A line of a list of checks (a Task's, or the list of checks to reuse), pressed whole to unfold: each part sits on the
 * first line of the words, so a line that unfolds to its whole text keeps its marks where they were; the padding centres
 * one line in the row's height.
 */
export const CHECK_LINE = `${ROW} items-start py-[calc((--spacing(8)-1lh)/2)] text-soft narrow:py-[calc((--spacing(11)-1lh)/2)]`;
/** Under a line of checks, what it holds when unfolded: a well, so it reads as this line's and ends before the next line starts. */
export const CHECK_WELL = "mb-2 flex flex-col gap-3 rounded-md px-3 py-2.5";

/** The task a checklist is drawn for and its project, whose list of checks its items open. */
const CatalogScope = createContext<{ task: string; project: string } | null>(null);
function useCatalogScope() {
  const feed = useContext(FeedTask);
  return useContext(CatalogScope) ?? (feed && { task: feed.id, project: feed.projectId });
}

/**
 * The Task's checklist on its Context page, under its goal: how far its checks are beside its heading, then every folder
 * and check, each opened to its pass condition and every result sent to it. `last`: the checklist's last event History
 * says; nothing stands while the Task has no checklist.
 */
export const TaskChecklist = memo(function TaskChecklist({ taskId, projectId, last }: { taskId: string; projectId: string; last: string | undefined }) {
  const { t } = useTurnWords();
  const read = useChecklistRead(taskId, last);
  if (last === undefined) return null;
  const list = read.data?.checklist;
  if (list && !list.groups.length) return null;
  const failure = <ReadFailure className="mt-2" error={read.error ?? undefined} what={t("turns.checklist.unread")} retry={() => read.refetch()} />;
  // What is held is older than what History says, and reading it again failed: the counts may no longer hold.
  const behind = read.isError && read.data?.of !== last;
  // The room over it is its heading's, as over the page's other headings: a line of the heading's own height. Beside the
  // heading, the list of every check its items can be taken from, its press reaching past the line without making it taller.
  return <CatalogScope value={{ task: taskId, project: projectId }}><section data-checklist>
    <div className="mt-type-section flex items-center gap-2 text-md [section:first-child>&]:mt-0">
      <h3 className="m-0 flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 text-md font-semibold">{t("turns.checklist.title")}{list && <span className="text-xs font-normal text-soft"><Tally summary={list.summary} /></span>}</h3>
      <button type="button" data-check-catalog-open aria-label={t("checkCatalog.open")} title={t("checkCatalog.open")}
        onClick={() => openCheckCatalog({ task: taskId, project: projectId })}
        className={`${HEAD_MARK} -my-[calc((--spacing(8)-1lh)/2)] -me-1.5 inline-flex items-center justify-center text-soft hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink`}>
        <Icon name="book" className="size-4" /></button></div>
    {list ? <>{behind && failure}
      <ul className="m-0 mt-2 list-none border-y border-rule p-0 py-1">{openFirst(list.groups).map(group => <Folder key={group.path ?? ""} group={group} alone={list.groups.length === 1} senders={list.senders} tagged={madeMarked(list)} />)}</ul></>
      : read.errorUpdateCount ? failure : <RegionSkeleton shape="checklist" className="mt-2" />}
  </section></CatalogScope>;
});

/** What is left to do first: NG, then still to check, then passed, then set aside; otherwise in the order they were added. */
const RANK = { ng: 0, unchecked: 1, ok: 2, excluded: 3 } as const satisfies Record<CheckStatus, number>;
/** The folders holding something left to do come first, and in every folder what is left to do leads it. */
export function openFirst(groups: readonly Group[]): Group[] {
  const sorted = groups.map(group => ({ ...group, items: [...group.items].sort((a, b) => RANK[a.status] - RANK[b.status]) }));
  const open = (group: Group) => group.summary.ng + group.summary.unchecked > 0 ? 0 : 1;
  return sorted.sort((a, b) => open(a) - open(b));
}

/**
 * One count of a state in a line of counts, after the mark its checks carry in the list, a size down to stand with
 * the count's words; the words keep the colour the line gives them.
 */
export function CountOf({ status, className, children }: { status: CheckStatus; className: string; children: ReactNode }) {
  return <span className={`inline-flex items-baseline gap-0.5 whitespace-nowrap ${className}`}>
    <TextMark><Icon name={MARK[status]} className={`size-3 flex-none ${TONE[status]}`} /></TextMark>{children}</span>;
}

/** "OK 4/6 · NG 1 · Unchecked 1": what passed of what is to be checked, then only the counts that are there. */
function Tally({ summary }: { summary: ChecklistSummary }) {
  const { t } = useTurnWords();
  const parts = [
    <CountOf key="ok" status="ok" className="text-ink">{t("turns.checklist.ok", { ok: summary.ok, total: counted(summary) })}</CountOf>,
    summary.ng > 0 && <CountOf key="ng" status="ng" className="text-(--sent-back)">{t("turns.checklist.ng", { n: summary.ng })}</CountOf>,
    summary.unchecked > 0 && <CountOf key="unchecked" status="unchecked" className="text-ink">{t("turns.checklist.unchecked", { n: summary.unchecked })}</CountOf>,
    summary.excluded > 0 && <CountOf key="excluded" status="excluded" className="text-muted">{t("turns.checklist.excluded", { n: summary.excluded })}</CountOf>,
  ].filter(Boolean);
  // Each count stays whole and the line wraps between them where a language's words do not fit the width.
  return <span className="min-w-0 tabular-nums">{parts.flatMap((part, at) => at ? [<span key={`dot${at}`} className="text-muted">{t("turns.checklist.dot")}</span>, part] : [part])}</span>;
}

/** `alone`: the only folder, whose count is the heading's already. */
function Folder({ group, alone, senders, tagged }: { group: Group; alone: boolean; senders: Senders; tagged: boolean }) {
  const { t } = useTurnWords();
  return <li className="border-t border-rule first:border-t-0">
    {/* A folder is a heading under the line above it: quieter than the line, its count right beside its name. */}
    <div className="flex min-h-9 items-center gap-2 font-semibold text-soft narrow:min-h-11"><span className="min-w-0 truncate">{group.path ?? t("turns.checklist.made")}</span>
      {!alone && <CountOf status="ok" className="flex-none text-xs font-normal tabular-nums">{t("turns.checklist.ok", { ok: group.summary.ok, total: counted(group.summary) })}</CountOf>}</div>
    <ul className="m-0 list-none p-0 pb-1 pl-3">{group.items.map(item => <CheckRow key={item.id} item={item} senders={senders} tagged={tagged} />)}</ul></li>;
}

/** Only where both kinds are on the list does marking the checks made in this task tell them apart. */
export const madeMarked = (list: TaskChecklistView) =>
  new Set(list.groups.flatMap(group => group.items.map(item => item.source.kind === "catalog"))).size > 1;

/**
 * One check as every list of them draws it: its mark, its words and how often it was sent back, opened to what it holds.
 * A record shows a check with the result it had then (`sent`), or the state it was left in (`then`): its mark, and under its words when and what was said, in
 * place of a count that may have grown since; what it holds is the check as it is. Drawn in a well (`inWell`), what it
 * holds sits on the panel's own ground so it still stands apart.
 */
export function CheckRow({ item, senders, tagged, sent, then, inWell = false }: { item: Item; senders: Senders; tagged: boolean; sent?: Result; /** The state it had in a record, with no result sent to it then. */ then?: CheckStatus; inWell?: boolean }) {
  const { t } = useTurnWords();
  const status = sent?.event.kind ?? then ?? item.status;
  const [open, setOpen] = useState(false);
  const global = globalCheck(item.source);
  const scope = useCatalogScope();
  const reused = item.source.kind === "catalog" ? item.source.check : null;
  return <li>
    <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className={CHECK_LINE}>
      <CheckMark status={status} />
      {/* Most checks are reused ones; those made in this task lead their words with a mark, wherever their folder, so the
          words keep the line's width and the mark is read with them. */}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={`${open ? "break-words" : "line-clamp-2 break-words"} ${status === "excluded" ? "text-muted line-through" : "text-ink"}`}>{tagged && item.source.kind !== "catalog" && <MadeMark />}{item.text}</span>
        {sent && <SaidLine sent={sent} />}</span>
      {/* On the line only while it is sent back; how often it was before is told with its log. */}
      {status === "ng" && !sent && <span className="flex h-lh flex-none items-center"><span className="text-xs tabular-nums text-(--sent-back)">{t("turns.checklist.ngs", { n: item.ngs })}</span></span>}
      <span className="flex h-lh flex-none items-center"><DisclosureChevron open={open} /></span></button>
    {/* Unfolded, what the line holds sits in a well under it, its words in line with the line's own, so it reads as this
        line's and ends before the next line starts. Each part is named above what it says. */}
    <DisclosureBody open={open}><div className={`${CHECK_WELL} ml-3 ${inWell ? "bg-raised" : "bg-well"}`}>
      {/* Moved from a done condition, the pass condition is the line itself: said once, on the line. */}
      {item.pass.trim() !== item.text.trim() && <Part label={t("turns.checklist.pass")}><p className="m-0 whitespace-pre-wrap text-ink">{item.pass}</p></Part>}
      {/* A check that follows a global one is checked its global way, and this project's own way under it, in one part. */}
      <Part label={t("turns.checklist.howLabel")}><p className="m-0 text-ink">{t(`turns.checklist.how.${item.how}`)}</p>
        {global && item.howText && <p className="m-0 whitespace-pre-wrap text-ink">{t("turns.checklist.howHere", { how: item.howText })}</p>}
        {global && item.command && <>{!item.howText && <p className="m-0 text-ink">{t("turns.checklist.howHereCommand")}</p>}
          <code className="font-mono wrap-anywhere whitespace-pre-wrap text-ink">{item.command}</code></>}</Part>
      {/* Where the check comes from, before its record runs long: a reused one by its number, opening it in the list of
          checks, or what this task's own was made from. */}
      <Part label={t("turns.checklist.sourceLabel")}>
        {reused && scope
          ? <p className="m-0"><button type="button" onClick={() => openCheckCatalog({ ...scope, check: reused, path: item.path })}
              className="-mx-1 rounded-sm px-1 text-left text-ink underline underline-offset-2 hover:bg-hover narrow:-my-2.5 narrow:py-2.5">{sourceWords(item.source, t)}</button></p>
          : <p className="m-0 text-ink">{sourceWords(item.source, t)}</p>}
        {global && global !== (item.source.kind === "catalog" ? item.source.check : undefined) && <p className="m-0 text-soft">{t("turns.checklist.follows", { check: global })}</p>}</Part>
      {item.reason && <Part label={t("turns.checklist.reasonLabel")}><p className="m-0 whitespace-pre-wrap text-ink">{item.reason}</p></Part>}
      <Part label={<>{t("turns.checklist.log")}{item.ngs > 0 && <span className="ml-2 tabular-nums">{t("turns.checklist.ngs", { n: item.ngs })}</span>}</>}>
        {/* The times make a column of their own, so each result and its words start at one edge; a time with its date
            folds within the column rather than narrowing every line beside it. */}
        <ol className="m-0 grid list-none grid-cols-[fit-content(--spacing(18))_minmax(0,1fr)] gap-x-3 gap-y-2 p-0">{[...item.events].reverse().map(event => <Sent key={event.seq} event={event} senders={senders} />)}</ol></Part>
    </div></DisclosureBody></li>;
}

/** Under a check's words in a record, the result it had then: when, and what was said on one line. */
function SaidLine({ sent }: { sent: Result }) {
  const { clock } = useTurnWords();
  const note = sent.event.detail.note;
  return <span className="flex min-w-0 gap-2 text-xs"><span className="flex-none tabular-nums">{clock(sent.event.at)}</span>
    {note && <span className="line-clamp-1 min-w-0 break-words whitespace-pre-wrap">{note}</span>}</span>;
}

/** A check's state as every list of checks draws it: its mark on the first line of the words, and its state in words for a reader. */
function CheckMark({ status }: { status: CheckStatus }) {
  const { t } = useTurnWords();
  return <><span className={`flex h-lh flex-none items-center ${TONE[status]}`}><Icon name={MARK[status]} className="size-4" /></span>
    <span className="sr-only">{t(`turns.checklist.status.${status}`)}</span></>;
}

/** The mark of a check made only for this task, not taken from the list of checks, at the head of its words. */
function MadeMark() {
  const { t } = useTurnWords();
  return <span className="mr-1 inline-flex h-lh items-center align-top text-soft" title={t("turns.checklist.made")}><Icon name="madeHere" className="size-3.5" />
    <span className="sr-only">{t("turns.checklist.made")}</span></span>;
}

/** Where a check comes from, in the words a reader knows: a reused check by its number, or made in this task and from what. */
function sourceWords(source: Item["source"], t: ReturnType<typeof useTurnWords>["t"]) {
  switch (source.kind) {
    case "catalog": return t(source.project === null ? "turns.checklist.source.global" : "turns.checklist.source.catalog", { check: source.check });
    case "none": return t("turns.checklist.source.none");
    default: return t(`turns.checklist.source.${source.kind}`);
  }
}

/** One part of an unfolded line: its name, then what it says. */
export function Part({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-1"><p className="m-0 text-soft">{label}</p>{children}</div>;
}

/** The global check an item follows: the one its project check follows, or the check itself when it was taken from the global list. */
export const globalCheck = (source: Item["source"]) =>
  source.kind !== "catalog" ? undefined : source.global?.check ?? (source.project === null ? source.check : undefined);

/** One event of an item: when, who sent it, what it said, and for a test the run it was. One that did not count is shown so. */
function Sent({ event, senders }: { event: Event; senders: Senders }) {
  const { t, clock } = useTurnWords();
  const who = useSender(event.run, senders);
  const sent = event.kind === "ok" || event.kind === "ng";
  const what = sent ? t(`turns.checklist.status.${event.kind}`) : t(`turns.checklist.event.${event.kind}`);
  // A result stands out in its state's colour; what was done to the item itself (added, reopened, set aside) reads as plain words.
  const tone = event.uncounted ? "text-soft" : event.kind === "ok" ? "font-semibold text-done" : event.kind === "ng" ? "font-semibold text-(--sent-back)" : "text-soft";
  const detail = sent ? event.detail : undefined;
  const trial = detail?.trial;
  const said = detail && !trial && detail.exitCode !== undefined;
  return <li className="col-span-2 grid grid-cols-subgrid">
    <span className="tabular-nums text-soft">{clock(event.at)}</span>
    <div className="flex min-w-0 flex-col">
      <span className="flex flex-wrap items-baseline gap-x-2"><span className={`${tone} ${event.uncounted ? "line-through" : ""}`}>{what}</span>
        {who && <span className="text-soft">{who}</span>}
        {detail && detail.via !== "ok" && detail.via !== "ng" && <span className="text-soft">{t(`turns.checklist.via.${detail.via}`)}</span>}
        {event.uncounted && <span className="text-soft">{t(`turns.checklist.uncounted.${event.uncounted}`)}</span>}</span>
      {trial && <span className="flex flex-wrap gap-x-2 text-soft"><code className="font-mono wrap-anywhere whitespace-pre-wrap text-ink">{shellCommand(trial.argv)}</code>
        <span className="whitespace-nowrap">{t("turns.checklist.exit", { code: detail.exitCode })}</span>
        <span>{trial.commit ? t("turns.checklist.commit", { commit: trial.commit.slice(0, 7) }) : t("turns.checklist.noCommit")}</span>
        <span className={trial.dirty === true ? "font-semibold text-ink" : undefined}>{t(trial.dirty === null ? "turns.checklist.dirtyUnknown" : trial.dirty ? "turns.checklist.dirty" : "turns.checklist.clean")}</span></span>}
      {said && <span className="text-soft">{t("turns.checklist.exit", { code: detail.exitCode })}</span>}
      {detail?.note && <span className="mt-0.5 whitespace-pre-wrap text-ink">{detail.note}</span>}
    </div>
  </li>;
}

/** Words a shell reads as its own syntax where a command starts, so typed bare there they would not run as the test did. */
const RESERVED = new Set(["!", "[[", "]]", "{", "}", "case", "coproc", "do", "done", "elif", "else", "esac", "fi", "for", "function", "if", "in", "select", "then", "time", "until", "while"]);
/**
 * A test's command as a shell would need it typed to run the same: spaces and empty arguments keep their bounds, and a
 * command named like a reserved word or an assignment (`name=value`) is quoted so it still runs as the command.
 */
export const shellCommand = (argv: readonly string[]) => argv.map((word, at) =>
  /^[\w@%+=:,./-]+$/u.test(word) && !(at === 0 && (RESERVED.has(word) || word.includes("="))) ? word : `'${word.replaceAll("'", "'\\''")}'`).join(" ");

/** Who sent an event, as the Run was launched: its seat then and its model. */
function useSender(run: string | null, senders: Senders): string | null {
  const { t } = useTurnWords();
  if (!run) return null;
  const found = senders[run];
  if (!found) return run;
  const seat = found.role === "owner" ? t("reportFeed.row.party.self") : t("reportFeed.row.party.member");
  return `${seat} ${agentModelName(found.modelId, found.effort, found.agent).full}`;
}
