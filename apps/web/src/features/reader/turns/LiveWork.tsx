import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import type { TurnJob, TurnSeat, TurnWork as Work } from "@alpacawork/contract";
import type { LiveRunDTO } from "@alpacawork/contract/control";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { CapCentred } from "@/components/ui/text-mark";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { AgentLabel } from "@/features/people/AgentLabel";
import { seatOutcome, workItems, type SeatOutcome } from "@/domain/history-turns";
import type { ChildWork } from "@/domain/working";
import { useFadeIn, useRowsMove } from "@/lib/motion";
import { useHandOver } from "../hand-over";
import { watchCut } from "@/lib/words-cut";
import { forgetInnerScroll, keepPressedRow } from "../reading-position";
import { followReference } from "@/state/reader-position";
import { OutcomeLines } from "./TurnAgents";
import { TurnReportBody, type WorkReading } from "./TurnJob";
import { EVERYONE, useTurnWork, type TurnWorkProps } from "./TurnWork";
import { seatModelLabel, useTurnWords } from "./turn-words";

/** How many of those who are done the card lists unasked, the latest first; those whose work was sent back are always among them. */
const LISTED = 3;

/** One person's part of a turn, whatever seats it went over (another model is another seat): those on one seat each have their own. `seat` is the last. */
type Part = { key: string; seat: TurnSeat; jobs: readonly TurnJob[]; ids: ReadonlySet<string>; outcome: SeatOutcome | null };
type DonePart = Part & { at: string; words: string; reportKey: string; reportJob: TurnJob };

export const personKey = (placement: string) => `@person:${placement}`;
/** A turn's work as if this part's jobs, and no others, were done on its seat. */
const partWork = (work: Work, { seat, ids }: Pick<Part, "seat" | "ids">): Work => ({ ...work, jobs: work.jobs.flatMap(job => ids.has(job.id) ? [{ ...job, seat: seat.key }] : job.seat === seat.key ? [] : [job]) });
/** What a person was asked last is what they are at. */
export const partAim = (part: Part | undefined) => part?.jobs.filter(job => job.request).at(-1)?.request?.words;

export type LiveDisclosure = {
  people: (turnKey: string) => ReadonlySet<string>;
  togglePerson: (turnKey: string, key: string) => void;
  rowStates: (turnKey: string) => ReadonlyMap<string, boolean>;
  toggleReport: (turnKey: string, reportKey: string, personKey: string, currentlyOpen: boolean) => void;
  moreDone: (turnKey: string) => boolean;
  toggleMoreDone: (turnKey: string) => void;
};

/** Latest reported job's `report:<job.id>` key for each member/child person key in a turn's work. */
export function latestReportKeysByPerson(work: Work): ReadonlyMap<string, string> {
  const seats = new Map(work.seats.map(seat => [seat.key, seat]));
  const latest = new Map<string, { at: string; key: string }>();
  for (const job of work.jobs) {
    const receivedAt = job.report?.receivedAt;
    if (!receivedAt) continue;
    const seat = seats.get(job.seat);
    if (!seat || (seat.role !== "member" && seat.role !== "child")) continue;
    const person = job.placement && seat.role === "member" ? personKey(job.placement) : seat.key;
    const prior = latest.get(person);
    if (!prior || prior.at <= receivedAt) latest.set(person, { at: receivedAt, key: `report:${job.id}` });
  }
  return new Map([...latest].map(([person, { key }]) => [person, key]));
}

/** What the card of the work going on says of the turn it is for: who works and on what, who is done, and the way to all of it. */
export function useLiveTurn(turn: TurnWorkProps | null, liveWork: Work | null, runs: readonly LiveRunDTO[], below: readonly ChildWork[], disclosure?: LiveDisclosure) {
  const box = useRef<HTMLDivElement>(null);
  const reading = useTurnWork(turn, box, true, liveWork);
  const { work, read } = reading, open = turn?.open ?? null, records = turn?.records;
  // The current work and the turn's canonical jobs decide who appears in each section.
  const whoNow = runs.map(run => `${run.id} ${run.placementId}`).join("\n"), belowNow = below.map(each => each.id).join("\n");
  const parts = useMemo(() => {
    const now = new Map<string, Part>(), done: DonePart[] = [];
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
      const reported = inOrder(job => job.report?.receivedAt, jobs.filter(job => job.report?.receivedAt)).at(-1);
      if (reported?.report) done.push({
        ...part, seat: seats.get(reported.seat)!, at: reported.report.receivedAt!, words: reported.report.words,
        reportKey: `report:${reported.id}`, reportJob: reported,
      });
    }
    done.sort((a, b) => a.at < b.at ? 1 : -1);
    return { now, done, any: workItems(work, records ?? []).length > 0 };
  }, [work, whoNow, belowNow, records]);
  // Who stands open, scoped by turn and person: owned above card placement (Feed's chosen) so moving the card
  // from the top of History into its turn keeps open reports and list overflow intact.
  const turnKey = turn?.turnKey ?? "";
  const [localOpened, setLocalOpened] = useState<ReadonlySet<string>>(NOBODY);
  const [localRowStates, setLocalRowStates] = useState<ReadonlyMap<string, boolean>>(NO_ROW_STATES);
  const [localMore, setLocalMore] = useState<ReadonlySet<string>>(NOBODY);
  const toggle = useCallback((key: string, row: HTMLElement) => {
    keepPressedRow(row);
    if (disclosure) { disclosure.togglePerson(turnKey, key); return; }
    const scoped = `${turnKey}\n${key}`;
    setLocalOpened(now => { const next = new Set(now); if (!next.delete(scoped)) next.add(scoped); return next; });
  }, [disclosure, turnKey]);
  const toggleReport = useCallback((reportKey: string, person: string, currentlyOpen: boolean, row: HTMLElement) => {
    keepPressedRow(row);
    if (disclosure) { disclosure.toggleReport(turnKey, reportKey, person, currentlyOpen); return; }
    const scopedRow = `${turnKey}\n${reportKey}`, scopedPerson = `${turnKey}\n${person}`;
    setLocalRowStates(now => { const next = new Map(now); next.set(scopedRow, !currentlyOpen); return next; });
    setLocalOpened(now => {
      const next = new Set(now);
      if (currentlyOpen) { if (!next.delete(scopedPerson)) return now; }
      else next.add(scopedPerson);
      return next;
    });
  }, [disclosure, turnKey]);
  const people = useMemo(() => {
    if (disclosure) return disclosure.people(turnKey);
    const prefix = `${turnKey}\n`;
    const active = new Set<string>();
    for (const entry of localOpened) if (entry.startsWith(prefix)) active.add(entry.slice(prefix.length));
    return active;
  }, [disclosure, localOpened, turnKey]);
  const rowStates = useMemo(() => {
    if (disclosure) return disclosure.rowStates(turnKey);
    const prefix = `${turnKey}\n`;
    const active = new Map<string, boolean>();
    for (const [entry, value] of localRowStates) if (entry.startsWith(prefix)) active.set(entry.slice(prefix.length), value);
    return active;
  }, [disclosure, localRowStates, turnKey]);
  const more = disclosure ? disclosure.moreDone(turnKey) : localMore.has(turnKey);
  const toggleMore = useCallback(() => {
    if (disclosure) { disclosure.toggleMoreDone(turnKey); return; }
    setLocalMore(now => { const next = new Set(now); if (!next.delete(turnKey)) next.add(turnKey); return next; });
  }, [disclosure, turnKey]);
  return { box, turn, ...reading, waiting: !!turn && turn.head.seats > 1 && !work && read.isFetching, ...parts, people, toggle, rowStates, toggleReport, more, toggleMore, all: open === EVERYONE };
}
export type LiveTurn = ReturnType<typeof useLiveTurn>;
const NOBODY: ReadonlySet<string> = new Set();
const NO_ROW_STATES: ReadonlyMap<string, boolean> = new Map();

/** Only what is off the usual way is said in the card: work sent back, set aside or failed. */
const speaks = (outcome: SeatOutcome | null) => !!outcome && !!(outcome.back || outcome.dropped || outcome.failed);
/** Every row of the card has one frame: the same room round it, pressed or still. Its rule above is its list's. */
export const CARD_ROW = "flex w-full min-w-0 flex-col px-4 py-3 text-left narrow:px-3";
/** A row that opens or leads somewhere lights whole as it is pointed at. */
export const CARD_HOVER = "group/row cursor-pointer hover:bg-(--card-hover)";
/** Where the keys reach a press: ringed inside its edges. */
const CARD_RING = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink";
/** A row that is itself the press: it lights whole, and is ringed inside its edges where the keys reach it. */
export const CARD_PRESS = `${CARD_HOVER} ${CARD_RING}`;
/**
 * A press in a row whose frame lights instead (`LiveRest`'s `li`): it lays no ink itself, so pointing at the head lights
 * the body under it too, once, and the body's own ground stays as it is.
 */
const CARD_PRESS_FRAME = `group/row cursor-pointer ${CARD_RING}`;
/** That frame: pointed at its head, the whole of it — the opened body included — takes the ink, and nowhere else. */
const CARD_FRAME = "hover:has-[>button[data-turn-seat]:hover]:bg-(--card-hover)";
/** The one-line press under a list of the card that shows the rest of it. */
const CARD_MORE = `${CARD_PRESS} flex min-h-10 w-full items-center gap-2 px-4 text-left text-xs text-soft hover:text-ink narrow:min-h-11 narrow:px-3`;
const WORDS = "text-row-words";

/** The card's row that shows the rest of a list and folds it again, with the end every row has. */
export function MoreRow({ open, onToggle, children, ...rest }: { open: boolean; onToggle: (from: HTMLElement) => void; children: ReactNode } & Record<`data-${string}`, unknown>) {
  return <button type="button" {...rest} aria-expanded={open} onClick={event => onToggle(event.currentTarget)} className={CARD_MORE}>
    <span className="cap-box min-w-0 flex-1">{children}</span><CardEnd open={open} /></button>;
}

/**
 * Where every row of the card ends: its ⌄ where it opens (`open`), its → where it leads to a Task (`task`), else nothing.
 * One width and one edge for both, so every meter before it ends on one line.
 */
export function CardEnd({ open, task }: { open?: boolean; task?: string }) {
  const { t } = useTurnWords();
  return <CapCentred data-working-chevron className="w-[calc(--spacing(4)*20/24)] flex-none justify-end text-xs">
    {task ? <><Icon name="right" className="press-end size-3 flex-none [--edge-press:--spacing(3)] [--edge-icon:--spacing(3)] text-muted group-hover/row:text-ink" />
      {/* Said after the row's own words, which stay its name: where the press leads. */}
      <span className="sr-only">{t("reportFeed.row.openTask", { task })}</span></>
      : open !== undefined && <DisclosureChevron open={open} />}</CapCentred>;
}

/** What was sent back of a person's reports: said with them wherever they stand in the card. */
export function LiveOutcome({ part: { outcome, seat } }: { part: Part }) {
  return outcome?.back ? <span className="mt-1 block text-xs"><OutcomeLines outcome={outcome} seat={seat} /></span> : null;
}

/**
 * The way to everything that was done for the turn, at the foot of the card, under who is at it. Its last state is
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
    : <span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="flex-none whitespace-nowrap">{t("turns.live.flow", { at: clock(ask?.at ?? turn.head.from) })}</span>{ask && <span className={`min-w-0 truncate ${WORDS}`}>{ask.words}</span>}</span>;
  return <div data-live-flow className="text-xs">
    <div ref={end}>{live.waiting ? <RegionSkeleton shape="turnWorkLine" className="border-t border-rule *:h-9.75 narrow:*:h-10.75" />
      : any && <div className="border-t border-rule"><MoreRow data-turn-everyone open={all} onToggle={pickAll}>{foot}</MoreRow></div>}</div>
    {/* Ruled off inside what it opens, so closed, nothing of it shows: no line is left at the card's foot. */}
    <DisclosureBody release open={all} className="mr-0 overflow-clip pr-0"><div className="border-t border-rule">{flow()}</div></DisclosureBody>
  </div>;
}

/** The working card's sections share the same motion when people move between them. */
export function WorkingSection({ children }: { children: ReactNode }) {
  return <div data-motion-content className="flow-root overflow-clip"><div className="flow-root">{children}</div></div>;
}

/** Those who are done in this turn: whatever of it is not going on now. */
export function LiveRest({ live }: { live: LiveTurn }) {
  const { t } = useTurnWords();
  const { turn, read, work, done, people, rowStates, toggleReport, more, toggleMore } = live;
  const isDoneOpen = (each: DonePart) => people.has(each.key) && rowStates.get(each.reportKey) !== false;
  const folded = done.filter((each, at) => at < LISTED || !!each.outcome?.back || isDoneOpen(each));
  const listed = more ? done : folded;
  const list = useRef<HTMLUListElement>(null);
  const keys = listed.map(each => each.key).join("\n");
  useRowsMove(list, keys);
  const reading = useMemo<WorkReading | null>(() => turn
    ? { task: turn.task, taskId: turn.task.id, turnKey: turn.turnKey, onFollow: turn.onFollow, surface: "live-done" }
    : null, [turn?.task, turn?.turnKey, turn?.onFollow]);
  if (!turn || !reading) return null;
  if (read.isError && !work) return <div className="border-t border-rule px-4 py-3 text-xs narrow:px-3"><ReadFailure error={read.error} what={t("turns.workUnread")} retry={() => read.refetch()} /></div>;
  return <WorkingSection>
    <ul ref={list} className="m-0 list-none p-0 text-xs">{listed.map(each => <li key={each.key} data-moving-row={each.key} data-live-person className={`border-t border-rule ${CARD_FRAME}`}>
      <DoneRow part={each} reading={reading} open={isDoneOpen(each)} toggle={toggleReport} onFollow={turn.onFollow} /></li>)}
      {folded.length < done.length && <li className="border-t border-rule"><MoreRow open={more} onToggle={toggleMore}>
        {more ? t("reportFeed.childWorking.fold") : t("turns.moreSeats", { count: done.length - folded.length })}</MoreRow></li>}</ul>
  </WorkingSection>;
}

/**
 * One who is done, said as a History row is: when they reported, who, then their report's first sentence. A Task's row
 * leads to it; a person's row opens only when their words are cut short or have a fuller body, using the same report
 * body component as History's TurnFlow so width, wrapping, frame, and inner scroll match across handoff.
 */
function DoneRow({ part: { key, reportKey, reportJob, seat, at, words, outcome }, reading, open, toggle, onFollow }: { part: DonePart; reading: WorkReading; open: boolean;
  toggle: (reportKey: string, personKey: string, currentlyOpen: boolean, row: HTMLElement) => void; onFollow: (id: string) => void }) {
  const { t, role, clock } = useTurnWords();
  const button = useRef<HTMLButtonElement>(null);
  const task = seat.role === "child" ? seat.task ?? undefined : undefined;
  const model = !task && seatModelLabel(seat);
  const more = !task && !reportJob.report?.failure && !!reportJob.report?.more;
  // Measured where it is folded (watchCut, as a History row's words): the row is a button or a still box by the answer,
  // so its words are drawn anew when it turns, and the watch moves to them with it.
  const [cut, setCut] = useState(false);
  const measured = !task && !open && !more;
  const said = useCallback((box: HTMLSpanElement | null) => {
    if (measured && box) return watchCut(box, setCut);
  }, [measured, words]); // eslint-disable-line react-hooks/exhaustive-deps -- measured anew for new words
  const opens = !task && (open || more || !!words && cut);
  const anchorKey = reading.turnKey ? `turn-row:${reading.turnKey}:${reportKey}` : undefined;
  const readingAnchor = open && !task ? anchorKey : undefined;
  const handleToggle = useCallback((row: HTMLElement) => {
    if (open && anchorKey) {
      const area = row.closest<HTMLElement>("[data-reader-content]");
      if (area) forgetInnerScroll(area, anchorKey);
    }
    toggle(reportKey, key, open, row);
  }, [open, anchorKey, toggle, reportKey, key]);
  const close = useCallback(() => {
    if (button.current) {
      handleToggle(button.current);
      button.current.focus({ preventScroll: true });
    }
  }, [handleToggle]);
  // What its opened body shows, as TurnJob's DetailRow is told it (wait, then the words): the body moves to it rather
  // than taking its height at once, and it stays while it folds.
  const [arrival, setArrival] = useState("wait");
  // Its first line hands over to the body as it opens, as History's rows hand theirs over: folded away over the body's
  // own step, never taken away in a frame, so the rows under it only move down as it opens and up as it closes.
  const preview = useRef<HTMLSpanElement>(null);
  const leaving = useHandOver(!task && open, preview);
  const head = <span className="flex min-w-0 items-baseline gap-2">
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-soft"><span className="whitespace-nowrap tabular-nums">{t("turns.live.reported", { at: clock(at) })}</span>
      <span className="flex min-w-0 max-w-full items-center gap-1.5">
        <span className="flex-none whitespace-nowrap font-medium text-muted">{role(seat)}</span>
        {model && <AgentLabel label={model} agent={seat.agent ?? undefined} mark={!!seat.agent} />}
      </span>
    </span>
    <CardEnd task={task} open={opens ? open : undefined} /></span>;
  const foldedBody = <>
    <span ref={said} data-working-said dir="auto" className={`mt-1 min-w-0 text-sm ${WORDS} [overflow-wrap:anywhere] group-hover/row:text-ink narrow:mt-1.5 line-clamp-1`}>{words}</span>
    {speaks(outcome) && <span className="mt-1"><OutcomeLines outcome={outcome!} seat={seat} /></span>}</>;
  // The same line, kept whole while it folds: its own room (the line's foot under the press's) goes with it, so the
  // press is the same height closed and open.
  const handOverBody = <span ref={preview} className="block overflow-clip"><span className="flex flex-col pb-1">{foldedBody}</span></span>;
  const frame = `${CARD_ROW} text-xs`;
  if (task) return <button type="button" data-turn-seat={key} data-open-task={task} data-task-reference={task}
    onClick={event => followReference(event.currentTarget, task, () => onFollow(task))} className={`${frame} ${CARD_PRESS_FRAME}`}>{head}{foldedBody}</button>;
  if (!opens) return <div data-turn-seat={key} className={frame}>{head}{foldedBody}</div>;
  const home = seat.task ?? reading.taskId;
  // One press for both states, with its body in a disclosure that stays while it folds: opening and closing move its
  // height, and so does the whole report taking the place of the first line that was known (TurnJob's DetailRow).
  return <>
    <button ref={button} type="button" data-turn-seat={key} aria-expanded={open}
      onClick={event => handleToggle(event.currentTarget)} className={`${frame} pb-2 ${CARD_PRESS_FRAME}`}>{head}{(!open || leaving) && handOverBody}</button>
    <DisclosureBody release open={open} swap={arrival} className="mr-0 overflow-clip pr-0">
      <div className="px-4 pb-1 text-xs narrow:px-3">
        <div data-working-said>
          <TurnReportBody job={reportJob} text={words} home={home} reading={reading} readingAnchor={readingAnchor} close={close} say={setArrival} />
        </div>
        {speaks(outcome) && <span className="mt-1 block pb-2"><OutcomeLines outcome={outcome!} seat={seat} /></span>}
      </div>
    </DisclosureBody>
  </>;
}
