import { createContext, memo, useContext, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { LiveWorkingTurnDTO } from "@alpacawork/contract/control";
import type { TurnHead, TurnVerdict, TurnWork as TurnWorkDTO } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron, onArrival } from "@/components/ui/disclosure";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
import { RegionSkeleton, turnWorkRoom, useWaitFrom, workLineRoom } from "@/components/ui/skeleton";
import { useWorkspaceInfo } from "@/data/queries";
import { useOfflineShown } from "@/data/reach";
import { readQuery } from "@/data/read-model";
import { turnResources, useKeptUp } from "@/data/turns";
import { tokenText } from "@/domain/tokens";
import { adopted, listedSeats, notUsed, workItems } from "@/domain/history-turns";
import type { HistoryRow } from "@/domain/history-rows";
import { reducedMotion } from "@/lib/motion";
import { Rising } from "@/components/ui/rising";
import type { MarkdownTask } from "../MarkdownBody";
import { keepPressedRow, noteExplicitScroll } from "../reading-position";
import { FIGURES, LiveSeats, rowKeys, rowsOf, Tallies, tallyOf } from "./TurnAgents";
import { TurnFlow } from "./TurnFlow";
import { latestReportKeysByPerson } from "./LiveWork";
import { useTurnWords } from "./turn-words";
import { TurnVerdicts } from "./TurnVerdict";

/** Whether a turn's work stands open: folded (null), or open with everyone's work in it. */
export type WorkOpen = string | null;
export const EVERYONE = "@all";

/** The last live detail drawn by this History, available while its finished turn is first read. */
export const LastLiveTurn = createContext<LiveWorkingTurnDTO | null>(null);

/** What was pressed in the work stays where it was pressed; a part that takes its own button away is held by its row. */
export const held = (event: MouseEvent<HTMLElement>) => {
  const at = event.target as HTMLElement;
  if (at.closest("[data-lane-head]")) return;
  const row = at.closest<HTMLElement>("[data-turn-whole], [data-turn-detail]") ? at.closest<HTMLElement>("li") : at.closest<HTMLElement>("button");
  if (row) keepPressedRow(row);
};
/** What was opened under a press comes into view once it has opened: the pressed thing goes up by as much as what it opened lies below the column's end, and no further than half the column. */
const reveal = (row: HTMLElement) => onArrival(row.nextElementSibling, () => {
  const area = row.closest<HTMLElement>("[data-reader-content]"), opened = row.nextElementSibling;
  if (!area || !opened) return;
  const box = area.getBoundingClientRect();
  const below = Math.min(opened.getBoundingClientRect().bottom - box.bottom + 24, row.getBoundingClientRect().top - (box.top + box.height * 0.5));
  if (below > 0) {
    noteExplicitScroll(area);
    area.scrollBy({ top: below, behavior: reducedMotion() ? "auto" : "smooth" });
  }
});

export type TurnWorkProps = { /** It stands under the report or question it produced (and that record's verdicts stay there). */ hang?: boolean; turnKey: string; /** The address of what the turn ended on, shown right above its work. */ result?: string; head: TurnHead; /** Live detail delivered with History while this turn still has an active or queued Run. */ liveWork?: TurnWorkDTO | null; records: readonly HistoryRow[]; open: WorkOpen; /** True when the user explicitly folded this turn's work, preventing open detail rows from reopening it. */ explicitClosed?: boolean; /** Explicit per-row open/closed states inside this turn's work, owned by the caller. */ rowStates: ReadonlyMap<string, boolean>; /** Live person rows opened in the working card for this turn, carried over into their latest reports on handoff. */ openPeople?: ReadonlySet<string>; onRowOpenChange: (turnKey: string, rowKey: string, open: boolean) => void; /** A record of it the URL names, opened with its words. */ named: string | null; setOpen: (turn: string, open: WorkOpen) => void; task: MarkdownTask; onFollow: (id: string) => void };

/**
 * A turn's work as far as it is held, never read for it: what its verdicts say comes from the read the work itself makes
 * (useTurnWork), so they ask nothing of their own. undefined: it has work not read yet (so what it
 * says is still to come); null: it has none, or its read ended without it.
 */
export function useHeldTurnWork(task: string, turn: string, worked: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  const held = useQuery({ ...turnResources.work(root, task, turn), enabled: false });
  return worked ? (held.data ? held.data.work : held.isError ? null : undefined) : null;
}

/**
 * A turn's result taken as it is, with nothing more to say of it: every verdict adopted it, and none leads on to the
 * record it was taken on (VerdictCompletion). Its record says so itself, as a mark (ReportFeed's TakenWord and the check
 * on its rail), and no line of who took it stands under it: whoever pressed it, the result is the one taken.
 */
export const plainlyAdopted = (verdicts: readonly TurnVerdict[] | undefined) => !!verdicts?.length
  && verdicts.every(verdict => adopted(verdict) && !(verdict.origin === "own_done" && verdict.source && verdict.actorTask));
/** Whether the result of the turn a record ended is plainly adopted (plainlyAdopted), as far as its work is held. */
export function useTakenAsIs(task: string, turn: string | null, head: TurnHead | null | undefined) {
  return plainlyAdopted(useHeldTurnWork(task, turn ?? "", !!turn && !!head && head.seats > 0)?.verdicts);
}

/** How a turn's result was answered, under the record it was answered on, when the work hangs elsewhere (under its result). */
export const HeldVerdicts = memo(function HeldVerdicts({ task, turn, head, result }: { task: string; turn: string; head: TurnHead; result?: string }) {
  const { t } = useTurnWords();
  const verdicts = useHeldTurnWork(task, turn, head.seats > 0)?.verdicts;
  return verdicts?.length && !plainlyAdopted(verdicts) ? <TurnVerdicts verdicts={verdicts} byOf={verdict => verdictBy(verdict, t)} result={result} taskId={task} /> : null;
});
const verdictBy = (verdict: TurnVerdict, t: ReturnType<typeof useTurnWords>["t"]) => verdict.by === "asker" ? t("reportFeed.row.party.parent") : verdict.by === "coordinator" ? t("reportFeed.row.party.coordinator") : verdict.by === "user" ? t("reportFeed.row.party.you") : null;

/** One turn's work as it is read and opened, wherever it stands: in its turn, or in the card of the work going on. Absent, nothing is read. */
export function useTurnWork(turn: TurnWorkProps | null, box: RefObject<HTMLDivElement | null>, inView = false, liveWork?: TurnWorkDTO | null) {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  const { turnKey = "", head, records = NONE, open = null, explicitClosed = false, rowStates = NO_ROW_STATES, openPeople, onRowOpenChange, named = null, setOpen, task, onFollow } = turn ?? {};
  const taskId = task?.id ?? "";
  // Attach immediately when opening prefetch already started or populated this turn's query, avoiding an extra IO commit.
  const [prefetched, setPrefetched] = useState(() => {
    if (inView) return true;
    const existing = root && taskId && turnKey ? readQuery(client, turnResources.work(root, taskId, turnKey).queryKey) : undefined;
    return !!existing && (existing.state.data !== undefined || existing.state.fetchStatus === "fetching");
  });
  const hasExplicitOpenRow = useMemo(() => {
    for (const on of rowStates.values()) if (on) return true;
    return false;
  }, [rowStates]);
  const opened = open !== null || (!explicitClosed && (hasExplicitOpenRow || (openPeople?.size ?? 0) > 0));
  const worked = !!head && head.seats > 0;
  useEffect(() => {
    const el = box.current;
    if (!el || prefetched) return;
    if (typeof IntersectionObserver === "undefined") { setPrefetched(true); return; }
    const seen = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setPrefetched(true); }, { root: el.closest("[data-reader-content]"), rootMargin: "600px 0px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, [prefetched, worked, box]);
  const wanted = worked && (prefetched || inView || opened || (named !== null && !explicitClosed));
  const read = useQuery({ ...turnResources.work(root, taskId, turnKey), enabled: wanted });
  const fetched = read.data?.work;
  const lastLive = useContext(LastLiveTurn);
  const [caughtUpLive, setCaughtUpLive] = useState<LiveWorkingTurnDTO | null>(null);
  const matchedLastLive = lastLive?.key === turnKey ? lastLive : null;
  const fetchedCurrent = !!head && fetched?.version === head.version;
  if (matchedLastLive && fetchedCurrent && caughtUpLive !== matchedLastLive) {
    setCaughtUpLive(matchedLastLive);
  }
  const fallback = matchedLastLive && caughtUpLive !== matchedLastLive ? matchedLastLive.work : undefined;
  // A fresh response can say the turn is gone. Otherwise keep the last live detail until the finished version lands,
  // then keep the fetched detail across any later refreshes.
  const work = worked && !(fetched === null && !liveWork)
    ? (fetchedCurrent ? fetched : liveWork ?? fallback ?? fetched) ?? undefined
    : undefined;
  const gone = !work && fetched === null;
  useKeptUp(read, read.data && (read.data.work?.version ?? ""), head?.version, wanted);
  const pickAll = useCallback((row: HTMLElement) => { const all = open === EVERYONE; if (!all) reveal(row); setOpen?.(turnKey, all ? null : EVERYONE); }, [open, setOpen, turnKey]);
  const [flowView, setFlowView] = useState<FlowView>(() => initialFlowView(turnKey));
  const currentView = viewFor(flowView, turnKey);
  const setOldFirst = useCallback((oldFirst: boolean) => {
    setFlowView(prev => {
      const base = viewFor(prev, turnKey);
      return base.oldFirst === oldFirst ? prev : { ...base, oldFirst };
    });
  }, [turnKey]);
  const setFilter = useCallback((filter: string) => {
    setFlowView(prev => {
      const base = viewFor(prev, turnKey);
      return base.filter === filter ? prev : { ...base, filter };
    });
  }, [turnKey]);
  const effectiveOpenRows = useMemo<ReadonlySet<string>>(() => {
    if (!rowStates.size && !openPeople?.size) return NO_OPEN_ROWS;
    const active = new Set<string>();
    for (const [key, on] of rowStates) if (on) active.add(key);
    if (work && openPeople?.size) {
      const latest = latestReportKeysByPerson(work);
      for (const person of openPeople) {
        const reportKey = latest.get(person);
        if (reportKey && rowStates.get(reportKey) !== false) active.add(reportKey);
      }
    }
    return active;
  }, [rowStates, openPeople, work]);
  const handleRowOpenChange = useCallback((rowKey: string, nextOpen: boolean) => {
    onRowOpenChange?.(turnKey, rowKey, nextOpen);
  }, [onRowOpenChange, turnKey]);
  /** Everyone's work in one flow: the only place the turn's hand-overs are read, in its details and in the working card alike. */
  const flow = useCallback(() => work && task && onFollow && <TurnFlow work={work} records={records} named={named} task={task} taskId={task.id} turnKey={turnKey} onFollow={onFollow}
    surface={inView ? "live-flow" : "history"} openRows={effectiveOpenRows} onRowOpenChange={handleRowOpenChange}
    oldFirst={currentView.oldFirst} onOldFirstChange={setOldFirst} filter={currentView.filter} onFilterChange={setFilter} />, [
    work, records, named, task, turnKey, onFollow, inView, effectiveOpenRows, handleRowOpenChange,
    currentView.oldFirst, setOldFirst, currentView.filter, setFilter,
  ]);
  const hasOpenDetail = effectiveOpenRows.size > 0 || (!work && hasExplicitOpenRow);
  return { read, head, work, gone, worked, near: prefetched, pickAll, flow, hasOpenDetail };
}
type FlowView = { turnKey: string; oldFirst: boolean; filter: string };
const NONE: readonly HistoryRow[] = [];
const NO_ROW_STATES: ReadonlyMap<string, boolean> = new Map();
const NO_OPEN_ROWS: ReadonlySet<string> = new Set();
const initialFlowView = (turnKey: string): FlowView => ({ turnKey, oldFirst: false, filter: "" });
const viewFor = (prev: FlowView, turnKey: string): FlowView => prev.turnKey === turnKey ? prev : initialFlowView(turnKey);

/**
 * The work of one turn, between what was asked and what came of it. It is read when the turn comes near the screen, apart
 * from the messages: they neither wait for it nor are drawn again by it. Until it is read it keeps about its room.
 */
export const TurnWork = memo(function TurnWork(props: TurnWorkProps) {
  const { hang, turnKey, open, explicitClosed, setOpen } = props;
  const { t, length } = useTurnWords();
  const box = useRef<HTMLDivElement>(null);
  const { read, head: effectiveHead, work, gone, worked, near, flow, hasOpenDetail } = useTurnWork(props, box, false, props.liveWork), offline = useOfflineShown(), waitFrom = useWaitFrom();
  // Wherever it stands, it stays folded until opened explicitly or carried open by an expanded detail row in this turn.
  const shown = open !== null || (!explicitClosed && hasOpenDetail);
  const head = effectiveHead ?? props.head;
  const rows = useMemo(() => work ? rowsOf(work) : [], [work]);
  if (!worked) return null;
  // Its owner has just begun and nobody else is at work: who works and for how long is the working card's to say. Folded,
  // it is its head line alone too.
  const oneLine = head.live && head.seats === 1 || !shown;
  // It is the body of the owner's row of work (ReportFeed's WorkRow), from the left edge its head's words start at. Its
  // ground is the well's colour laid on the page's, not see-through, and stays so when its row is pointed at or lit.
  // What can be pressed in it is lit with the ink laid over its ground (--card-hover), as in the working card: its head,
  // and folded, that head while its row is pointed at anywhere (WorkRow's group/work).
  const frame = "mt-2 overflow-clip rounded-md bg-work-frame text-xs";
  if (!work) return <div ref={box} data-turn-work={turnKey} data-turn-work-wait data-row-cut={hang || undefined} className={`@container ${frame}`}>
    {read.isError ? <div className="px-4 py-3 narrow:px-3"><ReadFailure error={read.error} what={t("turns.workUnread")} retry={() => read.refetch()} /></div> : gone ? <p className="m-0 px-4 py-3 text-soft narrow:px-3">{t("turns.nothing")}</p>
      : offline ? <div className="px-4 py-3 narrow:px-3"><ReadNote kind="absent" /></div>
      // Far from the screen it keeps the room alone: blocks that pulse out of sight are work for nothing.
      : !near ? <div {...oneLine ? { className: workLineRoom(!!hang) } : turnWorkRoom(head.seats)} />
      : oneLine ? <RegionSkeleton shape={hang ? "hungWorkLine" : "turnWorkLine"} waitFrom={waitFrom} /> : <RegionSkeleton shape="turnWork" waitFrom={waitFrom} rows={head.seats} />}</div>;
  const { verdicts } = work, total = work.tokens !== null && <Rising value={work.tokens} say={value => t("turns.total", { tokens: tokenText(value) })} />;
  const quiet = head.live && !verdicts.length && work.tokens === null && listedSeats(work).every(seat => seat.role === "owner");
  // Nothing to open yet: its place alone, which still says when it is near the screen.
  if (quiet && !workItems(work, props.records).length) return <div ref={box} data-turn-work={turnKey} />;
  // How the reports were taken, all together: folded on the head, then each seat says its own when open. It stays in the
  // head folded open too, unseen and out of the reading, so the head's lines do not change when the body opens.
  const tallies = tallyOf(rows);
  // How its result was answered goes with that result, above the work: never as a part of it. Hung, the work is under
  // the result and the verdicts stay under the record they were given on (HeldVerdicts).
  const fold = () => setOpen(turnKey, shown ? null : EVERYONE);
  // Its owner alone at work so far: who works and for how long is the working card's to say, so it opens to the work alone.
  const said = shown && !quiet;
  // Its time: under its result it stands under that record (TurnFigures), so it is never said here again; with no result
  // it is said here, open or folded. Its tokens together: folded with no result, here; open, they end the list of seats.
  const told = !hang && !quiet, summed = told && !shown;
  const columns = said && <span aria-hidden className={FIGURES}><span>{t("turns.columns.time")}</span><span>{t("turns.columns.tokens")}</span></span>;
  const line = <span className={`flex gap-x-3 px-4 pt-3 pb-2.5 narrow:flex-wrap narrow:px-3 ${shown ? "items-end" : "items-center"} ${tallies ? "flex-wrap gap-y-0.5" : ""}`}>
      {/* Under its result it says only what it is: the time and tokens stand under that record (ReportFeed's
          TurnFigures); opened, each seat's stand in the list under it, in the columns named here. */}
      <span className={`flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 ${told ? "narrow:basis-full" : ""} ${tallies ? "basis-full" : ""}`}><span className="font-semibold text-ink">{t("turns.work")}</span>
        {told && <span className="whitespace-nowrap text-soft">{t(work.toResult ? "turns.untilResult" : "turns.untilLast", { time: length(work.ms) })}</span>}
        {summed && total && <span className="whitespace-nowrap text-soft narrow:hidden">{total}</span>}</span>
      {tallies && <span aria-hidden={shown || undefined} inert={shown || undefined}
        className={`min-w-0 flex-1 overflow-hidden ${shown ? "pointer-events-none opacity-0" : ""}`}>
        <span data-turn-tally className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums"><Tallies counts={tallies} said /></span></span>}
      {/* On a phone, folded, the total has the last line to itself, never over the time. */}
      {summed && <span className="hidden min-w-0 flex-1 text-soft narrow:block">{total}</span>}
      {/* Its ∨ stands where the rows' own do, past the columns' names. */}
      <span className="ml-auto flex flex-none items-center gap-2">{columns}<span className="flex w-3.5 justify-end"><DisclosureChevron open={shown} /></span></span></span>;
  // Opened, each agent's time and tokens stand in a list at its top, and everyone's work under it, open as it is.
  return <>{!hang && verdicts.length > 0 && <TurnVerdicts verdicts={verdicts} byOf={verdict => verdictBy(verdict, t)} result={props.result} taskId={props.task.id} />}
    <div ref={box} data-turn-work={turnKey} data-fold-surface="" data-turn-work-shown={shown} data-turn-work-folded={!shown || undefined} data-row-cut={hang || undefined} data-turn-back={verdicts.some(notUsed) || undefined} onClickCapture={held} className={frame}>
    <button type="button" data-turn-work-head aria-expanded={shown} onClick={fold} className="block w-full text-left aria-expanded:hover:bg-(--card-hover) group-data-opens/work:group-hover/work:bg-(--card-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink">{line}</button>
    <DisclosureBody release open={shown} swap={rowKeys(rows)} className="mr-0 overflow-clip pr-0">{!quiet && <LiveSeats live={head.live} work={work} rows={rows} />}<div data-turn-flow-all>{flow()}</div></DisclosureBody></div></>;
});
