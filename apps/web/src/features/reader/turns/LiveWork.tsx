import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import type { TurnJob, TurnSeat, TurnWork as Work } from "@alpacawork/contract";
import type { ControlRunDTO } from "@alpacawork/contract/control";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Bar, RegionSkeleton } from "@/components/ui/skeleton";
import { seatOutcome, workItems, type SeatOutcome } from "@/domain/history-turns";
import type { ChildWork } from "@/domain/working";
import { useFadeIn, useRowsMove } from "@/lib/motion";
import { WorkMark } from "@/features/people/RunSteps";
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
  const { flow } = reading;
  // Who stands open, by person: whoever was open at work is when they are done, and nobody else with them.
  const [people, setPeople] = useState<ReadonlySet<string>>(NOBODY);
  const toggle = useCallback((key: string, row: HTMLElement, from?: HTMLElement) => { keepPressedRow(row); if (from) row.scrollIntoView({ block: "nearest" }); setPeople(now => { const next = new Set(now); if (!next.delete(key)) next.add(key); return next; }); }, []);
  // A Task below has the members under it in its part; a person's is theirs alone.
  const shut = useCallback((from: HTMLElement) => { const row = rowOf(from); toggle(row.dataset.turnSeat ?? "", row, from); }, [toggle]);
  const flowOf = (part: Part) => flow(part.seat.key, part.seat.role === "member" ? part.ids : undefined, shut);
  return { box, turn, ...reading, waiting: !!turn && turn.head.seats > 1 && !work && read.isFetching, ...parts, flowOf, shut, people, toggle, all: open === EVERYONE };
}
export type LiveTurn = ReturnType<typeof useLiveTurn>;
const NOBODY: ReadonlySet<string> = new Set();
/** The row a part of the card was opened from. */
const rowOf = (inside: HTMLElement) => inside.closest("[data-live-person]")?.querySelector<HTMLElement>("[data-turn-seat]") ?? inside;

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
export function LivePerson({ run, live, name, time, context, words, children }: { run: ControlRunDTO; live: LiveTurn; name: ReactNode; time: ReactNode; context: ReactNode; words: string; children: ReactNode }) {
  const { ui } = useTurnWords();
  const key = personKey(run.placementId), open = live.people.has(key), part = live.now.get(run.id);
  const outcome = part?.outcome ?? null;
  const aim = partAim(part), awaited = !part && live.waiting, asked = useRef<HTMLSpanElement>(null), said = words.replace(/\s+/g, " ").trim();
  useFadeIn(asked, live.waiting);
  return <div data-live-person data-working-person={run.placementId} className="overflow-clip border-t border-rule text-xs last:rounded-b-md">
    <button type="button" data-turn-seat={key} aria-expanded={open} onClick={event => live.toggle(key, event.currentTarget)} className={ROW}>
      <span className="flex min-w-0 items-start gap-2"><span className="flex h-4.5 items-center"><WorkMark /></span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-soft">{name}<span className="sr-only">{ui("state.doing")}</span><span className="whitespace-nowrap tabular-nums">{time}</span></span>
        {context}<span className={CHEVRON}><DisclosureChevron open={open} /></span></span>
      {(aim || awaited) && <span ref={asked} className={`flex min-w-0 flex-col ${UNDER}`}>{aim ? <span data-turn-aim className="line-clamp-1 min-w-0 text-sm text-ink">{aim}</span>
        : <span aria-hidden className="flex h-5 items-center"><Bar className="h-3 w-3/5" /></span>}</span>}
      {!open && said && said !== aim && <span data-working-said dir="auto" className={`line-clamp-1 min-w-0 ${UNDER} ${aim || awaited ? "text-row-words" : "text-sm text-ink"}`}>{said}</span>}
      {outcome?.back && <span className={UNDER}><OutcomeLines outcome={outcome} seat={part!.seat} /></span>}</button>
    {/* Their part of the turn's work may come after it opened: it then moves to take it in, as a read placeholder gives way. */}
    <DisclosureBody release open={open} swap={part ? "read" : "wait"} className="mr-0 overflow-clip pr-0"><div className="px-4 pt-1 pb-3 pl-9.5 narrow:px-3 narrow:pl-8.5">{children}</div>
      {part && live.flowOf(part)}</DisclosureBody>
  </div>;
}

/** What was sent back of a person's reports: said with them wherever they stand in the card. */
export function LiveOutcome({ part: { outcome, seat } }: { part: Part }) {
  return outcome?.back ? <span className="mt-1 block text-xs"><OutcomeLines outcome={outcome} seat={seat} /></span> : null;
}

/** The way to a Task from its row opened in the card, said as a request's slip says it: only this press leaves the page. */
export function OpenTask({ task, onFollow }: { task: string; onFollow: (id: string) => void }) {
  const { t } = useTurnWords();
  return <div className="px-4 pt-0.5 pb-1.5 pl-9.5 text-xs narrow:px-3 narrow:pl-8.5"><button type="button" data-open-task={task} data-task-reference={task}
    onClick={event => followReference(event.currentTarget, task, () => onFollow(task))}
    className="inline-flex min-h-7 items-center gap-1 text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-11">
    {t("reportFeed.row.openTask", { task })}<Icon name="right" className="size-3" /></button></div>;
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
  const foot = inTurn ? <span className="min-w-0 flex-1">{t("turns.work")}</span>
    : <span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="flex-none whitespace-nowrap">{t("turns.live.flow", { at: clock(ask?.at ?? turn.head.from) })}</span>{ask && <span className="min-w-0 truncate text-row-words">{ask.words}</span>}</span>;
  return <div data-live-flow className="overflow-clip rounded-t-md text-xs">
    <div ref={end}>{live.waiting ? <RegionSkeleton shape="turnWorkLine" className="border-b border-rule *:h-9.75 narrow:*:h-10.75" />
      : any && <button type="button" data-turn-everyone aria-expanded={all} onClick={event => pickAll(event.currentTarget)} className="group/row flex min-h-10 w-full items-center gap-2 border-b border-rule px-4 text-left text-soft hover:bg-(--card-hover) hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11 narrow:px-3">{foot}<DisclosureChevron open={all} /></button>}</div>
    <DisclosureBody release open={all} className="mr-0 overflow-clip border-b border-rule pr-0">{flow(null)}</DisclosureBody>
  </div>;
}

/** Those who are done in this turn: whatever of it is not going on now. */
export function LiveRest({ live }: { live: LiveTurn }) {
  const { t, role, clock } = useTurnWords();
  const [more, setMore] = useState(false);
  const { turn, read, work, done, people, toggle, flowOf } = live, onFollow = turn?.onFollow;
  const listed = more ? done : done.filter((each, at) => at < LISTED || !!each.outcome?.back || people.has(each.key));
  const list = useRef<HTMLUListElement>(null);
  const keys = listed.map(each => each.key).join("\n");
  useRowsMove(list, keys);
  if (!turn) return null;
  if (read.isError && !work) return <div className="border-t border-rule px-4 py-3 text-xs narrow:px-3"><ReadFailure error={read.error} what={t("turns.workUnread")} retry={() => read.refetch()} /></div>;
  return <div className="overflow-clip rounded-b-md text-xs">
    <DisclosureBody open swap={keys} className="mr-0 overflow-clip pr-0"><ul ref={list} className="m-0 list-none p-0">{listed.map(part => { const { key, seat, at, words, outcome } = part; return <li key={key} data-moving-row={key} data-live-person className="border-t border-rule">
      <button type="button" data-turn-seat={key} aria-expanded={people.has(key)} onClick={event => toggle(key, event.currentTarget)} className={ROW}>
        <span className="flex min-w-0 items-start gap-2"><span className="flex h-4.5 w-3.5 flex-none items-center text-muted"><Icon name="check" className="size-3.5" /></span>
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-soft"><span className="whitespace-nowrap">{role(seat)}</span><span className="whitespace-nowrap">{seatModel(seat)}</span><span className="whitespace-nowrap tabular-nums">{t("turns.live.reported", { at: clock(at) })}</span></span>
          <span className={CHEVRON}><DisclosureChevron open={people.has(key)} /></span></span>
        <span className={`line-clamp-1 min-w-0 text-row-words ${UNDER}`}>{words}</span>
        {speaks(outcome) && <span className={UNDER}><OutcomeLines outcome={outcome!} seat={seat} /></span>}</button>
      <DisclosureBody release open={people.has(key)} className="mr-0 overflow-clip pr-0">{seat.role === "child" && seat.task && onFollow && <OpenTask task={seat.task} onFollow={onFollow} />}{flowOf(part)}</DisclosureBody></li>; })}
      {listed.length < done.length && <li className="border-t border-rule"><button type="button" onClick={() => setMore(true)} className="min-h-9 w-full px-4 pl-9.5 text-left text-soft hover:bg-(--card-hover) hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11 narrow:pl-8.5">{t("turns.moreSeats", { count: done.length - listed.length })}</button></li>}</ul></DisclosureBody>
  </div>;
}
