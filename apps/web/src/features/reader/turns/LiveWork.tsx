import { useMemo, useRef, useState, type ReactNode } from "react";
import type { TurnJob, TurnSeat, TurnWork as Work } from "@alpacawork/contract";
import type { ControlRunDTO } from "@alpacawork/contract/control";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { seatOutcome, workItems, type SeatOutcome } from "@/domain/history-turns";
import type { PeopleIndex } from "@/domain/people";
import type { ChildWork } from "@/domain/working";
import { WorkMark } from "@/features/people/RunSteps";
import { keepPressedRow } from "../reading-position";
import { OutcomeLines } from "./TurnAgents";
import { EVERYONE, useTurnWork, type TurnWorkProps } from "./TurnWork";
import { seatModel, useTurnWords } from "./turn-words";

/** How many of those who are done the card lists unasked, the latest first; those whose work was sent back are always among them. */
const LISTED = 3;

/** One person's part of a turn: those on one seat (the same role, model and effort) each have their own. */
type Part = { key: string; seat: TurnSeat; jobs: readonly TurnJob[] };
const RUN = "@person:";
/** A turn's work as if it held this part's jobs alone. */
const partWork = (work: Work, part: Part): Work => ({ ...work, jobs: work.jobs.filter(job => job.seat !== part.seat.key || part.jobs.includes(job)) });

/** What the card of the work going on says of the turn it is for: who works and on what, who is done, and the way to all of it. */
export function useLiveTurn(turn: TurnWorkProps | null, runs: readonly ControlRunDTO[], below: readonly ChildWork[], people: PeopleIndex | null) {
  const box = useRef<HTMLDivElement>(null);
  const reading = useTurnWork(turn, box, true);
  const { work } = reading, open = turn?.open ?? null, records = turn?.records;
  const parts = useMemo(() => {
    const now = new Map<string, Part>(), done: (Part & { at: string; words: string; outcome: SeatOutcome | null })[] = [];
    if (!work) return { now, done, any: false };
    const placed = new Map<string, string>();
    for (const list of people?.runsByTask.values() ?? []) for (const run of list) placed.set(run.id, run.placementId);
    for (const run of runs) placed.set(run.id, run.placementId);
    const held = new Map<string, { seat: TurnSeat; placement: string | undefined; jobs: TurnJob[] }>();
    for (const job of work.jobs) {
      const seat = work.seats.find(each => each.key === job.seat);
      // A Task below at work again is a line of its own.
      if (!seat || seat.role !== "member" && (seat.role !== "child" || below.some(each => each.id === seat.task))) continue;
      const placement = job.runs.map(id => placed.get(id)).find(Boolean), key = `${RUN}${placement ?? ""} ${seat.key}`;
      const part = held.get(key) ?? { seat, placement, jobs: [] };
      part.jobs.push(job); held.set(key, part);
    }
    for (const [key, { seat, placement, jobs }] of held) {
      const run = runs.find(each => placement ? each.placementId === placement : jobs.some(job => (job.runs as readonly string[]).includes(each.id)));
      const part: Part = { key, seat, jobs };
      if (run) { now.set(run.id, part); continue; }
      const last = jobs.filter(job => job.report).sort((a, b) => a.report!.at < b.report!.at ? -1 : 1).at(-1)?.report;
      if (last) done.push({ ...part, at: last.at, words: last.words, outcome: seatOutcome(partWork(work, part), seat.key) });
    }
    done.sort((a, b) => a.at < b.at ? 1 : -1);
    return { now, done, any: workItems(work, records ?? []).length > 0 };
  }, [work, runs, below, people, records]);
  const { flow } = reading;
  const flowOf = (part: Part, close?: () => void) => flow(part.seat.key, new Set(part.jobs.map(job => job.id)), close);
  return turn && { box, turn, ...reading, ...parts, flowOf, open, all: open === EVERYONE };
}
export type LiveTurn = NonNullable<ReturnType<typeof useLiveTurn>>;

/** Only what is off the usual way is said in the card: work sent back, set aside or failed. */
const speaks = (outcome: SeatOutcome | null) => !!outcome && !!(outcome.back || outcome.dropped || outcome.failed);
const ROW = "group/row flex w-full min-w-0 flex-col gap-1 px-4 py-2.5 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink hover:bg-(--card-hover) narrow:min-h-11 narrow:px-3 narrow:py-3";

/** As wide as the lead's, so every meter ends on one edge. */
const CHEVRON = "flex h-4.5 w-[calc(--spacing(4)*20/24)] items-center justify-end";
/** Under a row's head, its words start where the name does. */
const UNDER = "pl-5.5";

/**
 * Another person at work in the card: who, what for, and what they last said, on one line each. A press opens their words
 * whole, their steps, and their part of the turn's work.
 */
export function LivePerson({ run, live, name, time, context, words, children }: { run: ControlRunDTO; live: LiveTurn | null; name: ReactNode; time: ReactNode; context: ReactNode; words: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { ui } = useTurnWords();
  const part = live?.now.get(run.id);
  const outcome = part && live?.work ? seatOutcome(partWork(live.work, part), part.seat.key) : null;
  // What they were asked last is what they are at.
  const aim = part?.jobs.filter(job => job.request).sort((a, b) => a.request!.at < b.request!.at ? -1 : 1).at(-1)?.request?.words, said = words.replace(/\s+/g, " ").trim();
  return <div data-working-person={run.placementId} className="overflow-clip border-t border-rule text-xs last:rounded-b-md">
    <button type="button" data-turn-seat={part?.key} aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className={ROW}>
      <span className="flex min-w-0 items-start gap-2"><span className="flex h-4.5 items-center"><WorkMark /></span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-soft">{name}<span className="sr-only">{ui("state.doing")}</span><span className="whitespace-nowrap tabular-nums">{time}</span></span>
        {context}<span className={CHEVRON}><DisclosureChevron open={open} /></span></span>
      {aim && <span data-turn-aim className={`line-clamp-1 min-w-0 text-sm text-ink ${UNDER}`}>{aim}</span>}
      {!open && said && said !== aim && <span data-working-said dir="auto" className={`line-clamp-1 min-w-0 ${UNDER} ${aim ? "text-row-words" : "text-sm text-ink"}`}>{said}</span>}
      {outcome?.back && <span className={UNDER}><OutcomeLines outcome={outcome} seat={part!.seat} flush /></span>}</button>
    <DisclosureBody release open={open} className="mr-0 overflow-clip pr-0"><div className="px-4 pt-1 pb-3 pl-9.5 narrow:px-3 narrow:pl-8.5">{children}</div>
      {part && live?.flowOf(part, () => setOpen(false))}</DisclosureBody>
  </div>;
}

/** What was sent back of a person's reports: said with them wherever they stand in the card. */
export function LiveOutcome({ work, part }: { work: Work; part: Part }) {
  const outcome = useMemo(() => seatOutcome(partWork(work, part), part.seat.key), [work, part]);
  return outcome?.back ? <span className="mt-1 block text-xs"><OutcomeLines outcome={outcome} seat={part.seat} flush /></span> : null;
}

/** Those who are done in this turn, and the way to everything that was done in it: whatever of it is not going on now. */
export function LiveRest({ live, ask }: { live: LiveTurn; ask: { at: string; words: string } | null }) {
  const { t, role, clock } = useTurnWords();
  const [more, setMore] = useState(false);
  const { turn, read, work, done, all, any, pick, pickAll, flow, flowOf, open } = live;
  const listed = more ? done : done.filter((each, at) => at < LISTED || !!each.outcome?.back || each.key === open);
  if (read.isError && !work) return <div className="border-t border-rule px-4 py-3 text-xs narrow:px-3"><ReadFailure error={read.error} what={t("turns.workUnread")} retry={() => read.refetch()} /></div>;
  const foot = <span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="flex-none whitespace-nowrap">{t("turns.live.flow", { at: clock(ask?.at ?? turn.head.from) })}</span>{ask && <span className="min-w-0 truncate text-row-words">{ask.words}</span>}</span>;
  return <div className="overflow-clip rounded-b-md text-xs">
    <ul className="m-0 list-none p-0">{listed.map(part => { const { key, seat, at, words, outcome } = part; return <li key={key} className="border-t border-rule">
      <button type="button" data-turn-seat={key} aria-expanded={open === key} onClick={event => pick(key, event.currentTarget)} className={ROW}>
        <span className="flex min-w-0 items-start gap-2"><span className="flex h-4.5 w-3.5 flex-none items-center text-muted"><Icon name="check" className="size-3.5" /></span>
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-soft"><span className="whitespace-nowrap">{role(seat)}</span><span className="whitespace-nowrap">{seatModel(seat)}</span><span className="whitespace-nowrap tabular-nums">{t("turns.live.reported", { at: clock(at) })}</span></span>
          <span className={CHEVRON}><DisclosureChevron open={open === key} /></span></span>
        <span className={`line-clamp-1 min-w-0 text-row-words ${UNDER}`}>{words}</span>
        {speaks(outcome) && <span className={UNDER}><OutcomeLines outcome={outcome!} seat={seat} flush /></span>}</button>
      <DisclosureBody release open={open === key} className="mr-0 overflow-clip pr-0">{flowOf(part)}</DisclosureBody></li>; })}
      {listed.length < done.length && <li className="border-t border-rule"><button type="button" onClick={() => setMore(true)} className="min-h-9 w-full px-4 pl-9.5 text-left text-soft hover:bg-(--card-hover) hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11 narrow:pl-8.5">{t("turns.moreSeats", { count: done.length - listed.length })}</button></li>}</ul>
    {any && <button type="button" data-turn-everyone aria-expanded={all} onClick={event => pickAll(event.currentTarget)} className="group/row flex min-h-10 w-full items-center gap-2 border-t border-rule px-4 text-left text-soft hover:bg-(--card-hover) hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11 narrow:px-3">{foot}<DisclosureChevron open={all} /></button>}
    <DisclosureBody release open={all} className="mr-0 overflow-clip pr-0">{flow(null)}</DisclosureBody>
  </div>;
}
