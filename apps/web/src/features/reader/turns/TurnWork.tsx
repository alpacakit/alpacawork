import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import type { TurnHead, TurnVerdict } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron, onArrival } from "@/components/ui/disclosure";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
import { RegionSkeleton, turnWorkRoom, useWaitFrom } from "@/components/ui/skeleton";
import { useWorkspaceInfo } from "@/data/queries";
import { useOfflineShown } from "@/data/reach";
import { turnResources, useKeptUp } from "@/data/turns";
import { tokenText } from "@/domain/tokens";
import { listedSeats, notUsed, workItems } from "@/domain/history-turns";
import type { HistoryRow } from "@/domain/history-rows";
import { reducedMotion, useFadeIn } from "@/lib/motion";
import { Rising } from "@/components/ui/rising";
import type { MarkdownTask } from "../MarkdownBody";
import { keepPressedRow } from "../reading-position";
import { FIGURES, folds, LiveAgents, roomOf, rowKeys, rowsOf, Tallies, tallyOf } from "./TurnAgents";
import { TurnFlow } from "./TurnFlow";
import { useTurnWords } from "./turn-words";
import { TurnVerdicts } from "./TurnVerdict";

/** What of a turn's work stands open: nothing, everyone's, or one seat's. */
export type WorkOpen = string | null;
export const EVERYONE = "@all";
/** A work hung under its result stands unfolded with nothing in it open. */
export const SHOWN = "@shown";

/** What was pressed in the work stays where it was pressed; a part that takes its own button away is held by its row. */
export const held = (event: MouseEvent<HTMLElement>) => {
  const at = event.target as HTMLElement;
  if (at.closest("[data-lane-head]")) return;
  const row = at.closest<HTMLElement>("[data-turn-whole]") ? at.closest<HTMLElement>("li") : at.closest<HTMLElement>("button");
  if (row) keepPressedRow(row);
};
/** What was opened under a press comes into view once it has opened: the pressed thing goes up by as much as what it opened lies below the column's end, and no further than half the column. */
const reveal = (row: HTMLElement) => onArrival(row.nextElementSibling, () => {
  const area = row.closest<HTMLElement>("[data-reader-content]"), opened = row.nextElementSibling;
  if (!area || !opened) return;
  const box = area.getBoundingClientRect();
  const below = Math.min(opened.getBoundingClientRect().bottom - box.bottom + 24, row.getBoundingClientRect().top - (box.top + box.height * 0.5));
  if (below > 0) area.scrollBy({ top: below, behavior: reducedMotion() ? "auto" : "smooth" });
});

export type TurnWorkProps = { /** It stands under the report or question it produced, folded to its head line until opened. */ hang?: boolean; turnKey: string; /** The address of what the turn ended on, shown right above its work. */ result?: string; head: TurnHead; records: readonly HistoryRow[]; open: WorkOpen; /** A record of it the URL names, opened with its words. */ named: string | null; setOpen: (turn: string, open: WorkOpen) => void; task: MarkdownTask; onFollow: (id: string) => void };

/**
 * A turn's work as far as it is held, never read for it: what its head line and its verdicts say comes from the read the
 * work itself makes (useTurnWork), so they ask nothing of their own.
 */
export function useHeldTurnWork(task: string, turn: string, worked: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  const held = useQuery({ ...turnResources.work(root, task, turn), enabled: false });
  return worked ? held.data?.work ?? undefined : undefined;
}

/** How a turn's result was answered, under the record it was answered on, when the work hangs elsewhere (under its result). */
export const HeldVerdicts = memo(function HeldVerdicts({ task, turn, head, result }: { task: string; turn: string; head: TurnHead; result?: string }) {
  const { t } = useTurnWords();
  const verdicts = useHeldTurnWork(task, turn, head.seats > 0)?.verdicts;
  return verdicts?.length ? <TurnVerdicts verdicts={verdicts} byOf={verdict => verdictBy(verdict, t)} result={result} taskId={task} /> : null;
});
const verdictBy = (verdict: TurnVerdict, t: ReturnType<typeof useTurnWords>["t"]) => verdict.by === "asker" ? t("reportFeed.row.party.parent") : verdict.by === "coordinator" ? t("reportFeed.row.party.coordinator") : verdict.by === "user" ? t("reportFeed.row.party.you") : null;

/** One turn's work as it is read and opened, wherever it stands: in its turn, or in the card of the work going on. Absent, nothing is read. */
export function useTurnWork(turn: TurnWorkProps | null, box: RefObject<HTMLDivElement | null>, inView = false) {
  const root = useWorkspaceInfo(info => info.root);
  const [near, setNear] = useState(inView);
  const { turnKey = "", head, records = NONE, open = null, named = null, setOpen, task, onFollow } = turn ?? {};
  const worked = !!head && head.seats > 0;
  useEffect(() => {
    const el = box.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const seen = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); }, { root: el.closest("[data-reader-content]"), rootMargin: "600px 0px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, [near, worked, box]);
  const wanted = worked && (near || open !== null);
  const read = useQuery({ ...turnResources.work(root, task?.id ?? "", turnKey), enabled: wanted });
  // What is held is drawn at once, whatever version it is of; its version says when to read it again.
  const work = worked ? read.data?.work ?? undefined : undefined, gone = read.data?.work === null;
  useKeptUp(read, read.data && (read.data.work?.version ?? ""), head?.version, wanted);
  const pick = useCallback((seat: string, row: HTMLElement) => { if (open !== seat) reveal(row); setOpen?.(turnKey, open === seat ? null : seat); }, [open, setOpen, turnKey]);
  const pickAll = useCallback((row: HTMLElement) => { const all = open === EVERYONE; if (!all) reveal(row); setOpen?.(turnKey, all ? null : EVERYONE); }, [open, setOpen, turnKey]);
  const close = useCallback((from: HTMLElement) => {
    const row = from.closest("li:has(> [data-turn-seat])")?.querySelector<HTMLElement>("[data-turn-seat]");
    setOpen?.(turnKey, null);
    if (!row) return;
    keepPressedRow(row); row.scrollIntoView({ block: "nearest" });
  }, [setOpen, turnKey]);
  /** Everyone's, or one seat's: in the card, one person's, the jobs named. */
  const flow = useCallback((seat: string | null, jobs?: ReadonlySet<string>, shut?: (from: HTMLElement) => void) => work && task && onFollow && <TurnFlow work={work} records={records} named={named} only={seat} jobs={jobs} close={seat === null ? undefined : shut ?? close} task={task} taskId={task.id} turnKey={turnKey} onFollow={onFollow} />, [work, records, named, close, task, turnKey, onFollow]);
  return { read, work, gone, worked, near, pick, pickAll, flow };
}
const NONE: readonly HistoryRow[] = [];

/**
 * The work of one turn, between what was asked and what came of it. It is read when the turn comes near the screen, apart
 * from the messages: they neither wait for it nor are drawn again by it. Until it is read it keeps about its room.
 */
export const TurnWork = memo(function TurnWork(props: TurnWorkProps) {
  const { hang, setOpen } = props;
  // Hung under its result, it stands open (SHOWN) or folded (null); closing what was open in it leaves it standing open.
  // Anywhere else it always stands open, so SHOWN left from where it hung opens nothing in it.
  const keepShown = useCallback((turn: string, what: WorkOpen) => setOpen(turn, what ?? SHOWN), [setOpen]);
  const turn = { ...props, open: props.open === SHOWN ? null : props.open, setOpen: hang ? keepShown : setOpen };
  const shown = !hang || props.open !== null;
  const { turnKey, head, records, open } = turn;
  const { t, length } = useTurnWords();
  const box = useRef<HTMLDivElement>(null);
  /** Said once it is read: a list that grows long while it is read stays whole. */
  const [wide, setWide] = useState<boolean | null>(null);
  const { read, work, gone, worked, near, pick, pickAll, flow } = useTurnWork(turn, box), offline = useOfflineShown(), waitFrom = useWaitFrom();
  useFadeIn(box, worked && !work);
  const rows = useMemo(() => work ? rowsOf(work) : [], [work]);
  if (!worked) return null;
  // Its owner has just begun and nobody else is at work: who works and for how long is the working card's to say. Folded
  // under its result, it is its head line alone too.
  const oneLine = head.live && head.seats === 1 || !shown;
  // It is the body of the owner's row of work (ReportFeed's WorkRow), from the left edge its head's words start at.
  // Its ground is the well's colour laid on the page's, not see-through: pointed at, its row takes a ground of its
  // own (WorkRow) and the box stays the step lighter it is. The room under it is its row's.
  const frame = "mt-2 overflow-clip rounded-md bg-[color-mix(in_oklab,var(--hover)_70%,var(--lit))] text-xs";
  if (!work) return <div ref={box} data-turn-work={turnKey} data-turn-work-wait data-row-cut={hang || undefined} className={`@container ${frame}`}>
    {read.isError ? <div className="px-4 py-3 narrow:px-3"><ReadFailure error={read.error} what={t("turns.workUnread")} retry={() => read.refetch()} /></div> : gone ? <p className="m-0 px-4 py-3 text-soft narrow:px-3">{t("turns.nothing")}</p>
      : offline ? <div className="px-4 py-3 narrow:px-3"><ReadNote kind="absent" /></div>
      // Far from the screen it keeps the room alone: blocks that pulse out of sight are work for nothing.
      : !near ? <div {...oneLine ? { className: "h-10 narrow:h-11" } : turnWorkRoom(roomOf(head.seats), folds(head.seats))} />
      : oneLine ? <RegionSkeleton shape="turnWorkLine" waitFrom={waitFrom} /> : <RegionSkeleton shape="turnWork" waitFrom={waitFrom} rows={roomOf(head.seats)} folded={folds(head.seats)} />}</div>;
  const { verdicts } = work, all = open === EVERYONE, total = work.tokens !== null && <Rising value={work.tokens} say={value => t("turns.total", { tokens: tokenText(value) })} />;
  const quiet = head.live && !verdicts.length && work.tokens === null && listedSeats(work).every(seat => seat.role === "owner");
  // Nothing to open yet: its place alone, which still says when it is near the screen.
  if (quiet && !workItems(work, records).length) return <div ref={box} data-turn-work={turnKey} />;
  const tally = tallyOf(rows), listed = rows.slice(0, roomOf(rows.length)).some(row => row.seat.key === open);
  // What stands open in the part of a long list that folds keeps it whole, and it stays so when that closes; folding it lets that go.
  const inRest = open !== null && !listed, whole = !folds(rows.length) || wide === true;
  if (wide === null && !head.live || inRest && !wide) setWide(whole || inRest);
  const setWhole = (next: boolean) => { if (!next && inRest) turn.setOpen(turnKey, null); setWide(next); };
  const everyone = <><button type="button" data-turn-everyone aria-expanded={all} onClick={event => pickAll(event.currentTarget)}
      className={`group/row flex min-h-10 w-full items-center justify-between gap-2 px-4 text-left text-soft hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11 narrow:px-3 ${quiet ? "" : "border-t border-rule pb-px"}`}>
      <span className={quiet ? "font-semibold text-ink" : all ? "text-ink" : ""}>{t(quiet ? "turns.work" : rows.length === 1 ? "turns.everyoneOne" : "turns.everyone")}</span><DisclosureChevron open={all} /></button>
    <DisclosureBody release open={all} className="mr-0 overflow-clip pr-0">{flow(null)}</DisclosureBody></>;
  // How its result was answered goes with that result, above the work: never as a part of it. Hung, the work is under
  // the result and the verdicts stay under the record they were given on (HeldVerdicts).
  const fold = () => setOpen(turnKey, shown ? null : SHOWN);
  const columns = shown && <span aria-hidden className={`${FIGURES} ${hang ? "" : "mr-5.5"}`}><span>{t("turns.columns.time")}</span><span>{t("turns.columns.tokens")}</span></span>;
  const line = <span className={`flex gap-x-3 px-4 pt-3 pb-2.5 narrow:flex-wrap narrow:px-3 ${shown ? "items-end" : "items-center"} ${tally ? "flex-wrap gap-y-0.5" : ""}`}>
      <span className={`flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 narrow:basis-full ${tally ? "basis-full" : ""}`}><span className="font-semibold text-ink">{t("turns.work")}</span>
        <span className="whitespace-nowrap text-soft">{t(work.toResult ? "turns.untilResult" : "turns.untilLast", { time: length(work.ms) })}</span>
        {total && <span className="whitespace-nowrap text-soft narrow:hidden">{total}</span>}</span>
      {tally && <span data-turn-tally className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums narrow:basis-full"><Tallies counts={tally} said /></span>}
      {/* On a phone the columns' names have the last line to themselves and the total, never over the time. */}
      <span className="hidden min-w-0 flex-1 text-soft narrow:block">{total}</span>
      {/* Hung, its ∨ stands where the rows' own do, past the columns' names. */}
      {hang ? <span className="flex flex-none items-center gap-2">{columns}<span className="flex w-3.5 justify-end"><DisclosureChevron open={shown} /></span></span> : columns}</span>;
  return <>{!hang && verdicts.length > 0 && <TurnVerdicts verdicts={verdicts} byOf={verdict => verdictBy(verdict, t)} result={turn.result} taskId={turn.task.id} />}
    <div ref={box} data-turn-work={turnKey} data-turn-work-shown={shown} data-row-cut={hang || undefined} data-turn-back={verdicts.some(notUsed) || undefined} onClickCapture={held} className={frame}>
    {/* Folded, its head is what a press opens: pointed at, it takes the step the working card's rows take (ink 6%); the
        app's hover ground is hardly a step over the well's own. */}
    {!quiet && <>{hang ? <button type="button" data-turn-work-head aria-expanded={shown} onClick={fold} className="group/row block w-full text-left hover:bg-[color-mix(in_oklab,var(--ink)_6%,transparent)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink">{line}</button> : line}
    <DisclosureBody open={shown} swap={rowKeys(rows)} className="mr-0 overflow-clip pr-0"><LiveAgents live={head.live} work={work} rows={rows} open={all ? null : open} wide={whole || inRest} setWide={setWhole} pick={pick} under={flow} foot={everyone} /></DisclosureBody></>}
    {quiet && everyone}</div></>;
});
