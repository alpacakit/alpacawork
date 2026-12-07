import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { CheckStatus, ChecklistSummary, TaskChecklistView } from "@alpacawork/contract";
import { HEAD_MARK } from "@/components/ui/button";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { ModalSheet } from "@/components/ui/modal-sheet";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TextMark } from "@/components/ui/text-mark";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { openerChain } from "@/lib/focus-return";
import { SHEET_SHARE_RANGE } from "@/lib/sheet-motion";
import { useDeviceValue } from "@/lib/device-storage";
import { useSurfaceDocument } from "@/lib/surface";
import { watchLayerHeight } from "@/lib/scroll-away";
import { closeCheckCatalog, openCheckCatalog, useCheckCatalog } from "@/state/check-catalog";
import { checklistSheetShare, setChecklistSheetShare, sheetShare } from "@/state/sheets";
import { useNarrow } from "@/state/view-store";
import { CheckCatalogLayer } from "@/features/checks/CheckCatalog";
import { FeedTask } from "../WaitingReportActions";
import { keepPressedRow, useReaderReportPosition } from "../reading-position";
import { scrollReport } from "../scroll-report";
import { ChecklistActor, ChecklistTimeline, senderActor, timelineHasLead, useChecklistTimeline, VerdictDisc } from "./ChecklistTimeline";
import { asOf, ChecklistOf, resultRuns, standingAt, tries, useChecklistRead, type Try } from "./turn-checks";
import { useTurnWords } from "./turn-words";

type Group = TaskChecklistView["groups"][number];
type Item = Group["items"][number];
type CheckEvent = Item["events"][number];
type Sent = Extract<CheckEvent, { kind: "ok" | "ng" }>;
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
/** A mark at the head of a check's words, standing on their first line. */
export const WORDS_MARK = "mr-1 inline-flex h-lh items-center align-top";
/** Under a line of checks, what it holds when unfolded: a well, so it reads as this line's and ends before the next line starts. */
export const CHECK_WELL = "mb-2 flex flex-col gap-3 rounded-md px-3 py-2.5";

/** The task a checklist is drawn for and its project, whose list of checks its items open. `over` says which surface
 * opens the list (a phone's sheet, when it is the sheet's own list). */
const CatalogScope = createContext<{ task: string; project: string; over?: "sheet" } | null>(null);
function useCatalogScope() {
  const feed = useContext(FeedTask);
  return useContext(CatalogScope) ?? (feed && { task: feed.id, project: feed.projectId });
}

/** One read for the current checklist and every result in History that shows checks as of that result. */
export function TaskChecklist({ taskId, projectId, title, last, children }: {
  taskId: string; projectId: string; title?: string; last: string | undefined; children?: ReactNode;
}) {
  const read = useChecklistRead(taskId, last);
  const list = last === undefined ? undefined : read.data?.checklist ?? (read.isError ? undefined : null);
  return <ChecklistOf.Provider value={list}>
    {last !== undefined && (!list || list.groups.length > 0) &&
      <ChecklistDropdown taskId={taskId} projectId={projectId} title={title} read={read} last={last} />}
    {children}
  </ChecklistOf.Provider>;
}

function measureChecklist(bar: HTMLElement | null) {
  const feed = bar?.closest<HTMLElement>("[data-report-feed]");
  if (!bar || !feed || typeof ResizeObserver === "undefined") return;
  const stop = watchLayerHeight(bar, height => feed.style.setProperty("--history-checklist-room", `${height}px`));
  return () => { stop(); feed.style.removeProperty("--history-checklist-room"); };
}

/**
 * History's checklist: a bar under the task's head, whatever the width, opening to the checks. A phone opens them as a
 * sheet over the reader, as the task's own sheet does (the history behind stays where it was); a computer opens them in
 * History, under the bar (`data-checklist`), and a separate window keeps the computer's sizes.
 */
function ChecklistDropdown({ taskId, projectId, title, read, last }: {
  taskId: string; projectId: string; title?: string; read: ReturnType<typeof useChecklistRead>; last: string;
}) {
  const { t } = useTurnWords();
  const [open, setOpen] = useState(false);
  // The document is read before the width decides the surface, as Popup does: a hook cannot be left to the condition.
  const page = useSurfaceDocument();
  const phone = useNarrow() && page === document;
  const bar = useRef<HTMLElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element[]>([]);
  const id = useId();
  const registerBar = useCallback((node: HTMLElement | null) => { bar.current = node; return measureChecklist(node); }, []);
  // In History the bar's own Escape closes the dropdown; a phone's sheet brings its own.
  useEscapeLayer(open && !phone, ESCAPE_LAYER.popup, () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  });
  useEffect(() => {
    if (!open || phone || !bar.current) return;
    const box = bar.current, reader = box.closest("[data-reader-content]");
    if (!reader) return;
    const dismiss = (event: Event) => {
      if (!box.contains(event.target as Node)) setOpen(false);
    };
    reader.addEventListener("pointerdown", dismiss, true);
    reader.addEventListener("focusin", dismiss);
    return () => { reader.removeEventListener("pointerdown", dismiss, true); reader.removeEventListener("focusin", dismiss); };
  }, [open, phone]);

  const list = read.data?.checklist;
  // History has a newer version than the one held locally, and reading it failed.
  const behind = read.isError && read.data?.of !== last;
  const swap = list ? `ready:${list.groups.length}:${behind ? 1 : 0}` : read.errorUpdateCount ? "error" : "loading";
  const toggle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    // A sheet opening returns the focus to this bar: what had it when the sheet opened, and what opened it.
    if (!open && phone) opener.current = openerChain(event.currentTarget);
    setOpen(!open);
  };
  return <section data-history-checklist ref={registerBar} className="-mt-2">
    <button ref={trigger} type="button" data-checklist-toggle aria-expanded={open}
      {...phone ? { "aria-haspopup": "dialog" } : { "aria-controls": id }}
      className={`${ROW} relative z-1 min-h-9 items-center justify-between border-b border-rule bg-lit px-2.5 py-1.5 text-sm hover:bg-hover narrow:min-h-11`}
      onClick={toggle}>
      <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap font-semibold text-ink"><Icon name="review" className="size-4 flex-none text-soft" />{t("turns.checklist.heading")}</span>
      <span className="flex min-w-0 items-center gap-2 text-right text-xs text-soft">
        {list && <Tally summary={list.summary} />}<DisclosureChevron open={open} />
      </span>
    </button>
    {phone
      ? <ChecklistSheet open={open} onOpenChange={setOpen} taskId={taskId} projectId={projectId} title={title} read={read} last={last} returnTo={opener} />
      : <div data-checklist id={id} className="absolute inset-x-0 top-full">
        <DisclosureBody open={open} swap={swap} release className="mr-0 rounded-b-md pr-0 has-[[data-checklist-scroll]]:shadow-float">
          <ChecklistScroll>
            <ChecklistBody taskId={taskId} projectId={projectId} read={read} last={last} />
          </ChecklistScroll>
        </DisclosureBody>
      </div>}
  </section>;
}

/**
 * The checks a checklist shows, and the way to the list they are taken from: what History's dropdown and a phone's sheet
 * draw alike, so a check opens the same way in both.
 */
function ChecklistBody({ taskId, projectId, read, last, over }: {
  taskId: string; projectId: string; read: ReturnType<typeof useChecklistRead>; last: string; over?: "sheet";
}) {
  const { t } = useTurnWords();
  const list = read.data?.checklist;
  const failure = <ReadFailure className="my-2" error={read.error ?? undefined} what={t("turns.checklist.unread")} retry={() => read.refetch()} />;
  const behind = read.isError && read.data?.of !== last;
  const catalog = <button type="button" data-check-catalog-open aria-label={t("checkCatalog.open")} title={t("checkCatalog.open")}
    onClick={() => openCheckCatalog({ task: taskId, project: projectId, over })}
    className={`${HEAD_MARK} ms-auto inline-flex items-center justify-center text-soft hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink`}>
    <Icon name="book" className="size-4" />
  </button>;
  return <CatalogScope value={{ task: taskId, project: projectId, over }}>
    {list ? <>{behind && failure}
      <ul className="m-0 list-none p-0"><Folders list={list} shown={item => ({ item, status: item.status })} counts={list.groups.length > 1} headingAction={catalog} /></ul></>
      : <><div className="flex justify-end py-1 narrow:py-1.5">{catalog}</div>
        {read.errorUpdateCount ? failure : <RegionSkeleton shape="checklist" className="mt-2" />}</>}
  </CatalogScope>;
}

/**
 * A phone's checklist: the same checks as a sheet from the bottom, over the reader, as the task's own sheet is. It opens
 * at the height that sheet is at (a little above it), is pulled by the same grip, and closes by its ×, a press outside
 * it, Escape, a flick down or the device's Back — Back at the page's address, so the task and the History read stay as
 * they were. The list of checks opened from it stands over it, and goes with it.
 */
function ChecklistSheet({ open, onOpenChange, taskId, projectId, title, read, last, returnTo }: {
  open: boolean; onOpenChange: (open: boolean) => void; taskId: string; projectId: string; title?: string;
  read: ReturnType<typeof useChecklistRead>; last: string; returnTo: React.RefObject<readonly Element[]>;
}) {
  const { t } = useTurnWords();
  const kept = useDeviceValue(checklistSheetShare), readerShare = useDeviceValue(sheetShare);
  // A little above the reader's sheet, so a sheet over a sheet reads as two.
  const startShare = Math.min(SHEET_SHARE_RANGE[1], Math.max(SHEET_SHARE_RANGE[0], kept ?? readerShare + 0.02));
  const scroll = useChecklistScroll(open ? "history-checklist-sheet" : null);
  const list = read.data?.checklist;
  // The list of checks opened from the sheet is the sheet's page: it goes when the sheet does (so reopening the sheet
  // shows the checks, not the list a last opening went on to).
  useEffect(() => {
    if (!open) return;
    return () => { if (useCheckCatalog.getState().place?.over === "sheet") closeCheckCatalog(false); };
  }, [open]);
  return <ModalSheet open={open} onOpenChange={onOpenChange} back="step" initialFocus="title"
    label={t("turns.checklist.heading")}
    heading={<span className="flex min-w-0 flex-col">
      <span className="truncate">{t("turns.checklist.heading")}</span>
      {title && <span className="truncate text-xs font-normal text-soft">{title}</span>}</span>}
    headingClassName="border-b border-rule pb-2"
    height={{ startShare, onRest: setChecklistSheetShare }}
    subhead={list ? <Tally summary={list.summary} /> : undefined}
    returnTo={returnTo} scrollRef={scroll} scrollProps={{ "data-checklist-scroll": "", "data-checklist-sheet": "" }}
    overlay={<CheckCatalogLayer task={taskId} over="sheet" />}>
    <ChecklistBody taskId={taskId} projectId={projectId} read={read} last={last} over="sheet" />
  </ModalSheet>;
}

/**
 * The scrollport of a list of checks, held where a person pressed through the reader's reading-position owner. The owner
 * takes its scrollport once, so it is told when the port is here: a phone's sheet mounts its content a commit after it
 * opens (a Radix portal), and closes without it. `place` null leaves the list unheld (no sheet is open).
 */
function useChecklistScroll(place: string | null) {
  const scroll = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
  const stay = useCallback(() => {}, []);
  const [here, setHere] = useState(false);
  const attach = useCallback((node: HTMLDivElement | null) => { scroll.current = node; setHere(node !== null); }, []);
  useReaderReportPosition(scroll, place && here ? place : null, placing, stay);
  return attach;
}

/**
 * The dropdown's own scrollport. It holds the row a person pressed through the reader's reading-position owner, so a
 * chosen result keeps its place when the timeline above it shrinks, and the History behind the dropdown stays still.
 */
function ChecklistScroll({ children }: { children: ReactNode }) {
  const attach = useChecklistScroll("history-checklist");
  return <div ref={attach} data-checklist-scroll className="overflow-y-auto overscroll-contain rounded-b-md border-x border-b border-lit-line bg-lit px-2.5 pb-1">{children}</div>;
}

/**
 * A check as a list draws it: in the state it is drawn with, as of `at` (the record a request ended with), or as it is
 * now without it.
 */
export type Shown = { item: Item; status: CheckStatus; at?: string };
/** What is left to do first: NG, then still to check, then passed, then set aside; otherwise in the order they were added. */
const RANK = { ng: 0, unchecked: 1, ok: 2, excluded: 3 } as const satisfies Record<CheckStatus, number>;
const left = (row: Shown) => row.status === "ng" || row.status === "unchecked";

/**
 * Every list of checks, the Task's and a record's: the checks `shown` draws (none where it gives nothing), under their
 * folder's name. The folders holding something left to do come first, and in every folder what is left to do leads it.
 * `counts`: each folder says how many of its checks passed, as they are now; a record's list says that once, above it.
 */
export function Folders({ list, shown, counts = false, inWell = false, headingAction }: {
  list: TaskChecklistView; shown: (item: Item) => Shown | undefined; counts?: boolean; inWell?: boolean; headingAction?: ReactNode;
}) {
  const tagged = madeMarked(list);
  const folders = list.groups.map(group => ({ group, rows: group.items.flatMap(item => shown(item) ?? []).sort((a, b) => RANK[a.status] - RANK[b.status]) }))
    .filter(each => each.rows.length).sort((a, b) => Number(!a.rows.some(left)) - Number(!b.rows.some(left)));
  return folders.map(({ group, rows }, index) => <Folder key={group.path ?? ""} group={group} rows={rows} count={counts} senders={list.senders} tagged={tagged} inWell={inWell} headingAction={index === 0 ? headingAction : undefined} />);
}

/**
 * One count of a state in a line of counts, after the mark its checks carry in the list, a size down to stand with
 * the count's words; the words keep the colour the line gives them.
 */
export function CountOf({ status, className, children }: { status: CheckStatus; className: string; children: ReactNode }) {
  return <span className={`inline-flex items-baseline gap-0.5 whitespace-nowrap ${className}`}>
    <TextMark><Icon name={MARK[status]} className={`size-3 flex-none ${TONE[status]}`} /></TextMark>{children}</span>;
}

/** "OK 4/6  NG 1  Unchecked 1": what passed of what is to be checked, then only the counts that are there. */
function Tally({ summary }: { summary: ChecklistSummary }) {
  const { t } = useTurnWords();
  // Each count already leads with its own status mark and stays whole, wrapping cleanly between counts when narrow.
  return <span className="inline-flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-0.5 tabular-nums">
    <CountOf status="ok" className="text-ink">{t("turns.checklist.ok", { ok: summary.ok, total: counted(summary) })}</CountOf>
    {summary.ng > 0 && <CountOf status="ng" className="text-(--sent-back)">{t("turns.checklist.ng", { n: summary.ng })}</CountOf>}
    {summary.unchecked > 0 && <CountOf status="unchecked" className="text-ink">{t("turns.checklist.unchecked", { n: summary.unchecked })}</CountOf>}
    {summary.excluded > 0 && <CountOf status="excluded" className="text-muted">{t("turns.checklist.excluded", { n: summary.excluded })}</CountOf>}
  </span>;
}

function Folder({ group, rows, count, senders, tagged, inWell, headingAction }: {
  group: Group; rows: Shown[]; count: boolean; senders: Senders; tagged: boolean; inWell: boolean; headingAction?: ReactNode;
}) {
  const { t } = useTurnWords();
  return <li className="border-t border-rule first:border-t-0">
    {/* A folder is a heading under the line above it: quieter than the line, its count right beside its name. */}
    <div className="flex min-h-9 items-center gap-2 font-semibold text-soft narrow:min-h-11"><span className="min-w-0 truncate">{group.path ?? t("turns.checklist.made")}</span>
      {count && <CountOf status="ok" className="flex-none text-xs font-normal tabular-nums">{t("turns.checklist.ok", { ok: group.summary.ok, total: counted(group.summary) })}</CountOf>}{headingAction}</div>
    <ul className="m-0 list-none p-0 pb-1 pl-3">{rows.map(row => <CheckRow key={row.item.id} {...row} senders={senders} tagged={tagged} inWell={inWell} />)}</ul></li>;
}

/** Only where both kinds are on the list does marking the checks made in this task tell them apart. */
const madeMarked = (list: TaskChecklistView) =>
  new Set(list.groups.flatMap(group => group.items.map(item => item.source.kind === "catalog"))).size > 1;

/**
 * Reveal the chosen result with its comment, or the standalone result above the timeline. Use the timeline heading
 * if reopening or setting aside the check leaves no result chosen. Keep the check's name in view in either case.
 */
export function checklistOpening(well: HTMLElement) {
  return well.querySelector<HTMLElement>("[data-check-row=result][data-check-selected]")
    ?? well.querySelector<HTMLElement>("[data-check-said]")
    ?? well.querySelector<HTMLElement>("[data-check-timeline] > div")
    ?? (well.firstElementChild instanceof HTMLElement ? well.firstElementChild : undefined);
}

/**
 * One check as every list of them draws it: its mark, its words and the results it had, opened to what it holds. A
 * record draws it as it stood then (`at`): its mark, its results up to then, and opened, what set its mark then first;
 * the rest of what it holds is the check as it is. Drawn in a well (`inWell`), what it holds sits on the panel's own
 * ground so it still stands apart.
 */
function CheckRow({ item, status, at, senders, tagged, inWell }: Shown & { senders: Senders; tagged: boolean; inWell: boolean }) {
  const { t } = useTurnWords();
  const [open, setOpen] = useState(false);
  // Opened, it leads with what set its mark (now, or when the record ended), or with the result its reader picked until
  // it is closed again.
  const headRef = useRef<HTMLButtonElement>(null);
  const wellRef = useRef<HTMLDivElement>(null);
  const saidRef = useRef<HTMLParagraphElement>(null);
  const [picked, pick] = useState<number | null>(null);
  useEffect(() => {
    const head = headRef.current, well = wellRef.current;
    if (!open || !head?.closest("[data-checklist-scroll]") || !well) return;
    return scrollReport(head, { revealThrough: checklistOpening(well) ?? well });
  }, [open]);
  const all = tries(item), until = asOf(at), standing = standingAt(item, at);
  const chosen = all.find(each => each.event.seq === picked) ?? all.find(each => each.event === standing);
  const lead = chosen?.event ?? standing;
  const global = globalCheck(item.source);
  const scope = useCatalogScope();
  const reused = item.source.kind === "catalog" ? item.source.check : null;
  const timelineRead = useChecklistTimeline(scope?.task ?? null, item, open);
  // Where the current list's lead is drawn is decided from the item's own events before any timeline read, so a read
  // that comes late, fails or is retried never moves it. A record keeps its lead above the timeline, as it reads it then.
  const current = at === undefined;
  const leadInTimeline = current && lead !== null && lead.kind !== "added" && timelineHasLead(item, all);
  const sayLead = lead !== null && !leadInTimeline;
  const swap = `${timelineRead.status}:${timelineRead.data?.entries.length ?? 0}:${timelineRead.isError ? 1 : 0}:${lead?.seq ?? ""}`;
  return <li>
    {/* Its results stay where they were as the line unfolds to its whole text (CHECK_LINE). */}
    <button ref={headRef} type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); if (open) pick(null); setOpen(!open); }} className={CHECK_LINE}>
      <CheckMark status={status} />
      {/* Most checks are reused ones; those made in this task lead their words with a mark, wherever their folder, so the
          words keep the line's width and the mark is read with them. */}
      {/* Its results stand beside its words, or on a phone under them, so the words keep the line's width; the current list
          puts them under the words, where the latest round at the end reads with the run it came from. */}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-start gap-2 narrow:flex-col narrow:gap-0.5">
          <span className={`min-w-0 flex-1 ${open ? "break-words" : "line-clamp-2 break-words"} ${status === "excluded" ? "text-muted line-through" : "text-ink"}`}>{tagged && item.source.kind !== "catalog" && <MadeMark />}{item.text}</span>
          {!current && <Runs item={item} at={at} />}
        </span>
        {current && <ResultTrail results={all} status={status} />}
      </span>
      <span className="flex h-lh flex-none items-center"><DisclosureChevron open={open} /></span></button>
    {/* Unfolded, what the line holds sits in a well under it, its words in line with the line's own, so it reads as this
        line's and ends before the next line starts. A record first says the result that set its mark, whole; the current
        list says it in its timeline row. Then every result as a row to read any of them in its place, then what it asks
        and where it comes from. */}
    <DisclosureBody open={open} swap={swap} release className="mr-0 pr-0"><div ref={wellRef} className={`${CHECK_WELL} ml-3 ${inWell ? "bg-raised" : "bg-well"}`}>
      {sayLead && lead && <Said saidRef={saidRef} event={lead} n={chosen?.n} after={Date.parse(lead.at) > until} senders={senders} />}
      <ChecklistTimeline taskId={scope?.task ?? null} item={item} timelineRead={timelineRead} senders={senders} inWell={inWell} saidRef={saidRef} all={all} until={until} shown={lead} pick={pick}
        first={!sayLead} detailBody={current ? event => <ResultBody event={event} /> : undefined}
        leadPlacement={current ? (leadInTimeline ? "timeline" : "above") : "record"} />
      {/* Moved from a done condition, the pass condition is the line itself: said once, on the line. */}
      {(item.pass.trim() !== item.text.trim() || item.reason) && <div className="flex flex-col gap-3 border-t border-rule pt-3">
        {item.pass.trim() !== item.text.trim() && <Part label={t("turns.checklist.pass")}><p className="m-0 whitespace-pre-wrap text-ink">{item.pass}</p></Part>}
        {item.reason && <Part label={t("turns.checklist.reasonLabel")}><p className="m-0 whitespace-pre-wrap text-ink">{item.reason}</p></Part>}</div>}
      {/* How it is checked and where it comes from, as small print under the rest: each named beside what it says. */}
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        {/* A check that follows a global one is checked its global way, and this project's own way under it. */}
        <dt className="text-soft">{t("turns.checklist.howLabel")}</dt>
        <dd className="m-0 flex min-w-0 flex-col text-ink"><span>{t(`turns.checklist.how.${item.how}`)}</span>
          {global && item.howText && <span className="whitespace-pre-wrap">{t("turns.checklist.howHere", { how: item.howText })}</span>}
          {global && item.command && <>{!item.howText && <span>{t("turns.checklist.howHereCommand")}</span>}
            <code className="font-mono wrap-anywhere whitespace-pre-wrap">{item.command}</code></>}</dd>
        {/* A reused one by its number, opening it in the list of checks, or what this task's own was made from. */}
        <dt className="text-soft">{t("turns.checklist.sourceLabel")}</dt>
        <dd className="m-0 flex min-w-0 flex-col items-start text-ink">
          {reused && scope
            ? <button type="button" onClick={() => openCheckCatalog({ ...scope, check: reused, path: item.path })}
                className="-mx-1 rounded-sm px-1 text-left underline underline-offset-2 hover:bg-hover narrow:-my-3.5 narrow:py-3.5">{sourceWords(item.source, t)}</button>
            : <span>{sourceWords(item.source, t)}</span>}
          {global && global !== (item.source.kind === "catalog" ? item.source.check : undefined) && <span className="text-soft">{t("turns.checklist.follows", { check: global })}</span>}</dd>
      </dl>
    </div></DisclosureBody></li>;
}

/** The rule beside what was said: the colour of the result it is. */
const SAID_RULE = { ok: "border-done", ng: "border-(--sent-back)" } as const;

/**
 * What a check's opened part leads with: one event, whole. A result is named by which of the item's results it was
 * ("Result 3: NG"), then when and who sent it, and in a record whether it came after the request (`after`); what was done
 * to the item itself (added, reopened, set aside) by what it was.
 */
function Said({ event, n, after, senders, saidRef }: { saidRef: React.RefObject<HTMLParagraphElement | null>; event: CheckEvent; n: number | undefined; after: boolean; senders: Senders }) {
  const { t, clock } = useTurnWords();
  const actor = senderActor(event.run, senders);
  const sent = event.kind === "ok" || event.kind === "ng" ? event : null;
  const what = sent ? t(`turns.checklist.status.${sent.kind}`) : t(`turns.checklist.event.${event.kind}`);
  return <div data-check-said className={`flex min-w-0 flex-col gap-1 border-l-2 pl-3 ${sent ? SAID_RULE[sent.kind] : "border-rule"}`}>
    <p ref={saidRef} tabIndex={-1} className="checklist-destination m-0 flex flex-wrap items-baseline gap-x-2 rounded-sm focus-visible:outline-2">
      <span className={sent ? `font-semibold ${TONE[sent.kind]}` : "text-ink"}>{sent && n ? t("turns.checklist.nth", { n, what }) : what}</span>
      <span className="text-xs text-soft tabular-nums">{clock(event.at)}</span>
      {(actor || event.run) && <span className="text-xs text-soft">{actor ? <ChecklistActor actor={actor} /> : event.run}</span>}
      {sent && sent.detail.via !== "ok" && sent.detail.via !== "ng" && <span className="text-xs text-soft">{t(`turns.checklist.via.${sent.detail.via}`)}</span>}
      {after && <span className="text-xs text-soft">{t("turns.checklist.afterThis")}</span>}</p>
    {sent && <ResultBody event={sent} via={false} />}
  </div>;
}

/**
 * What a result says beyond its verdict: how it was sent, a test's command and outcome, and what was found, whole. Said
 * once, either under the lead or in the timeline row a person chose, so a result is never read twice.
 */
function ResultBody({ event, via = true }: { event: Sent; via?: boolean }) {
  const { t } = useTurnWords();
  const { detail } = event;
  const trial = detail.trial;
  return <>
    {via && detail.via !== "ok" && detail.via !== "ng" && <p className="m-0 text-xs text-soft">{t(`turns.checklist.via.${detail.via}`)}</p>}
    {trial && <p className="m-0 flex flex-wrap gap-x-2 text-xs text-soft"><code className="font-mono wrap-anywhere whitespace-pre-wrap text-ink">{shellCommand(trial.argv)}</code>
      <span className="whitespace-nowrap">{t("turns.checklist.exit", { code: detail.exitCode })}</span>
      <span>{trial.commit ? t("turns.checklist.commit", { commit: trial.commit.slice(0, 7) }) : t("turns.checklist.noCommit")}</span>
      <span className={trial.dirty === true ? "font-semibold text-ink" : undefined}>{t(trial.dirty === null ? "turns.checklist.dirtyUnknown" : trial.dirty ? "turns.checklist.dirty" : "turns.checklist.clean")}</span></p>}
    {!trial && detail.exitCode !== undefined && <p className="m-0 text-xs text-soft">{t("turns.checklist.exit", { code: detail.exitCode })}</p>}
    {detail.note && <p className="m-0 whitespace-pre-wrap text-ink">{detail.note}</p>}
  </>;
}

/** The last results a check's line shows; every one of them is in its opened part. */
const SHOWN_RUNS = 3;
/**
 * At the end of a check's line, once it was sent back and had more than one result: each in its state's colour, in the
 * order they came, "NG ×2 → OK", so how many tries it took to pass reads without opening it. One result alone is its
 * mark's already, and passes alone ("OK ×2") would read as passing on the second try.
 */
function Runs({ item, at }: { item: Item; at?: string }) {
  const { t } = useTurnWords();
  const runs = resultRuns(item, at);
  if (runs.reduce((sum, run) => sum + run.n, 0) < 2 || !runs.some(run => run.kind === "ng")) return null;
  const cut = Math.max(0, runs.length - SHOWN_RUNS);
  return <span data-check-runs className="flex min-h-lh flex-none items-center gap-x-1 text-xs whitespace-nowrap tabular-nums">
    {cut > 0 && <span aria-hidden className="text-muted">…</span>}
    {runs.slice(cut).map((run, index) => <span key={cut + index}>
      {index + cut > 0 && <span className="text-muted"><span aria-hidden>→ </span><span className="sr-only">, </span></span>}
      <span className={TONE[run.kind]}>{run.n > 1 ? t("turns.checklist.times", { what: t(`turns.checklist.status.${run.kind}`), n: run.n }) : t(`turns.checklist.status.${run.kind}`)}</span></span>)}</span>;
}

/** How many of a current line's earlier results stand under its words: the tail, with … for the rest. */
const SHOWN_TRAIL = 5;
/**
 * Under a current check's words, each result it had in the order they came, with how many and what the latest was at the
 * end. A single result is the line's mark already, and an item still to check or set aside is not repainted by a past
 * verdict: the line keeps the state the checklist gives it.
 */
function ResultTrail({ results, status }: { results: Try[]; status: CheckStatus }) {
  const { t } = useTurnWords();
  const latest = results.at(-1);
  if (!latest || results.length < 2 || (status !== "ok" && status !== "ng")) return null;
  const earlier = results.slice(0, -1);
  const cut = Math.max(0, earlier.length - SHOWN_TRAIL);
  return <span data-check-trail className="flex min-h-lh min-w-0 flex-wrap items-center gap-x-1 gap-y-1 text-xs whitespace-nowrap tabular-nums">
    {cut > 0 && <span aria-hidden className="text-muted">…</span>}
    {earlier.slice(cut).map(({ event, n }) => <span key={event.seq} className="flex flex-none items-center gap-1">
      <VerdictDisc kind={event.kind} ground="ring-lit text-lit" />
      <span className="sr-only">{t("turns.checklist.timeline.nthResult", { n, what: t(`turns.checklist.status.${event.kind}`) })}</span>
      {n !== latest.n - 1 && <span aria-hidden className="w-1 border-t border-line" />}
    </span>)}
    <span className="inline-flex flex-none items-center gap-1">
      <span aria-hidden className="text-muted">→</span>
      <span data-check-latest className={`inline-flex items-center gap-1 rounded-full border border-lit-line bg-well py-0.5 ps-1 pe-2 font-semibold ${TONE[latest.event.kind]}`}>
        <VerdictDisc kind={latest.event.kind} ground="ring-well text-well" />
        {t("turns.checklist.timeline.nthResult", { n: latest.n, what: t(`turns.checklist.status.${latest.event.kind}`) })}
      </span>
    </span>
  </span>;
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
  return <span className={`${WORDS_MARK} text-soft`} title={t("turns.checklist.made")}><Icon name="madeHere" className="size-3.5" />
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

/** Words a shell reads as its own syntax where a command starts, so typed bare there they would not run as the test did. */
const RESERVED = new Set(["!", "[[", "]]", "{", "}", "case", "coproc", "do", "done", "elif", "else", "esac", "fi", "for", "function", "if", "in", "select", "then", "time", "until", "while"]);
/**
 * A test's command as a shell would need it typed to run the same: spaces and empty arguments keep their bounds, and a
 * command named like a reserved word or an assignment (`name=value`) is quoted so it still runs as the command.
 */
export const shellCommand = (argv: readonly string[]) => argv.map((word, at) =>
  /^[\w@%+=:,./-]+$/u.test(word) && !(at === 0 && (RESERVED.has(word) || word.includes("="))) ? word : `'${word.replaceAll("'", "'\\''")}'`).join(" ");
