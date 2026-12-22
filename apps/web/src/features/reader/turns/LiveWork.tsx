import { useCallback, useMemo, useRef, type ReactNode } from "react";
import type { TurnJob, TurnSeat, TurnWork as Work } from "@alpacawork/contract";
import type { LiveRunDTO } from "@alpacawork/contract/control";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { CapCentred } from "@/components/ui/text-mark";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { seatOutcome, workItems, type SeatOutcome } from "@/domain/history-turns";
import { useFadeIn } from "@/lib/motion";
import { keepPressedRow } from "../reading-position";
import { OutcomeLines } from "./TurnAgents";
import { EVERYONE, useTurnWork, type TurnWorkProps } from "./TurnWork";
import { useTurnWords } from "./turn-words";

/** One person's part of a turn, whatever seats it went over (another model is another seat): those on one seat each have their own. `seat` is the last. */
type Part = { key: string; seat: TurnSeat; jobs: readonly TurnJob[]; ids: ReadonlySet<string>; outcome: SeatOutcome | null };

export const personKey = (placement: string) => `@person:${placement}`;
/** A turn's work as if this part's jobs, and no others, were done on its seat. */
const partWork = (work: Work, { seat, ids }: Pick<Part, "seat" | "ids">): Work => ({ ...work, jobs: work.jobs.flatMap(job => ids.has(job.id) ? [{ ...job, seat: seat.key }] : job.seat === seat.key ? [] : [job]) });
/** What a person was asked last is what they are at: their work put right again, when it sends a result of theirs back. */
export const partAim = (part: Part | undefined) => {
  const request = part?.jobs.filter(job => job.request).at(-1)?.request;
  return request ? { words: request.words, again: !!request.again } : undefined;
};

/** Disclosure state for active agent rows in WorkingCard for a single live turn, owned by FeedChosenStore. */
export type LiveDisclosure = {
  people: ReadonlySet<string>;
  togglePerson: (key: string) => void;
};

/** What the card of the work going on says of the turn it is for: who is running and on what, and the way to all exchanges. */
export function useLiveTurn(turn: TurnWorkProps | null, liveWork: Work | null, runs: readonly LiveRunDTO[], disclosure: LiveDisclosure) {
  const box = useRef<HTMLDivElement>(null);
  const reading = useTurnWork(turn, box, true, liveWork);
  const { work, read } = reading, open = turn?.open ?? null, records = turn?.records;
  // The current runs and the turn's canonical jobs decide who is active and how many reports are in the exchange flow.
  const whoNow = runs.map(run => `${run.id} ${run.placementId}`).join("\n");
  const parts = useMemo(() => {
    const now = new Map<string, Part>();
    if (!work) return { now, any: false, reports: 0, failedReports: 0 };
    const runOf = new Map(whoNow ? whoNow.split("\n").map(line => { const [id, placement] = line.split(" "); return [personKey(placement!), id!] as const; }) : []);
    const held = new Map<string, TurnJob[]>(), seats = new Map(work.seats.map(seat => [seat.key, seat]));
    let reports = 0, failedReports = 0;
    for (const job of work.jobs) {
      if (job.report) {
        reports++;
        if (job.report.failure) failedReports++;
      }
      const seat = seats.get(job.seat);
      if (!seat || seat.role !== "member" || !job.placement) continue;
      const key = personKey(job.placement);
      if (!runOf.has(key)) continue;
      held.set(key, [...held.get(key) ?? [], job]);
    }
    const inOrder = (at: (job: TurnJob) => string | undefined, jobs: readonly TurnJob[]) => [...jobs].sort((a, b) => (at(a) ?? "") < (at(b) ?? "") ? -1 : 1);
    for (const [key, all] of held) {
      const jobs = inOrder(job => job.request?.at ?? job.at ?? job.report?.at, all), of = { key, seat: seats.get(jobs.at(-1)!.seat)!, jobs, ids: new Set(jobs.map(job => job.id)) };
      const part: Part = { ...of, outcome: seatOutcome(partWork(work, of), of.seat.key) }, run = runOf.get(key);
      if (run) now.set(run, part);
    }
    return { now, any: workItems(work, records ?? []).length > 0, reports, failedReports };
  }, [work, whoNow, records]);
  // Who stands open is owned by the caller (FeedChosenStore) and already scoped to this turn.
  const { people, togglePerson } = disclosure;
  const toggle = useCallback((key: string, row: HTMLElement) => {
    keepPressedRow(row);
    togglePerson(key);
  }, [togglePerson]);
  return { box, turn, ...reading, waiting: !!turn && turn.head.seats > 1 && !work && read.isFetching, ...parts, people, toggle, all: open === EVERYONE };
}
export type LiveTurn = ReturnType<typeof useLiveTurn>;

/** Every row of a framed card shares one horizontal inset (`--card-px`, falling back to `--history-inset`). */
export const CARD_ROW = "flex w-full min-w-0 flex-col px-[var(--card-px,var(--history-inset))] py-3 text-left";
/** A row that opens or leads somewhere lights whole as it is pointed at. */
export const CARD_HOVER = "group/row cursor-pointer hover:bg-(--card-hover)";
/** Where the keys reach a press inside a card: ringed inside its edges under both app and inbox column rules. */
export const CARD_RING = "focus-inset focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink";
/** A row that is itself the press: it lights whole, and is ringed inside its edges where the keys reach it. */
export const CARD_PRESS = `${CARD_HOVER} ${CARD_RING}`;
/** Full-bleed single-line disclosure row shared by WorkingCard and History card footers. */
export const CARD_DISCLOSURE_ROW = "flex min-h-10 w-full items-center gap-2 px-[var(--card-px,var(--history-inset))] text-left narrow:min-h-11";
const CARD_MORE = `${CARD_PRESS} ${CARD_DISCLOSURE_ROW} text-xs text-soft hover:text-ink`;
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

/** What was sent back of a person's reports, and why: said once their row is opened, wherever they stand in the card. */
export function LiveOutcome({ part: { outcome, seat }, open }: { part: Part; open: boolean }) {
  return open && outcome?.back ? <span className="mt-1 block text-xs"><OutcomeLines outcome={outcome} seat={seat} /></span> : null;
}

/**
 * The way to everything that was done for the turn, at the foot of the card, under who is at it. Its last state is
 * kept while it is read, so what comes after it stays where it is. `inTurn`: the card stands in its turn, at its top
 * and over the words it is for, so its way to the whole work is the work's details.
 */
export function LiveFlow({ live, ask, inTurn }: { live: LiveTurn; ask: { at: string; words: string } | null; inTurn?: boolean }) {
  const { t, clock } = useTurnWords();
  const { turn, read, work, all, any, reports, failedReports, pickAll, flow } = live;
  const end = useRef<HTMLDivElement>(null);
  useFadeIn(end, live.waiting);
  if (!turn) return null;
  if (read.isError && !work) {
    return <div data-live-flow className="border-t border-rule px-4 py-3 text-xs narrow:px-3">
      <ReadFailure error={read.error} what={t("turns.workUnread")} retry={() => read.refetch()} />
    </div>;
  }
  const reportsBadge = reports > 0 ? (
    <span data-live-flow-reports data-live-flow-failed={failedReports > 0 || undefined}
      className={`ml-auto inline-flex flex-none items-center gap-1 whitespace-nowrap font-medium tabular-nums ${failedReports > 0 ? "text-error" : "text-muted"}`}>
      {failedReports > 0 && <Icon name="error" className="size-3 flex-none" />}
      <span>{t("turns.live.reports", { count: reports })}</span>
      {failedReports > 0 && <span className="sr-only">{t("turns.live.reportsFailed", { count: failedReports })}</span>}
    </span>
  ) : null;
  const foot = inTurn
    ? <span className="flex min-w-0 items-center gap-2"><span className="min-w-0 truncate">{t("turns.live.exchanges")}</span>{reportsBadge}</span>
    : <span className="flex min-w-0 items-center gap-2"><span className="flex-none whitespace-nowrap">{t("turns.live.flow", { at: clock(ask?.at ?? turn.head.from) })}</span>{ask && <span className={`min-w-0 flex-1 truncate ${WORDS}`}>{ask.words}</span>}{reportsBadge}</span>;
  return <div data-live-flow className="text-xs">
    <div ref={end}>{live.waiting ? <RegionSkeleton shape="turnWorkLine" className="border-t border-rule *:h-9.75 narrow:*:h-10.75" />
      : any && <div className="border-t border-rule"><MoreRow data-turn-everyone open={all} onToggle={pickAll}>{foot}</MoreRow></div>}</div>
    {/* TurnFlow draws its own top rule inside what opens, so closed, no line is left at the card's foot. */}
    <DisclosureBody release open={all}>{flow()}</DisclosureBody>
  </div>;
}

/** The working card's sections share the same motion when people move between them. */
export function WorkingSection({ children }: { children: ReactNode }) {
  return <div data-motion-content className="flow-root overflow-clip"><div className="flow-root">{children}</div></div>;
}
