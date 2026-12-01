import { memo, useContext, useMemo, type ComponentProps, type ReactNode } from "react";
import type { TurnSeat, TurnWork } from "@alpacawork/contract";
import { DisclosureBody } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { tokenText } from "@/domain/tokens";
import { askedOf, isAsker, listedSeats, seatOutcome, type SeatOutcome } from "@/domain/history-turns";
import { useNow } from "@/state/clock";
import { isRunMoving } from "@alpacawork/contract/run";
import type { PeopleIndex } from "@/domain/people";
import { TaskPeople } from "../working-context";
import { EndWord, Said, SeatMark, SENT_BACK_INK, seatModel, Uses, useTurnWords } from "./turn-words";

const NOBODY: ReadonlyMap<string, readonly number[]> = new Map();
/** The seats someone works on now, by when their Runs started. */
function liveStarts(work: TurnWork, people: PeopleIndex | null): ReadonlyMap<string, readonly number[]> {
  if (!people || !work.jobs.some(job => !job.report) && !work.working.some(each => each.to === null)) return NOBODY;
  const starts = new Map<string, number[]>(), add = (seat: string, at: string) => { starts.set(seat, [...starts.get(seat) ?? [], Date.parse(at)]); };
  const moving = new Map<string, string>();
  for (const runs of people.runsByTask.values()) for (const run of runs) if (run.startedAt && !run.endedAt && isRunMoving(run.state)) moving.set(run.id, run.startedAt);
  // The owner's own line says when it runs; another's Runs are its jobs'.
  const own = new Set(work.working.map(each => each.seat));
  for (const each of work.working) if (each.to === null) add(each.seat, each.from);
  for (const job of work.jobs) if (!own.has(job.seat)) for (const id of job.runs) { const at = moving.get(id); if (at) add(job.seat, at); }
  return starts;
}

/** The columns every row of a turn shares with its heading. */
export const FIGURES = "grid flex-none grid-cols-[4.25rem_3.5rem] text-right tabular-nums text-soft narrow:grid-cols-[3.75rem_3.5rem]";
/** The opened seat and its work are marked as one down their edge, over their own room. */
const OPEN_EDGE = "relative before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:z-1 before:w-[3px] before:bg-ink before:content-['']";
/** How many seats a turn lists unasked: those whose work was sent back are listed whatever their place. */
const LISTED = 5;

/** A turn's agents: who, for what, what became of it, and what they used. One press shows that seat's work right under it. */
const TurnAgents = memo(function TurnAgents({ work, starts = NOBODY, open, every, showEvery, pick, under }: { work: TurnWork; starts?: ReadonlyMap<string, readonly number[]>; open: string | null; every: boolean; showEvery: () => void; pick: (seat: string, row: HTMLElement) => void; under: (seat: string) => ReactNode }) {
  const { t } = useTurnWords();
  const all = listedSeats(work).map(seat => ({ seat, outcome: isAsker(seat) || seat.role === "owner" ? null : seatOutcome(work, seat.key) }));
  const told = new Set(every || all.length <= LISTED ? all : all.filter(({ seat, outcome }, at) => at < LISTED - 1 || !!outcome?.back || seat.key === open));
  // A child's member never stands without the child it is under.
  const shown = all.filter(each => told.has(each) || each.seat.role === "child" && [...told].some(other => other.seat.role === "childMember" && other.seat.task === each.seat.task));
  return <ul className="m-0 flex list-none flex-col p-0">
    {shown.map(({ seat, outcome }) => <li key={seat.key} className="border-t border-rule">
      <AgentRow seat={seat} outcome={outcome} asked={askedOf(work, seat.key)} open={open === seat.key} since={starts.get(seat.key)} pick={pick} />
      <DisclosureBody release open={open === seat.key} className={`mr-0 overflow-clip pr-0 ${OPEN_EDGE}`}>{under(seat.key)}</DisclosureBody></li>)}
    {shown.length < all.length && <li className="border-t border-rule"><button type="button" onClick={showEvery} className="min-h-9 w-full px-4 pl-9 text-left text-soft hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11">{t("turns.moreSeats", { count: all.length - shown.length })}</button></li>}
  </ul>;
});

/** The same, and while some of them work the time still passing counts too. */
export function LiveAgents({ live, ...props }: ComponentProps<typeof TurnAgents> & { live: boolean }) {
  const people = useContext(TaskPeople), starts = useMemo(() => live ? liveStarts(props.work, people) : NOBODY, [live, props.work, people]);
  return <TurnAgents {...props} starts={starts} />;
}

/** How long a seat worked, with the time still passing of whoever works on it now. */
function SeatTime({ ms, since }: { ms: number; since?: readonly number[] }) {
  const { length } = useTurnWords();
  // A Run that went on from an earlier turn counts there.
  return since ? <PassingTime ms={ms} since={since} /> : <>{ms ? length(ms) : "–"}</>;
}
function PassingTime({ ms, since }: { ms: number; since: readonly number[] }) {
  const { length } = useTurnWords(), now = useNow();
  return <>{length(since.reduce((sum, from) => sum + Math.max(0, now - from), ms))}</>;
}

const AgentRow = memo(function AgentRow({ seat, outcome, asked, open, since, pick }: { seat: TurnSeat; since?: readonly number[]; outcome: SeatOutcome | null; asked: number; open: boolean; pick: (seat: string, row: HTMLElement) => void }) {
  const { t, role } = useTurnWords();
  const nested = seat.role === "childMember", more = seat.role === "child" ? 0 : asked - 1;
  return <button type="button" data-turn-seat={seat.key} aria-expanded={open} onClick={event => pick(seat.key, event.currentTarget)}
    className={`flex w-full scroll-mt-20 items-start gap-2 px-4 py-2.5 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:px-3 narrow:py-3.25 ${open ? OPEN_EDGE : ""}`}>
    <span className={`flex min-w-0 flex-1 flex-col gap-1 ${nested ? "pl-5" : ""}`}>
      <span className="flex items-start gap-x-3"><span className="flex min-w-0 flex-1 items-start gap-1.5"><span className="flex h-4.5 items-center"><SeatMark role={seat.role} /></span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2"><span className="whitespace-nowrap font-semibold text-ink">{nested ? t("reportFeed.row.party.member") : role(seat)}</span>
          <span className="whitespace-nowrap text-soft">{seatModel(seat)}{seat.agents > 1 && t("turns.people", { count: seat.agents })}</span></span></span>
        <span className={FIGURES}><span><SeatTime ms={seat.ms} since={since} /></span><span>{seat.tokens === null ? "–" : tokenText(seat.tokens)}</span></span></span>
      {seat.aim && <span data-turn-aim className="line-clamp-3 pl-5 text-sm text-ink [word-break:auto-phrase]">{seat.aim}{more > 0 && <span className="text-xs whitespace-nowrap text-soft">{t("turns.moreRequests", { count: more })}</span>}</span>}
      {outcome && <OutcomeLines outcome={outcome} seat={seat} />}
      {(seat.skills.length > 0 || seat.mcp.length > 0 || seat.anew + seat.compacted > 0) && <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 pl-5 text-soft"><Uses skills={seat.skills} mcp={seat.mcp} />
        {seat.anew > 0 && <span className="inline-flex items-center gap-1 whitespace-nowrap"><Icon name="chat" className="size-3.5 text-conversation" />{t("turns.anewTimes", { count: seat.anew })}</span>}
        {seat.compacted > 0 && <span className="inline-flex items-center gap-1 whitespace-nowrap"><Icon name="reload" className="size-3.5 text-conversation" />{t("turns.compactedTimes", { count: seat.compacted })}</span>}</span>}
    </span>
    <span className="flex h-4.5 w-3.5 flex-none items-center justify-end"><Icon name="right" className={`press-end size-3 [--edge-icon:--spacing(3)] [--edge-press:--spacing(3)] transition-transform duration-(--motion-base) ${open ? "rotate-90 text-ink" : "text-muted"}`} /></span></button>;
});

/** What became of a seat's reports: those sent back with why and how they ended, and the rest by how they were taken. */
export function OutcomeLines({ outcome, seat, flush }: { outcome: SeatOutcome; seat: TurnSeat; /** It stands under its own words, not under the mark's room. */ flush?: boolean }) {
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
  return <span data-turn-outcome className={`flex min-w-0 flex-col gap-0.5 text-row-words ${flush ? "" : "pl-5"}`}>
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
