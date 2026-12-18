import { createContext, memo, useContext, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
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
import { flowProjection, type FlowFilter } from "@/domain/flow-participants";
import type { HistoryRow } from "@/domain/history-rows";
import { reducedMotion } from "@/lib/motion";
import { useNow } from "@/state/clock";
import { Rising } from "@/components/ui/rising";
import type { MarkdownTask } from "../MarkdownBody";
import { keepPressedRow, noteExplicitScroll } from "../reading-position";
import { FIGURES, LiveSeats, rowKeys, rowsOf, Tallies, tallyOf } from "./TurnAgents";
import { TurnFlow } from "./TurnFlow";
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

export type TurnWorkProps = { /** Embedded inside the result card that the turn produced (framed turn outcome or plain row). */ embedded?: boolean; /** Inside a framed card's unified footer tray: keeps the tray ground open and closed. */ inTray?: boolean; /** Turn duration and token figures shown right-aligned on the folded embedded header. */ figures?: ReactNode; turnKey: string; /** The address of what the turn ended on, shown right above its work. */ result?: string; head: TurnHead; /** Live detail delivered with History while this turn still has an active or queued Run. */ liveWork?: TurnWorkDTO | null; records: readonly HistoryRow[]; open: WorkOpen; /** True when the user explicitly folded this turn's work, preventing open detail rows from reopening it. */ explicitClosed?: boolean; /** Explicit per-row open/closed states inside this turn's work, owned by the caller. */ rowStates: ReadonlyMap<string, boolean>; onRowOpenChange: (turnKey: string, rowKey: string, open: boolean) => void; /** A record of it the URL names, opened with its words. */ named: string | null; setOpen: (turn: string, open: WorkOpen) => void; task: MarkdownTask; onFollow: (id: string) => void };

/**
 * That a turn's work is still going on and for how long since it was asked: shown on a resultless WorkRow's head or
 * inside an embedded TurnWork header where no WorkingCard stands for it (as when the turn waits between its Runs).
 */
export function WorkingSince({ from }: { from: string }) {
  const { t, length } = useTurnWords(), now = useNow();
  return <span data-work-live className="flex min-w-0 max-w-full flex-wrap items-baseline gap-x-2.5 gap-y-0.5 tabular-nums"><span className="whitespace-nowrap">{t("turns.head.working")}</span>
    <span className="whitespace-nowrap">{t("turns.head.since", { time: length(Math.max(0, now - Date.parse(from))) })}</span></span>;
}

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
  const { turnKey = "", head, records = NONE, open = null, explicitClosed = false, rowStates = NO_ROW_STATES, onRowOpenChange, named = null, setOpen, task, onFollow } = turn ?? {};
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
  const opened = open !== null || (!explicitClosed && hasExplicitOpenRow);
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
  const setFilter = useCallback((next: FlowFilter) => {
    setFlowView(prev => {
      const base = viewFor(prev, turnKey);
      return base.seatFilter === next.seatFilter && base.jobsOnly === next.jobsOnly ? prev : { ...base, seatFilter: next.seatFilter, jobsOnly: next.jobsOnly };
    });
  }, [turnKey]);
  const effectiveOpenRows = useMemo<ReadonlySet<string>>(() => {
    if (!rowStates.size) return NO_OPEN_ROWS;
    const active = new Set<string>();
    for (const [key, on] of rowStates) if (on) active.add(key);
    return active;
  }, [rowStates]);
  const handleRowOpenChange = useCallback((rowKey: string, nextOpen: boolean) => {
    onRowOpenChange?.(turnKey, rowKey, nextOpen);
  }, [onRowOpenChange, turnKey]);
  const projection = useMemo(() => work ? flowProjection(work, records) : null, [work, records]);
  /** Everyone's work in one flow: the only place the turn's hand-overs are read, in its details and in the working card alike. */
  const flow = useCallback((hasSeatList = false) => work && projection && task && onFollow && <TurnFlow work={work} records={records} projection={projection} named={named} task={task} taskId={task.id} turnKey={turnKey} onFollow={onFollow}
    surface={inView ? "live-flow" : "history"} openRows={effectiveOpenRows} onRowOpenChange={handleRowOpenChange}
    oldFirst={currentView.oldFirst} onOldFirstChange={setOldFirst} seatFilter={currentView.seatFilter} jobsOnly={currentView.jobsOnly}
    onFilterChange={setFilter} hasSeatList={hasSeatList} />, [
    work, records, projection, named, task, turnKey, onFollow, inView, effectiveOpenRows, handleRowOpenChange,
    currentView.oldFirst, setOldFirst, currentView.seatFilter, currentView.jobsOnly, setFilter,
  ]);
  const hasOpenDetail = effectiveOpenRows.size > 0 || (!work && hasExplicitOpenRow);
  return { read, head, work, projection, gone, worked, near: prefetched, pickAll, flow, hasOpenDetail,
    seatFilter: currentView.seatFilter, jobsOnly: currentView.jobsOnly, onFilterChange: setFilter };
}
type FlowView = { turnKey: string; oldFirst: boolean } & FlowFilter;
const NONE: readonly HistoryRow[] = [];
const NO_ROW_STATES: ReadonlyMap<string, boolean> = new Map();
const NO_OPEN_ROWS: ReadonlySet<string> = new Set();
const initialFlowView = (turnKey: string): FlowView => ({ turnKey, oldFirst: false, seatFilter: null, jobsOnly: false });
const viewFor = (prev: FlowView, turnKey: string): FlowView => prev.turnKey === turnKey ? prev : initialFlowView(turnKey);

/**
 * The work of one turn, between what was asked and what came of it. It is read when the turn comes near the screen, apart
 * from the messages: they neither wait for it nor are drawn again by it. Until it is read it keeps about its room.
 */
export const TurnWork = memo(function TurnWork(props: TurnWorkProps) {
  const { embedded, inTray = false, figures, turnKey, open, explicitClosed, setOpen } = props;
  const { t, length } = useTurnWords();
  const box = useRef<HTMLDivElement>(null);
  const { read, head: effectiveHead, work, projection, gone, worked, near, flow, hasOpenDetail, seatFilter, jobsOnly, onFilterChange } = useTurnWork(props, box, false, props.liveWork), offline = useOfflineShown(), waitFrom = useWaitFrom();
  // Wherever it stands, it stays folded until opened explicitly or carried open by an expanded detail row in this turn.
  const shown = open !== null || (!explicitClosed && hasOpenDetail);
  const head = effectiveHead ?? props.head;
  const rows = useMemo(() => work ? rowsOf(work) : [], [work]);
  if (!worked) return null;
  // Its owner has just begun and nobody else is at work: who works and for how long is the working card's to say. Folded,
  // it is its head line alone too.
  const oneLine = head.live && head.seats === 1 || !shown;
  // Standalone (resultless turn): a box on --work-frame under WorkRow's head. Embedded inside a framed footer tray:
  // shares the tray ground open and closed; the enclosing tray owns dividers between non-empty bands.
  const divider = inTray ? "" : "border-t border-rule";
  const frame = embedded ? `${divider} text-xs` : "mt-2 overflow-clip rounded-md bg-work-frame text-xs";
  const openSurface = inTray ? "border-t border-rule" : "bg-work-frame";
  const embeddedHead = (content: ReactNode, onClick?: () => void) => (
    <div className="history-footer-band">
      {onClick ? (
        <button type="button" data-turn-work-head aria-expanded={shown} onClick={onClick}
          className="history-footer-head flex-wrap hover:bg-(--card-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink">
          {content}
        </button>
      ) : (
        <div className="history-footer-head flex-wrap">{content}</div>
      )}
    </div>
  );
  const embeddedFallback = (notice: ReactNode) => (
    <div className="py-2">
      {notice}
      {figures && <div className="mt-1">{figures}</div>}
    </div>
  );
  if (!work) return <div ref={box} data-turn-work={turnKey} data-turn-work-wait data-row-cut={embedded || undefined} className={`@container ${frame}`}>
    {read.isError ? (embedded ? embeddedFallback(<ReadFailure error={read.error} what={t("turns.workUnread")} retry={() => read.refetch()} />)
        : <div className="px-(--history-inset) py-3"><ReadFailure error={read.error} what={t("turns.workUnread")} retry={() => read.refetch()} /></div>)
      : gone ? (embedded ? embeddedFallback(<p className="m-0 text-soft">{t("turns.nothing")}</p>)
        : <p className="m-0 px-(--history-inset) py-3 text-soft">{t("turns.nothing")}</p>)
      : offline ? (embedded ? embeddedFallback(<ReadNote kind="absent" />)
        : <div className="px-(--history-inset) py-3"><ReadNote kind="absent" /></div>)
      // Embedded folded rows already have the turn's head figures before detail loads, so render them in-place to avoid pop-in.
      : embedded && oneLine && figures ? embeddedHead(
        <>
          <span className="history-footer-title shrink-0 whitespace-nowrap">{t("turns.work")}</span>
          <span className="ml-auto flex min-w-0 max-w-full items-center justify-end gap-2">
            {figures}
            <span aria-hidden className="flex w-3.5 flex-none justify-end opacity-40"><DisclosureChevron open={false} /></span>
          </span>
        </>,
      )
      // Far from the screen it keeps the room alone: blocks that pulse out of sight are work for nothing.
      : !near ? (oneLine ? <div className={workLineRoom(!!embedded)} /> : embedded ? <div className={`-ml-(--card-px) -mr-(--card-px) rounded-b-[5px] ${openSurface}`}><div {...turnWorkRoom(head.seats)} /></div> : <div {...turnWorkRoom(head.seats)} />)
      : oneLine ? <RegionSkeleton shape={embedded ? "embeddedWorkLine" : "turnWorkLine"} waitFrom={waitFrom} />
      : embedded ? <div className={`-ml-(--card-px) -mr-(--card-px) rounded-b-[5px] ${openSurface}`}><RegionSkeleton shape="turnWork" waitFrom={waitFrom} rows={head.seats} /></div>
      : <RegionSkeleton shape="turnWork" waitFrom={waitFrom} rows={head.seats} />}</div>;
  const { verdicts } = work, total = work.tokens !== null && <Rising value={work.tokens} say={value => t("turns.total", { tokens: tokenText(value) })} />;
  const quiet = head.live && !verdicts.length && work.tokens === null && listedSeats(work).every(seat => seat.role === "owner");
  // Nothing to open yet: its place alone, which still says when it is near the screen (and live status when embedded).
  if (quiet && !workItems(work, props.records).length) {
    return embedded && head.live
      ? <div ref={box} data-turn-work={turnKey} data-row-cut="" className={`${divider} py-2 text-xs text-soft`}><WorkingSince from={head.from} /></div>
      : <div ref={box} data-turn-work={turnKey} />;
  }
  const tallies = tallyOf(rows);
  // How its result was answered goes with that result, above the work: never as a part of it. Embedded, the work is
  // inside the result card and the verdicts stay under the record they were given on (HeldVerdicts).
  const fold = () => setOpen(turnKey, shown ? null : EVERYONE);
  // Its owner alone at work so far: who works and for how long is the working card's to say, so it opens to the work alone.
  const said = shown && !quiet;
  // Its time: standalone turns show duration/tokens here; embedded turns receive `figures` on the folded header and show
  // per-seat figures in the list once opened.
  const told = !embedded && !quiet, summed = told && !shown;
  const columns = said && <span aria-hidden className={FIGURES}><span>{t("turns.columns.time")}</span><span>{t("turns.columns.tokens")}</span></span>;
  const line = embedded
    ? <>
        <span className="flex min-w-0 items-baseline gap-x-2">
          <span className="history-footer-title shrink-0 whitespace-nowrap">{t("turns.work")}</span>
          {head.live && <span className="text-soft"><WorkingSince from={head.from} /></span>}
        </span>
        {/* Each seat shows its own counts when opened. Leave room for the column labels instead of reserving
            space for a hidden tally. When folded, size the tally by its words so the figures can wrap below it. */}
        {tallies && !shown && <span data-turn-tally className="flex min-w-0 flex-auto flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums"><Tallies counts={tallies} said /></span>}
        <span className="ml-auto flex min-w-0 max-w-full items-center justify-end gap-2">
          {!shown && !quiet && figures}
          {columns}
          <span className="flex w-3.5 flex-none justify-end"><DisclosureChevron open={shown} /></span>
        </span>
      </>
    : <span className={`flex gap-x-3 px-(--history-inset) pt-3 pb-2.5 narrow:flex-wrap ${shown ? "items-end" : "items-center"} ${tallies ? "flex-wrap gap-y-0.5" : ""}`}>
        <span className={`flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 ${told ? "narrow:basis-full" : ""} ${tallies ? "basis-full" : ""}`}><span className="font-semibold text-ink">{t("turns.work")}</span>
          {told && <span className="whitespace-nowrap text-soft">{t(work.toResult ? "turns.untilResult" : "turns.untilLast", { time: length(work.ms) })}</span>}
          {summed && total && <span className="whitespace-nowrap text-soft narrow:hidden">{total}</span>}</span>
        {tallies && <span inert={shown || undefined}
          className={`min-w-0 flex-1 transition-opacity duration-(--motion-base) ${shown ? "opacity-0" : ""}`}>
          <span data-turn-tally className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums"><Tallies counts={tallies} said /></span></span>}
        {/* On a phone, folded, the total has the last line to itself, never over the time. */}
        {summed && <span className="hidden min-w-0 flex-1 text-soft narrow:block">{total}</span>}
        {/* Its ∨ stands where the rows' own do, past the columns' names. */}
        <span className="ml-auto flex flex-none items-center gap-2">{columns}<span className="flex w-3.5 justify-end"><DisclosureChevron open={shown} /></span></span></span>;
  const hasSeatList = !quiet && rows.length > 0 && !!projection?.hasTimeline;
  const details = <>{!quiet && projection && <LiveSeats live={head.live} work={work} rows={rows} seatFilter={seatFilter}
    onSeatFilterChange={next => onFilterChange({ seatFilter: next, jobsOnly })} projection={projection} interactive={hasSeatList} />}<div data-turn-flow-all>{flow(hasSeatList)}</div></>;
  // Opened, each agent's time and tokens stand in a list at its top, and everyone's work under it, open as it is.
  // Only standalone TurnWork owns its own fold surface; embedded TurnWork glides with the enclosing tray and card frame.
  return <>{!embedded && verdicts.length > 0 && <TurnVerdicts verdicts={verdicts} byOf={verdict => verdictBy(verdict, t)} result={props.result} taskId={props.task.id} />}
    <div ref={box} data-turn-work={turnKey} data-fold-surface={embedded ? undefined : ""} data-turn-work-shown={shown} data-turn-work-folded={!shown || undefined} data-row-cut={embedded || undefined} data-turn-back={verdicts.some(notUsed) || undefined} onClickCapture={held} className={frame}>
    {embedded
      ? <>
          {embeddedHead(line, fold)}
          <DisclosureBody release open={shown} swap={rowKeys(rows)} className="-ml-(--card-px) -mr-(--card-px) overflow-clip rounded-b-[5px] pr-0"><div className={openSurface}>{details}</div></DisclosureBody>
        </>
      : <>
          <button type="button" data-turn-work-head aria-expanded={shown} onClick={fold} className="block w-full text-left aria-expanded:hover:bg-(--card-hover) group-data-opens/work:group-hover/work:bg-(--card-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink">{line}</button>
          <DisclosureBody release open={shown} swap={rowKeys(rows)} className="mr-0 overflow-clip pr-0">{details}</DisclosureBody>
        </>}
  </div></>;
});
