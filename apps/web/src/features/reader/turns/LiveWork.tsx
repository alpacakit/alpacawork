import { useMemo, useRef, useState, type ReactNode } from "react";
import type { TurnSeat } from "@alpacawork/contract";
import type { ControlRunDTO } from "@alpacawork/contract/control";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { seatOutcome, workItems, type SeatOutcome } from "@/domain/history-turns";
import { WorkMark } from "@/features/people/RunSteps";
import { OutcomeLines } from "./TurnAgents";
import { EVERYONE, held, useTurnWork, type TurnWorkProps } from "./TurnWork";
import { seatModel, useTurnWords } from "./turn-words";

/** How many of those who are done the card lists unasked, the latest first; those whose work was sent back are always among them. */
const LISTED = 3;

/** What the card of the work going on says of the turn it is for: who works and on what, who is done, and the way to all of it. */
export function useLiveTurn(turn: TurnWorkProps | null, runs: readonly ControlRunDTO[]) {
  const box = useRef<HTMLDivElement>(null);
  const reading = useTurnWork(turn, box, true);
  const { work } = reading, open = turn?.open ?? null, records = turn?.records;
  const seats = useMemo(() => {
    const now = new Map<string, TurnSeat>(), done: { seat: TurnSeat; at: string; words: string; outcome: SeatOutcome | null }[] = [];
    if (!work) return { now, done, any: false };
    const bySeat = new Map(work.seats.map(seat => [seat.key, seat])), going = new Set<string>();
    for (const run of runs) {
      const job = work.jobs.find(each => (each.runs as readonly string[]).includes(run.id)), seat = job && bySeat.get(job.seat);
      if (seat) { now.set(run.id, seat); going.add(seat.key); }
    }
    for (const seat of work.seats) {
      if (going.has(seat.key) || seat.role !== "member" && seat.role !== "child") continue;
      const last = work.jobs.filter(job => job.seat === seat.key && job.report).sort((a, b) => a.report!.at < b.report!.at ? -1 : 1).at(-1)?.report;
      if (last) done.push({ seat, at: last.at, words: last.words, outcome: seatOutcome(work, seat.key) });
    }
    done.sort((a, b) => a.at < b.at ? 1 : -1);
    return { now, done, any: workItems(work, records ?? []).length > 0 };
  }, [work, runs, records]);
  return turn && { box, turn, ...reading, ...seats, open, all: open === EVERYONE };
}
export type LiveTurn = NonNullable<ReturnType<typeof useLiveTurn>>;

/** Only what is off the usual way is said in the card: work sent back, set aside or failed. */
const speaks = (outcome: SeatOutcome | null) => !!outcome && !!(outcome.back || outcome.dropped || outcome.failed);
const ROW = "group/row flex w-full min-w-0 flex-col gap-1 px-4 py-2.5 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink hover:bg-(--card-hover) narrow:px-3 narrow:py-3";

/** Under a row's head, its words start where the name does. */
const UNDER = "pl-5.5";

/**
 * Another person at work in the card: who, what for, and what they last said, on one line each. A press opens their words
 * whole, their steps, and their part of the turn's work.
 */
export function LivePerson({ run, live, first, name, time, context, words, children }: { run: ControlRunDTO; live: LiveTurn | null; /** The first of those on this seat: its work is shown once. */ first: boolean; name: ReactNode; time: ReactNode; context: ReactNode; words: string; children: ReactNode }) {
  const [own, setOwn] = useState(false);
  const seat = live?.now.get(run.id), open = seat ? live!.open === seat.key : own, brief = !!live?.all;
  const outcome = seat && live?.work ? seatOutcome(live.work, seat.key) : null;
  const aim = seat?.aim, said = words.replace(/\s+/g, " ").trim();
  return <div data-working-person={run.placementId} className="overflow-clip border-t border-rule text-xs last:rounded-b-md">
    <button type="button" data-turn-seat={seat?.key} aria-expanded={open} onClick={event => seat ? live!.pick(seat.key, event.currentTarget) : setOwn(!own)} className={ROW}>
      <span className="flex min-w-0 items-start gap-2"><span className="flex h-4.5 items-center"><WorkMark /></span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-soft">{name}<span className="whitespace-nowrap tabular-nums">{time}</span></span>
        {context}<span className="flex h-4.5 items-center"><DisclosureChevron open={open} /></span></span>
      {!brief && aim && <span data-turn-aim className={`line-clamp-1 min-w-0 text-sm text-ink ${UNDER}`}>{aim}</span>}
      {!brief && !open && said && said !== aim && <span data-working-said dir="auto" className={`line-clamp-1 min-w-0 ${UNDER} ${aim ? "text-row-words" : "text-sm text-ink"}`}>{said}</span>}
      {!brief && outcome?.back && <span className={UNDER}><OutcomeLines outcome={outcome} seat={seat!} flush /></span>}</button>
    <DisclosureBody open={open} className="mr-0 overflow-clip pr-0"><div className="px-4 pt-1 pb-3 pl-9.5 narrow:px-3 narrow:pl-8.5">{children}</div>
      {first && seat && live?.flow(seat.key)}</DisclosureBody>
  </div>;
}

/** Those who are done in this turn, and the way to everything that was done in it: whatever of it is not going on now. */
export function LiveRest({ live, ask }: { live: LiveTurn; ask: { at: string; words: string } | null }) {
  const { t, role, clock } = useTurnWords();
  const [more, setMore] = useState(false);
  const { box, turn, read, work, done, all, any, pick, pickAll, flow, open } = live;
  const listed = more ? done : done.filter((each, at) => at < LISTED || !!each.outcome?.back || each.seat.key === open);
  if (read.isError && !work) return <div ref={box} data-turn-work={turn.turnKey} className="border-t border-rule px-4 py-3 text-xs narrow:px-3"><ReadFailure error={read.error} what={t("turns.workUnread")} retry={() => read.refetch()} /></div>;
  const foot = <span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="flex-none whitespace-nowrap">{t("turns.live.flow", { at: clock(ask?.at ?? turn.head.from) })}</span>{ask && !all && <span className="min-w-0 truncate text-row-words">{ask.words}</span>}</span>;
  return <div ref={box} data-turn-work={turn.turnKey} onClickCapture={held} className="overflow-clip rounded-b-md text-xs">
    {!all && <ul className="m-0 list-none p-0">{listed.map(({ seat, at, words, outcome }) => <li key={seat.key} className="border-t border-rule">
      <button type="button" data-turn-seat={seat.key} aria-expanded={open === seat.key} onClick={event => pick(seat.key, event.currentTarget)} className={ROW}>
        <span className="flex min-w-0 items-start gap-2"><span className="flex h-4.5 w-3.5 flex-none items-center text-muted"><Icon name="check" className="size-3.5" /></span>
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-soft"><span className="whitespace-nowrap">{role(seat)}</span><span className="whitespace-nowrap">{seatModel(seat)}</span><span className="whitespace-nowrap tabular-nums">{t("turns.live.reported", { at: clock(at) })}</span></span>
          <span className="flex h-4.5 items-center"><DisclosureChevron open={open === seat.key} /></span></span>
        <span className={`line-clamp-1 min-w-0 text-row-words ${UNDER}`}>{words}</span>
        {speaks(outcome) && <span className={UNDER}><OutcomeLines outcome={outcome!} seat={seat} flush /></span>}</button>
      <DisclosureBody release open={open === seat.key} className="mr-0 overflow-clip pr-0">{flow(seat.key)}</DisclosureBody></li>)}
      {listed.length < done.length && <li className="border-t border-rule"><button type="button" onClick={() => setMore(true)} className="min-h-9 w-full px-4 pl-9.5 text-left text-soft hover:bg-(--card-hover) hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11 narrow:pl-8.5">{t("turns.moreSeats", { count: done.length - listed.length })}</button></li>}</ul>}
    {any ? <button type="button" data-turn-everyone aria-expanded={all} onClick={event => pickAll(event.currentTarget)} className="group/row flex min-h-10 w-full items-center gap-2 border-t border-rule px-4 text-left text-soft hover:bg-(--card-hover) hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11 narrow:px-3">{foot}<DisclosureChevron open={all} /></button>
      : <div className="flex min-h-10 items-center border-t border-rule px-4 text-soft narrow:min-h-11 narrow:px-3">{foot}</div>}
    <DisclosureBody release open={all} className="mr-0 overflow-clip pr-0">{flow(null)}</DisclosureBody>
  </div>;
}
