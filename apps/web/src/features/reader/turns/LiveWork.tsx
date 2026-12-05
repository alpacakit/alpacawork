import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TurnJob, TurnSeat, TurnWork as Work } from "@alpacawork/contract";
import type { ControlRunDTO } from "@alpacawork/contract/control";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { CapCentred } from "@/components/ui/text-mark";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { seatOutcome, workItems, type SeatOutcome } from "@/domain/history-turns";
import type { ChildWork } from "@/domain/working";
import { useFadeIn, useRowsMove } from "@/lib/motion";
import { keepPressedRow } from "../reading-position";
import { followReference } from "@/state/reader-position";
import { OutcomeLines } from "./TurnAgents";
import { EVERYONE, useTurnWork, type TurnWorkProps } from "./TurnWork";
import { seatModel, useTurnWords } from "./turn-words";

/** How many of those who are done the card lists unasked, the latest first; those whose work was sent back are always among them. */
const LISTED = 3;

/** One person's part of a turn, whatever seats it went over (another model is another seat): those on one seat each have their own. `seat` is the last. */
type Part = { key: string; seat: TurnSeat; jobs: readonly TurnJob[]; ids: ReadonlySet<string>; outcome: SeatOutcome | null };
export const personKey = (placement: string) => `@person:${placement}`;
/** A turn's work as if this part's jobs, and no others, were done on its seat. */
const partWork = (work: Work, { seat, ids }: Pick<Part, "seat" | "ids">): Work => ({ ...work, jobs: work.jobs.flatMap(job => ids.has(job.id) ? [{ ...job, seat: seat.key }] : job.seat === seat.key ? [] : [job]) });
/** What a person was asked last is what they are at. */
export const partAim = (part: Part | undefined) => part?.jobs.filter(job => job.request).at(-1)?.request?.words;

/** What the card of the work going on says of the turn it is for: who works and on what, who is done, and the way to all of it. */
export function useLiveTurn(turn: TurnWorkProps | null, runs: readonly ControlRunDTO[], below: readonly ChildWork[]) {
  const box = useRef<HTMLDivElement>(null);
  const reading = useTurnWork(turn, box, true);
  const { work, read } = reading, open = turn?.open ?? null, records = turn?.records;
  // What they are at changes every few seconds; who is at work does not, and only that decides the parts.
  const whoNow = runs.map(run => `${run.id} ${run.placementId}`).join("\n"), belowNow = below.map(each => each.id).join("\n");
  const parts = useMemo(() => {
    const now = new Map<string, Part>(), done: (Part & { at: string; words: string })[] = [];
    if (!work) return { now, done, any: false };
    const runOf = new Map(whoNow ? whoNow.split("\n").map(line => { const [id, placement] = line.split(" "); return [personKey(placement!), id!] as const; }) : []), tasksNow = new Set(belowNow.split("\n"));
    const held = new Map<string, TurnJob[]>(), seats = new Map(work.seats.map(seat => [seat.key, seat]));
    for (const job of work.jobs) {
      const seat = seats.get(job.seat);
      // A Task below at work again is a line of its own.
      if (!seat || seat.role !== "member" && (seat.role !== "child" || tasksNow.has(seat.task ?? ""))) continue;
      const key = job.placement && seat.role === "member" ? personKey(job.placement) : seat.key;
      held.set(key, [...held.get(key) ?? [], job]);
    }
    const inOrder = (at: (job: TurnJob) => string | undefined, jobs: readonly TurnJob[]) => [...jobs].sort((a, b) => (at(a) ?? "") < (at(b) ?? "") ? -1 : 1);
    for (const [key, all] of held) {
      const jobs = inOrder(job => job.request?.at ?? job.at ?? job.report?.at, all), of = { key, seat: seats.get(jobs.at(-1)!.seat)!, jobs, ids: new Set(jobs.map(job => job.id)) };
      const part: Part = { ...of, outcome: seatOutcome(partWork(work, of), of.seat.key) }, run = runOf.get(key);
      if (run) { now.set(run, part); continue; }
      // Done is said at the last report that came in: a Run that then ended in an error says that in its tally, not as a report.
      const report = inOrder(job => job.report?.receivedAt, jobs.filter(job => job.report?.receivedAt)).at(-1)?.report;
      if (report) done.push({ ...part, at: report.receivedAt!, words: report.words });
    }
    done.sort((a, b) => a.at < b.at ? 1 : -1);
    return { now, done, any: workItems(work, records ?? []).length > 0 };
  }, [work, whoNow, belowNow, records]);
  // Who stands open, by person: whoever was open at work is when they are done, and nobody else with them. A person
  // opens to their own words and steps; what was handed to and from them is read in the turn's work (LiveFlow), the one
  // place every hand-over of the turn stands, so no person has a part of it of their own.
  const [people, setPeople] = useState<ReadonlySet<string>>(NOBODY);
  const toggle = useCallback((key: string, row: HTMLElement) => { keepPressedRow(row); setPeople(now => { const next = new Set(now); if (!next.delete(key)) next.add(key); return next; }); }, []);
  return { box, turn, ...reading, waiting: !!turn && turn.head.seats > 1 && !work && read.isFetching, ...parts, people, toggle, all: open === EVERYONE };
}
export type LiveTurn = ReturnType<typeof useLiveTurn>;
const NOBODY: ReadonlySet<string> = new Set();

/** Only what is off the usual way is said in the card: work sent back, set aside or failed. */
const speaks = (outcome: SeatOutcome | null) => !!outcome && !!(outcome.back || outcome.dropped || outcome.failed);
/** A row that presses lights as it is hovered; one that does not keeps the same room, still. */
const ROW_STILL = "flex w-full min-w-0 flex-col gap-1 px-4 py-2.5 text-left text-xs narrow:px-3 narrow:py-3";
const ROW_WORDS_CLASS = "text-row-words";
const ROW = "group/row flex w-full min-w-0 flex-col gap-1 px-4 py-2.5 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink hover:bg-(--card-hover) narrow:min-h-11 narrow:px-3 narrow:py-3";

/** As wide as the lead's, so every meter ends on one edge. */

/** What was sent back of a person's reports: said with them wherever they stand in the card. */
export function LiveOutcome({ part: { outcome, seat } }: { part: Part }) {
  return outcome?.back ? <span className="mt-1 block text-xs"><OutcomeLines outcome={outcome} seat={seat} /></span> : null;
}

/**
 * The way to everything that was done for the turn, at the top of the card: what is read there most. Its last state is
 * kept while it is read, so what comes after it stays where it is. `inTurn`: the card stands in its turn, at its top
 * and over the words it is for, so its way to the whole work is the work's details.
 */
export function LiveFlow({ live, ask, inTurn }: { live: LiveTurn; ask: { at: string; words: string } | null; inTurn?: boolean }) {
  const { t, clock } = useTurnWords();
  const { turn, read, work, all, any, pickAll, flow } = live;
  const end = useRef<HTMLDivElement>(null);
  useFadeIn(end, live.waiting);
  if (!turn || read.isError && !work) return null;
  const foot = inTurn ? <span className="min-w-0 flex-1">{t("turns.live.exchanges")}</span>
    : <span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="flex-none whitespace-nowrap">{t("turns.live.flow", { at: clock(ask?.at ?? turn.head.from) })}</span>{ask && <span className="min-w-0 truncate text-row-words">{ask.words}</span>}</span>;
  return <div data-live-flow className="overflow-clip rounded-b-md text-xs">
    <div ref={end}>{live.waiting ? <RegionSkeleton shape="turnWorkLine" className="border-t border-rule *:h-9.75 narrow:*:h-10.75" />
      : any && <button type="button" data-turn-everyone aria-expanded={all} onClick={event => pickAll(event.currentTarget)} className="group/row flex min-h-10 w-full items-center gap-2 border-t border-rule px-4 text-left text-soft hover:bg-(--card-hover) hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11 narrow:px-3">{foot}<DisclosureChevron open={all} /></button>}</div>
    <DisclosureBody release open={all} className="mr-0 overflow-clip border-t border-rule pr-0">{flow()}</DisclosureBody>
  </div>;
}

/** Those who are done in this turn: whatever of it is not going on now. */
export function LiveRest({ live }: { live: LiveTurn }) {
  const { t } = useTurnWords();
  const [more, setMore] = useState(false);
  const { turn, read, work, done, people, toggle } = live;
  const listed = more ? done : done.filter((each, at) => at < LISTED || !!each.outcome?.back || people.has(each.key));
  const list = useRef<HTMLUListElement>(null);
  const keys = listed.map(each => each.key).join("\n");
  useRowsMove(list, keys);
  if (!turn) return null;
  if (read.isError && !work) return <div className="border-t border-rule px-4 py-3 text-xs narrow:px-3"><ReadFailure error={read.error} what={t("turns.workUnread")} retry={() => read.refetch()} /></div>;
  return <div className="overflow-clip text-xs">
    <DisclosureBody open swap={keys} className="mr-0 overflow-clip pr-0"><ul ref={list} className="m-0 list-none p-0">{listed.map(each => <li key={each.key} data-moving-row={each.key} data-live-person className="border-t border-rule">
      <DoneRow part={each} open={people.has(each.key)} toggle={toggle} onFollow={turn.onFollow} /></li>)}
      {listed.length < done.length && <li className="border-t border-rule"><button type="button" onClick={() => setMore(true)} className="min-h-9 w-full px-4 text-left text-soft hover:bg-(--card-hover) hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11 narrow:px-3">{t("turns.moreSeats", { count: done.length - listed.length })}</button></li>}</ul></DisclosureBody>
  </div>;
}

/**
 * One who is done, said as a History row is: when they reported, who, then their report's first sentence. A Task's row
 * leads to it; a person's row opens only when their words are cut short, to the words whole. Nothing else presses.
 */
function DoneRow({ part: { key, seat, at, words, outcome }, open, toggle, onFollow }: { part: Part & { at: string; words: string }; open: boolean;
  toggle: (key: string, row: HTMLElement) => void; onFollow: (id: string) => void }) {
  const { t, role, clock } = useTurnWords();
  // The row is a button or a still box by whether its words are cut, so the line is a new element when that turns: measure each one as it comes.
  const [line, setLine] = useState<HTMLSpanElement | null>(null), [cut, setCut] = useState(false);
  const task = seat.role === "child" ? seat.task : undefined;
  useLayoutEffect(() => {
    if (!line || open) return;
    const measure = () => setCut(line.scrollHeight > line.clientHeight + 1);
    measure();
    // Its box keeps one line's height whatever it holds: what changes how much is cut is its width, and the fonts as they come.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(line);
    let live = true;
    void document.fonts?.ready.then(() => { if (live) measure(); });
    return () => { live = false; observer?.disconnect(); };
  }, [line, words, open]);
  const opens = !task && (cut || open);
  const inner = <>
    <span className="flex min-w-0 items-baseline gap-2">
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-soft"><span className="whitespace-nowrap tabular-nums">{t("turns.live.reported", { at: clock(at) })}</span>
        <span className="whitespace-nowrap font-medium text-muted">{role(seat)}</span>{!task && <span className="whitespace-nowrap">{seatModel(seat)}</span>}</span>
      <CapCentred className="w-[calc(--spacing(4)*20/24)] justify-end">{task ? <><Icon name="right" className="size-3.5" /><span className="sr-only">{t("reportFeed.row.openTask", { task })}</span></> : opens && <DisclosureChevron open={open} />}</CapCentred></span>
    {/* Their report's first sentence, cut to a line folded and whole open, in its place above what came of it. */}
    <span ref={setLine} data-working-said dir="auto" className={`min-w-0 text-sm ${ROW_WORDS_CLASS} [overflow-wrap:anywhere] ${open ? "" : "line-clamp-1"}`}>{words}</span>
    {speaks(outcome) && <span><OutcomeLines outcome={outcome!} seat={seat} /></span>}</>;
  if (task) return <button type="button" data-turn-seat={key} data-open-task={task} data-task-reference={task}
    onClick={event => followReference(event.currentTarget, task, () => onFollow(task))} className={`${ROW} hover:[&_[data-working-said]]:text-ink`}>{inner}</button>;
  return opens ? <button type="button" data-turn-seat={key} aria-expanded={open} onClick={event => toggle(key, event.currentTarget)} className={ROW}>{inner}</button>
    : <div data-turn-seat={key} className={ROW_STILL}>{inner}</div>;
}
