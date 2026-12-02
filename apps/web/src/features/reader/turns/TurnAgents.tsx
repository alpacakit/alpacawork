import { memo, useContext, useMemo, useRef, type ComponentProps, type ReactNode, type RefObject } from "react";
import type { TurnSeat, TurnWork } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { tokenText } from "@/domain/tokens";
import { askedOf, isAsker, listedSeats, notUsed, seatOutcome, type SeatOutcome } from "@/domain/history-turns";
import { useNow } from "@/state/clock";
import { Rising } from "@/components/ui/rising";
import { useRowsMove } from "@/lib/motion";
import { isRunMoving } from "@alpacawork/contract/run";
import type { PeopleIndex } from "@/domain/people";
import { keepPressedRow } from "../reading-position";
import { TaskPeople } from "../working-context";
import { EndWord, Said, SeatMark, SENT_BACK_INK, seatModel, Uses, useTurnWords } from "./turn-words";

const NOBODY: ReadonlyMap<string, readonly number[]> = new Map();
/** The seats someone works on now, by when their Runs started. */
function liveStarts(work: TurnWork, people: PeopleIndex | null): ReadonlyMap<string, readonly number[]> {
  if (!people || !work.jobs.some(job => !job.report) && !work.working.some(each => each.to === null)) return NOBODY;
  const starts = new Map<string, number[]>(), add = (seat: string, at: string) => { starts.set(seat, [...starts.get(seat) ?? [], Date.parse(at)]); };
  const moving = new Map<string, string>();
  for (const runs of people.runsByTask.values()) for (const run of runs) if (run.startedAt && !run.endedAt && isRunMoving(run.state)) moving.set(run.id, run.startedAt);
  // A seat's open line says when its Run started; one not drawn yet (or the Coordinator's) is told by its jobs'.
  const own = new Set(work.working.filter(each => each.to === null).map(each => each.seat));
  for (const each of work.working) if (each.to === null) add(each.seat, each.from);
  for (const job of work.jobs) if (!own.has(job.seat)) for (const id of job.runs) { const at = moving.get(id); if (at) add(job.seat, at); }
  return starts;
}

/** The columns every row of a turn shares with its heading. */
export const FIGURES = "grid flex-none grid-cols-[4.25rem_3.5rem] text-right tabular-nums text-soft narrow:grid-cols-[3.75rem_3.5rem]";
/** The opened seat and its work are marked as one down their edge, over their own room. */
const OPEN_EDGE = "relative before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:z-1 before:w-[3px] before:bg-ink before:content-['']";
/** A longer list shows its first rows alone, and the next fading out under them, until it is asked for. */
const LISTED = 5, FIRST = 3, FADING = 36;
export const folds = (seats: number) => seats > LISTED;
/** The rows a turn's box keeps room for before it is read. */
export const roomOf = (seats: number) => folds(seats) ? FIRST : seats;

type Counts = Record<"back" | "failed" | "dropped" | "adopted", number>;
type Row = { seat: TurnSeat; outcome: SeatOutcome | null; counts: Counts | null };
/** The rows of a turn's list, each with what became of its own reports: one that another was asked to put right counts there. */
export function rowsOf(work: TurnWork): Row[] {
  return listedSeats(work).map(seat => {
    const outcome = isAsker(seat) || seat.role === "owner" ? null : seatOutcome(work, seat.key);
    const of = (is: (job: TurnWork["jobs"][number]) => unknown) => work.jobs.filter(job => job.seat === seat.key && job.report && is(job)).length;
    return { seat, outcome, counts: outcome && { back: outcome.back?.times ?? 0, failed: outcome.failed, dropped: outcome.dropped?.count ?? 0, adopted: of(job => !job.report!.failure && job.verdicts.some(verdict => !notUsed(verdict))) } };
  });
}
const summed = (rows: readonly Row[]) => rows.reduce<Counts>((sum, { counts }) => counts ? { back: sum.back + counts.back, failed: sum.failed + counts.failed, dropped: sum.dropped + counts.dropped, adopted: sum.adopted + counts.adopted } : sum, { back: 0, failed: 0, dropped: 0, adopted: 0 });
/** How a turn's reports were taken, its agents together, where more than one has a count of its own. */
export const tallyOf = (rows: readonly Row[]) => rows.filter(row => row.counts).length < 2 ? null : summed(rows);

/** Which rows a list has: it moves when these change. */
export const rowKeys = (rows: readonly Row[]) => rows.map(row => row.seat.key).join("\n");
/** A turn's agents: who, with what model, for what, and how it was taken, in two lines each. One press shows the rest of what that seat did right under it. */
const TurnAgents = memo(function TurnAgents({ work, rows, starts = NOBODY, open, wide, setWide, pick, under, foot }: { work: TurnWork; rows: readonly Row[]; starts?: ReadonlyMap<string, readonly number[]>; open: string | null; /** A long list, whole. */ wide: boolean; setWide: (wide: boolean) => void; pick: (seat: string, row: HTMLElement) => void; under: (seat: string) => ReactNode; foot: ReactNode }) {
  const { t } = useTurnWords();
  const rest = useRef<HTMLDivElement>(null), long = folds(rows.length), hidden = rows.slice(FIRST), out = summed(hidden);
  const first = useRef<HTMLUListElement>(null), others = useRef<HTMLUListElement>(null);
  useRowsMove(first, rowKeys(rows.slice(0, FIRST)));
  useRowsMove(others, rowKeys(hidden));
  const list = (of: readonly Row[], box?: RefObject<HTMLUListElement | null>) => <ul ref={box} className="m-0 flex list-none flex-col p-0">{of.map(({ seat, outcome, counts }) => <li key={seat.key} data-moving-row={seat.key} className="border-t border-rule">
    <AgentRow seat={seat} counts={counts} asked={askedOf(work, seat.key)} open={open === seat.key} since={starts.get(seat.key)} pick={pick} />
    <DisclosureBody release open={open === seat.key} className={`mr-0 overflow-clip pr-0 ${OPEN_EDGE}`}><SeatDetails seat={seat} outcome={outcome} />{under(seat.key)}</DisclosureBody></li>)}</ul>;
  return <>{list(rows.slice(0, FIRST), first)}
    <div ref={rest} data-turn-rest={wide} className="turn-rest"><DisclosureBody open={wide} least={long ? FADING : undefined} className="relative mr-0 overflow-clip pr-0"><div inert={!wide}>{list(hidden, others)}{foot}</div></DisclosureBody></div>
    {/* What unfolds goes down from where it stands; folded again, its press stays under the hand (held). */}
    {long && <button type="button" data-turn-more aria-expanded={wide} onClick={() => { if (!wide && rest.current) keepPressedRow(rest.current); setWide(!wide); }}
      className={`group/row relative flex min-h-10 w-full flex-wrap items-center justify-center gap-x-2 px-4 text-soft hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11 ${wide ? "border-t border-rule hover:bg-hover" : "before:absolute before:inset-x-0 before:bottom-full before:h-9 before:content-['']"}`}>
      <span>{wide ? t("reportFeed.childWorking.fold") : t("turns.moreSeats", { count: hidden.length })}</span>
      {!wide && <Tallies counts={{ ...out, dropped: 0, adopted: 0 }} said />}<DisclosureChevron open={wide} /></button>}</>;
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
export function LiveAgents({ live, ...props }: ComponentProps<typeof TurnAgents> & { live: boolean }) {
  const people = useContext(TaskPeople), starts = useMemo(() => live ? liveStarts(props.work, people) : NOBODY, [live, props.work, people]);
  return <TurnAgents {...props} starts={starts} />;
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

/** Its model has no room beside the name on a phone: it stands before what was asked. */
const longModel = (seat: TurnSeat) => seat.role === "child" || seatModel(seat).length + (seat.agents > 1 ? 5 : 0) + (seat.role === "childMember" ? 2 : 0) > 11;

const AgentRow = memo(function AgentRow({ seat, counts, asked, open, since, pick }: { seat: TurnSeat; since?: readonly number[]; counts: Counts | null; asked: number; open: boolean; pick: (seat: string, row: HTMLElement) => void }) {
  const { t, role } = useTurnWords();
  const nested = seat.role === "childMember", more = seat.role === "child" ? 0 : asked - 1, below = longModel(seat);
  const model = <>{seatModel(seat)}{seat.agents > 1 && t("turns.people", { count: seat.agents })}</>;
  const second = !!seat.aim || !!counts;
  return <button type="button" data-turn-seat={seat.key} aria-expanded={open} onClick={event => pick(seat.key, event.currentTarget)}
    className={`flex w-full scroll-mt-20 items-start gap-2 px-4 py-2.5 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11 narrow:px-3 ${open ? OPEN_EDGE : ""}`}>
    <span className={`flex min-w-0 flex-1 flex-col gap-1 ${nested ? "pl-5" : ""}`}>
      <span className="flex items-start gap-x-3"><span className="flex min-w-0 flex-1 items-start gap-1.5"><span className="flex h-4.5 items-center"><SeatMark role={seat.role} /></span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2"><span className="whitespace-nowrap font-semibold text-ink">{nested ? t("reportFeed.row.party.member") : role(seat)}</span>
          <span className={`whitespace-nowrap text-soft ${below && second ? "narrow:hidden" : ""}`}>{model}</span></span></span>
        <span className={FIGURES}><span><SeatTime ms={seat.ms} since={since} /></span><span>{seat.tokens === null ? "–" : <Rising value={seat.tokens} say={tokenText} />}</span></span></span>
      {second && <span className="flex min-w-0 items-center gap-x-3 pl-5"><span data-turn-aim className={`min-w-0 text-sm text-ink ${open ? "line-clamp-3 [word-break:auto-phrase]" : "truncate"}`}>{below && <span className="hidden pr-1.5 text-xs text-soft narrow:inline">{model}</span>}{seat.aim}{open && more > 0 && <span className="text-xs whitespace-nowrap text-soft">{t("turns.moreRequests", { count: more })}</span>}</span>
        {/* Open, what it counts is said in words right under it. */}
        {!open && more > 0 && <span className="flex-none whitespace-nowrap text-soft narrow:hidden">{t("turns.moreRequests", { count: more })}</span>}
        {!open && counts && <span className="ml-auto flex flex-none items-center gap-x-2.5 tabular-nums"><Tallies counts={counts} /></span>}</span>}
    </span>
    <span className="flex h-4.5 w-3.5 flex-none items-center justify-end"><Icon name="right" className={`press-end size-3 [--edge-icon:--spacing(3)] [--edge-press:--spacing(3)] transition-transform duration-(--motion-base) ${open ? "rotate-90 text-ink" : "text-muted"}`} /></span></button>;
});

/** What an opened seat's row leaves out: how its reports were taken and why, and what it used. */
function SeatDetails({ seat, outcome }: { seat: TurnSeat; outcome: SeatOutcome | null }) {
  const { t } = useTurnWords();
  const used = seat.skills.length > 0 || seat.mcp.length > 0 || seat.anew + seat.compacted > 0;
  if (!outcome && !used) return null;
  return <div data-turn-details className={`flex flex-col gap-1 pr-4 pb-3 narrow:pr-3 ${seat.role === "childMember" ? "pl-14 narrow:pl-13" : "pl-9 narrow:pl-8"}`}>
    {outcome && <OutcomeLines outcome={outcome} seat={seat} />}
    {used && <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-soft"><Uses skills={seat.skills} mcp={seat.mcp} />
      {seat.anew > 0 && <span className="inline-flex items-center gap-1 whitespace-nowrap"><Icon name="chat" className="size-3.5 text-conversation" />{t("turns.anewTimes", { count: seat.anew })}</span>}
      {seat.compacted > 0 && <span className="inline-flex items-center gap-1 whitespace-nowrap"><Icon name="reload" className="size-3.5 text-conversation" />{t("turns.compactedTimes", { count: seat.compacted })}</span>}</span>}</div>;
}

/** What became of a seat's reports: those sent back with why and how they ended, and the rest by how they were taken. */
export function OutcomeLines({ outcome, seat }: { outcome: SeatOutcome; seat: TurnSeat }) {
  const { t, clock, reason, spaced } = useTurnWords();
  const { back, dropped, adopted, reports, failed } = outcome;
  const judge = outcome.by === "asker" ? seat.role === "childMember" ? `${t("reportFeed.row.party.child")} ${seat.task ?? ""}` : t("reportFeed.row.party.self")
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
      <span className="flex min-w-0 flex-wrap items-center gap-x-2.5"><span className="text-soft">{t("turns.after.label")}</span>{back.ends.map(each => <span key={each.end} className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
        {back.jobs === 1 && each.at && (each.end !== "working") && <span className="text-soft">{each.end === "reported" ? t("turns.after.report", { at: clock(each.at) }) : clock(each.at)}</span>}
        {back.jobs > 1 && each.end === "reported" && <span className="text-soft">{t("turns.after.reported")}</span>}
        <EndWord end={each.end} chained />{back.jobs > 1 && <span className="text-soft">{t("turns.list.count", { count: each.count })}</span>}</span>)}</span></>}
    {dropped && <span className="min-w-0 [word-break:auto-phrase]">{mark("close", "var(--stopped)")}<Said k={`turns.list.dropped.${by}`} values={{ who, count: dropped.count }} tone="var(--stopped)" />{why(dropped)}</span>}
    {adopted > 0 && <span className="min-w-0 tabular-nums [word-break:auto-phrase]">{mark("check", "var(--done)")}<Said k={`turns.list.adopted.${back || dropped ? "also" : reports > adopted ? "some" : "all"}.${by}`} values={{ who, count: adopted, of: reports }} tone="var(--done)" /></span>}
    {failed > 0 && <span className="tabular-nums">{mark("error", "var(--error)")}<Said k="turns.list.failed" values={{ count: failed }} tone="var(--error)" />{outcome.afterFailure && <span className="pl-2 text-soft">{t("turns.list.afterFailure", { at: clock(outcome.afterFailure) })}</span>}</span>}
  </span>;
}
