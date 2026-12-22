import { memo, useContext, useMemo, useRef, type ComponentProps, type ReactNode, type RefObject } from "react";
import type { TurnSeat, TurnWork } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { tokenText } from "@/domain/tokens";
import { AgentLabel } from "@/features/people/AgentLabel";
import { adopted, askedOf, isAsker, listedSeats, seatOutcome, type SeatOutcome } from "@/domain/history-turns";
import { flowRowSelected, flowRowTarget, type FlowProjection } from "@/domain/flow-participants";
import { useNow } from "@/state/clock";
import { Rising } from "@/components/ui/rising";
import { useRowsMove } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { isRunMoving } from "@alpacawork/contract/run";
import type { PeopleIndex } from "@/domain/people";
import { keepPressedRow } from "../reading-position";
import { TaskPeople } from "../working-context";
import { TURN_END_WIDTH } from "./TurnHeaderLine";
import { EndWord, Said, SeatGlyph, SENT_BACK_INK, seatModelLabel, Uses, useTurnWords } from "./turn-words";

const NOBODY: ReadonlyMap<string, readonly number[]> = new Map();
/** The seats someone works on now, by when their Runs started. */
function liveStarts(work: TurnWork, people: PeopleIndex | null): ReadonlyMap<string, readonly number[]> {
  if (!people || !work.jobs.some(job => !job.report) && !work.working.some(each => each.to === null)) return NOBODY;
  const starts = new Map<string, number[]>(), add = (seat: string, at: string) => { starts.set(seat, [...starts.get(seat) ?? [], Date.parse(at)]); };
  // A seat's open line says when its Run started; one not drawn yet (or the Coordinator's) is told by its jobs'.
  const own = new Set(work.working.filter(each => each.to === null).map(each => each.seat));
  for (const each of work.working) if (each.to === null) add(each.seat, each.from);
  for (const job of work.jobs) if (!own.has(job.seat)) for (const id of job.runs) {
    const run = people.runs.get(id);
    if (run?.startedAt && !run.endedAt && isRunMoving(run.state)) add(job.seat, run.startedAt);
  }
  return starts;
}

const FIGURES = "grid flex-none grid-cols-[4.25rem_3.5rem] text-right tabular-nums text-soft";
const SEAT_LINE = "flex items-center gap-2 px-card";
const SEAT_ROW = `${SEAT_LINE} min-h-9 border-t border-line py-1.5 narrow:min-h-11`;
/** A row as the participant filter: the picked one stands on the tint, and the others step back. */
const SEAT_PRESS = "group/seat focus-inset w-full cursor-pointer text-left transition-[background-color,opacity] duration-(--motion-base) ease-out hover:bg-(--hover) active:bg-press aria-pressed:bg-tint group-data-seat-filter/seats:aria-[pressed=false]:opacity-48 group-data-seat-filter/seats:aria-[pressed=false]:hover:opacity-100 group-data-seat-filter/seats:aria-[pressed=false]:focus-visible:opacity-100";
const FILTER_HINT = "opacity-0 transition-opacity duration-(--motion-base) ease-out group-hover/seat:opacity-72 group-focus-visible/seat:opacity-72";
type Counts = Record<"back" | "failed" | "dropped" | "adopted", number>;
type Row = { seat: TurnSeat; outcome: SeatOutcome | null; counts: Counts | null };
/** The rows of a turn's list, each with what became of its own reports: one that another was asked to put right counts there. */
export function rowsOf(work: TurnWork): Row[] {
  return listedSeats(work).map(seat => {
    const outcome = isAsker(seat) || seat.role === "owner" ? null : seatOutcome(work, seat.key);
    const of = (is: (job: TurnWork["jobs"][number]) => unknown) => work.jobs.filter(job => job.seat === seat.key && job.report && is(job)).length;
    return { seat, outcome, counts: outcome && { back: outcome.back?.times ?? 0, failed: outcome.failed, dropped: outcome.dropped?.count ?? 0, adopted: of(job => !job.report!.failure && job.verdicts.some(adopted)) } };
  });
}
const summed = (rows: readonly Row[]) => rows.reduce<Counts>((sum, { counts }) => counts ? { back: sum.back + counts.back, failed: sum.failed + counts.failed, dropped: sum.dropped + counts.dropped, adopted: sum.adopted + counts.adopted } : sum, { back: 0, failed: 0, dropped: 0, adopted: 0 });
/** How a turn's reports were taken, its agents together, where more than one has a count of its own. */
export const tallyOf = (rows: readonly Row[]) => rows.filter(row => row.counts).length < 2 ? null : summed(rows);

/** Which rows a list has: it moves when these change. */
export const rowKeys = (rows: readonly Row[]) => rows.map(row => row.seat.key).join("\n");
/**
 * A turn's agents, one line each: who, on what model, how their reports were taken, and how long and how many tokens
 * each took, under the list's column labels. Two or more end on their tokens together (`total`).
 * Under a timeline, each row is the participant filter
 * for that timeline; without one it is a quiet list with nothing to press. What each did is the work under the list.
 */
const TurnSeats = memo(function TurnSeats({ rows, starts, total, seatFilter, onSeatFilterChange, projection, interactive }: {
  rows: readonly Row[]; starts: ReadonlyMap<string, readonly number[]>; total: number | null;
  seatFilter: string | null; onSeatFilterChange: (seat: string | null) => void;
  projection: FlowProjection; interactive: boolean;
}) {
  const { t, role } = useTurnWords();
  const list = useRef<HTMLUListElement>(null);
  useRowsMove(list, rowKeys(rows));
  if (!rows.length) return null;
  return <ul ref={list} data-turn-seats data-seat-filter={interactive && seatFilter !== null ? "" : undefined}
    className="group/seats m-0 flex list-none flex-col p-0">
    <li data-turn-seat-columns aria-hidden="true" className={`${SEAT_LINE} justify-end py-1`}>
      <span className={FIGURES}><span>{t("turns.columns.time")}</span><span>{t("turns.columns.tokens")}</span></span>
      <span className={TURN_END_WIDTH} />
    </li>
    {rows.map(({ seat, counts }) => {
    const model = seatModelLabel(seat), picked = interactive && flowRowSelected(projection, seatFilter, seat.key);
    const target = flowRowTarget(projection, seat.key);
    const seatName = seat.agents > 1 ? `${role(seat)}${t("turns.people", { count: seat.agents })}` : role(seat);
    const content = <>
      {/* Where the model or how its reports were taken do not fit beside the name, they go whole to the line under it.
          A model longer than that line wraps: this is where its name is read in full. The counts are said in words: no
          column names them. The mark stands on the name's line, however many lines the rest takes. */}
      <span className="flex min-w-0 flex-1 items-start gap-1.5"><span className="flex h-lh w-3.5 flex-none items-center justify-center"><SeatGlyph role={seat.role} /></span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5"><span className="min-w-0 max-w-full truncate font-semibold text-ink">{role(seat)}</span>
          {/* A model boxed to its capitals is shorter than a line: wrapped alone, a zero-width letter keeps the line's height. */}
          <span data-filled={!!model || seat.agents > 1 || undefined} className="flex min-w-0 max-w-full items-baseline text-soft data-filled:before:content-['\200b']">{model && <AgentLabel data-turn-seat-model wrap label={model} agent={seat.agent ?? undefined} mark={!!seat.agent} />}{seat.agents > 1 && <span className="flex-none whitespace-nowrap">{t("turns.people", { count: seat.agents })}</span>}</span>
          {counts && <span data-turn-seat-tally className="flex flex-none items-center gap-x-2 self-center tabular-nums"><Tallies counts={counts} said /></span>}</span></span>
      <span className={FIGURES}><span><SeatTime ms={seat.ms} since={starts.get(seat.key)} /></span><span>{seat.tokens === null ? "–" : <Rising value={seat.tokens} say={tokenText} />}</span></span>
      {/* The space after the figures is shared with the column labels. Under a timeline, it carries the
          close mark when picked and a quiet filter hint on hover when not, without changing the row's width. */}
      <span aria-hidden className={`flex items-center justify-center text-soft group-aria-pressed/seat:text-ink ${TURN_END_WIDTH}`}>
        {interactive && <Icon name={picked ? "close" : "filter"} className={cn("size-3.5", !picked && FILTER_HINT)} />}
      </span></>;
    if (!interactive) return <li key={seat.key} data-moving-row={seat.key} data-turn-seat={seat.key} className={SEAT_ROW}>{content}</li>;
    return <li key={seat.key} data-moving-row={seat.key} data-turn-seat={seat.key}>
      <button type="button" aria-pressed={picked}
        title={t(picked ? "turns.filter.clearParticipant" : "turns.filter.byParticipant", { name: seatName })}
        className={`${SEAT_ROW} ${SEAT_PRESS}`}
        onClick={() => onSeatFilterChange(picked ? null : target)}>{content}</button></li>;
  })}
    {rows.length > 1 && total !== null && <li data-turn-seats-total className={SEAT_ROW}><span className="min-w-0 flex-1 text-soft">{t("turns.stats.total")}</span>
      <span className={FIGURES}><span /><span className="text-ink"><Rising value={total} say={tokenText} /></span></span><span aria-hidden className={TURN_END_WIDTH} /></li>}</ul>;
});

const TALLIES = [["back", "reply", "var(--sent-back)", SENT_BACK_INK], ["failed", "error", "var(--error)", "var(--error)"], ["dropped", "close", "var(--stopped)", "var(--stopped)"], ["adopted", "check", "var(--done)", "var(--done)"]] as const;
/** Counts by how they were taken: in words, or as a mark and a number whose words are read out. */
export function Tallies({ counts, said }: { counts: Counts; said?: boolean }) {
  const { t } = useTurnWords();
  return <>{TALLIES.map(([of, icon, color, ink]) => counts[of] > 0 && <span key={of} className="inline-flex items-center gap-0.5 font-semibold whitespace-nowrap" style={{ color: ink }}>
    <span className="inline-flex" style={{ color }}><Icon name={icon} className="size-3.5" /></span>
    {!said && <span aria-hidden>{counts[of]}</span>}<span className={said ? "" : "sr-only"}>{t(`turns.tally.${of}`, { count: counts[of] })}</span></span>)}</>;
}

/** The same, and while some of them work the time still passing counts too. */
export function LiveSeats({ live, work, rows, seatFilter, onSeatFilterChange, projection, interactive }: {
  live: boolean; work: TurnWork; rows: readonly Row[];
  seatFilter: string | null; onSeatFilterChange: (seat: string | null) => void;
  projection: FlowProjection; interactive: boolean;
}) {
  const people = useContext(TaskPeople), starts = useMemo(() => live ? liveStarts(work, people) : NOBODY, [live, work, people]);
  return <TurnSeats rows={rows} starts={starts} total={work.tokens} seatFilter={seatFilter} onSeatFilterChange={onSeatFilterChange}
    projection={projection} interactive={interactive} />;
}

/** How long a seat worked, with the time still passing of whoever works on it now. */
function SeatTime({ ms, since }: { ms: number; since?: readonly number[] }) {
  const { length } = useTurnWords();
  // A Run that went on from an earlier turn counts there.
  return since ? <PassingTime ms={ms} since={since} /> : <>{ms ? <Rising value={ms} say={length} /> : "–"}</>;
}
function PassingTime({ ms, since }: { ms: number; since: readonly number[] }) {
  const { length } = useTurnWords(), now = useNow();
  return <>{length(since.reduce((sum, from) => sum + Math.max(0, now - from), ms))}</>;
}

/** What became of a seat's reports: those sent back with why and how they ended, and the rest by how they were taken. */
export function OutcomeLines({ outcome, seat }: { outcome: SeatOutcome; seat: TurnSeat }) {
  const { t, clock, reason, spaced } = useTurnWords();
  const { back, dropped, adopted, reports, failed } = outcome;
  const judge = outcome.by === "asker" ? t("reportFeed.row.party.self")
    : outcome.by === "coordinator" ? t("reportFeed.row.party.coordinator") : outcome.by === "user" ? t("reportFeed.row.party.you") : "";
  const who = spaced(judge), by = who ? "by" : "none";
  const why = (of: { causes: NonNullable<SeatOutcome["dropped"]>["causes"]; aspects: NonNullable<SeatOutcome["dropped"]>["aspects"]; notes: string[] }) => {
    const words = reason(of.causes, of.aspects, of.notes);
    return words && <span className="pl-2 text-row-words"><span className="text-soft">{t("turns.reason")} </span>{words}</span>;
  };
  const mark = (name: "reply" | "check" | "close" | "error", color: string) => <span className="mr-0.5 inline-block align-[-0.15em]" style={{ color }}><Icon name={name} className="size-3.5" /></span>;
  return <span data-turn-outcome className="flex min-w-0 flex-col gap-0.5 text-row-words">
    {back && <><span className="min-w-0 [word-break:auto-phrase]">{mark("reply", "var(--sent-back)")}<span className="tabular-nums"><Said k={`turns.list.back.${by}`} values={{ who, count: back.times }} tone={SENT_BACK_INK} /></span>
      {back.jobs > 1 && <span className="whitespace-nowrap text-soft">{t("turns.list.jobs", { count: back.jobs })}</span>}{why(back)}</span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2"><span className="text-soft">{t("turns.after.label")}</span>{back.ends.map(each => <span key={each.end} className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
        {back.jobs === 1 && each.at && (each.end !== "working") && <span className="text-soft">{each.end === "reported" ? t("turns.after.report", { at: clock(each.at) }) : clock(each.at)}</span>}
        {back.jobs > 1 && each.end === "reported" && <span className="text-soft">{t("turns.after.reported")}</span>}
        <EndWord end={each.end} chained />{back.jobs > 1 && <span className="text-soft">{t("turns.list.count", { count: each.count })}</span>}</span>)}</span></>}
    {dropped && <span className="min-w-0 [word-break:auto-phrase]">{mark("close", "var(--stopped)")}<Said k={`turns.list.dropped.${by}`} values={{ who, count: dropped.count }} tone="var(--stopped)" />{why(dropped)}</span>}
    {adopted > 0 && <span className="min-w-0 tabular-nums [word-break:auto-phrase]">{mark("check", "var(--done)")}<Said k={`turns.list.adopted.${back || dropped ? "also" : reports > adopted ? "some" : "all"}.${by}`} values={{ who, count: adopted, of: reports }} tone="var(--done)" /></span>}
    {failed > 0 && <span className="tabular-nums">{mark("error", "var(--error)")}<Said k="turns.list.failed" values={{ count: failed }} tone="var(--error)" />{outcome.afterFailure && <span className="pl-2 text-soft">{t("turns.list.afterFailure", { at: clock(outcome.afterFailure) })}</span>}</span>}
  </span>;
}
