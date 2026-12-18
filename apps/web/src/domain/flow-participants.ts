import type { TurnSeat, TurnWork } from "@alpacawork/contract";
import { runPhaseKey } from "@alpacawork/contract";
import type { HistoryRow } from "./history-rows";
import { seatsOfWork, workItems } from "./history-turns";
import { workRows, type WorkRow } from "./work-rows";

const placementSeat = (seat: TurnSeat) => seat.role === "owner" || seat.role === "member";
export const flowRoles: readonly TurnSeat["role"][] = ["user", "coordinator", "parent", "owner", "member", "child"];

/** The two independent ways a turn's timeline can be narrowed. */
export type FlowFilter = { seatFilter: string | null; jobsOnly: boolean };
export const NO_FLOW_FILTER: FlowFilter = { seatFilter: null, jobsOnly: false };

/**
 * A turn's work projected onto the lanes that actually appear in the timeline, together with the correspondence
 * between the aggregate seats of the agent list and those lanes. The projection is the sole owner of:
 * - which original seat key expands into which placement lanes;
 * - the timeline's unfiltered rows and whether a timeline is drawn at all;
 * - how a seat filter (a lane key or an aggregate seat key) matches a lane or a row;
 * - the running number of members when more than one member stands on the track.
 */
export type FlowProjection = {
  /** Input work enriched with any seats referenced by History records or verdicts. */
  source: TurnWork;
  work: TurnWork;
  /** Unfiltered timeline rows for this turn, oldest first. */
  rows: readonly WorkRow[];
  /** Whether the turn draws a timeline (at least one row or a live working span). */
  hasTimeline: boolean;
  /** Original seat key -> expanded lane keys. Seats not expanded are absent and stand on their own key. */
  expanded: ReadonlyMap<string, readonly string[]>;
  /** Projected member lane key -> its running number when more than one member appears on the track. */
  memberNumbers: ReadonlyMap<string, number>;
};

/** TurnAgents reads the model totals. The timeline projects the same records onto their actual participants. */
export function flowProjection(told: TurnWork, records: readonly HistoryRow[] = []): FlowProjection {
  const source = seatsOfWork(told, records);
  const grouped = new Map(source.seats.map(seat => [seat.key, seat]));
  const placements = new Map<string, TurnSeat>();
  const expanded = new Map<string, Set<string>>();
  const participant = (key: string, placement: string | undefined) => {
    const base = grouped.get(key);
    if (!base || !placement || !placementSeat(base)) return key;
    let seat = placements.get(placement);
    if (!seat) {
      seat = { ...base, key: `placement:${placement}`, agents: 1, aim: null };
      placements.set(placement, seat);
    }
    const keys = expanded.get(key) ?? new Set<string>();
    keys.add(seat.key);
    expanded.set(key, keys);
    return seat.key;
  };
  // Insertion order follows actual starts. An unstarted participant is added by its first request.
  const working = source.working.map(span => ({ ...span, seat: participant(span.seat, span.placement) }));
  const askerOf = (key: string | null, placement: string | undefined) => key === null ? null : participant(key, placement);
  const latest = new Map<string, NonNullable<TurnWork["jobs"][number]["request"]>>();
  const jobs = source.jobs.map(job => {
    const seat = participant(job.seat, job.placement);
    const requests = job.requests.map(request => ({ ...request, asker: askerOf(request.asker, request.askerPlacement) }));
    for (const request of requests) {
      const previous = latest.get(seat);
      if (request.words && (!previous || Date.parse(request.at) >= Date.parse(previous.at))) latest.set(seat, request);
    }
    return { ...job, seat, requests, request: requests[0] ?? null, asker: askerOf(job.asker, job.askerPlacement) };
  });
  const notes = source.notes.map(note => note.kind === "conversation" ? { ...note, seat: participant(note.seat, note.placement) } : note);
  // A record may name a grouped seat without a placement. Resolve it only when exactly one participant fits.
  const resolve = (key: string) => {
    const keys = expanded.get(key);
    return keys?.size === 1 ? keys.values().next().value! : key;
  };
  const resolveAsker = (key: string | null) => key === null || (expanded.get(key)?.size ?? 0) > 1 ? null : resolve(key);
  const projected: TurnWork = { ...source, working, notes: notes.map(note => ({ ...note, seat: resolve(note.seat) })),
    jobs: jobs.map(job => {
      const requests = job.requests.map(request => ({ ...request, asker: resolveAsker(request.asker) }));
      return { ...job, requests, request: requests[0] ?? null, asker: resolveAsker(job.asker) };
    }),
    seats: [...source.seats.filter(seat => !expanded.has(seat.key)), ...placements.values()]
      .map(seat => {
        const request = latest.get(seat.key);
        return request ? { ...seat, aim: request.words } : seat;
      })
      .sort((a, b) => flowRoles.indexOf(a.role) - flowRoles.indexOf(b.role)) };
  const endings = new Set(projected.jobs.flatMap(job => job.ending ? [runPhaseKey(job.ending.run, "finished")] : []));
  const visible = records.filter(({ report }) => report.kind !== "run_end" || report.author?.kind !== "member" || !endings.has(report.key));
  const rows = workRows(workItems(projected, visible), projected);
  const here = new Set([...rows.flatMap(row => [row.seat, row.to]), ...projected.working.map(span => span.seat)]);
  const members = projected.seats.filter(seat => seat.role === "member" && here.has(seat.key));
  return {
    source,
    work: projected,
    rows,
    hasTimeline: rows.length > 0 || projected.working.some(span => span.to === null),
    expanded: new Map([...expanded].map(([key, lanes]) => [key, [...lanes]])),
    memberNumbers: members.length > 1 ? new Map(members.map((seat, index) => [seat.key, index + 1])) : new Map(),
  };
}

/** The lenient projection entry point kept for callers that only need the projected work. */
export function flowParticipants(work: TurnWork): TurnWork {
  return flowProjection(work).work;
}

/** The lane keys an aggregate seat key stands for, or the key itself when it was not expanded. */
export function flowLanes(projection: FlowProjection, seatKey: string): readonly string[] {
  return projection.expanded.get(seatKey) ?? [seatKey];
}

/** Whether a lane belongs to the participant chosen by a seat filter. */
export function flowSeatMatches(projection: FlowProjection, seatFilter: string | null, lane: string | null | undefined): boolean {
  if (seatFilter === null || !lane) return false;
  return flowLanes(projection, seatFilter).includes(lane);
}

/** Whether a row touches the participant chosen by a seat filter. A null filter keeps every row. */
export function flowTouches(projection: FlowProjection, seatFilter: string | null, row: { seat?: string | null; to?: string | null }): boolean {
  if (seatFilter === null) return true;
  return flowSeatMatches(projection, seatFilter, row.seat) || flowSeatMatches(projection, seatFilter, row.to);
}

/** Whether an aggregate seat row is active for a filter, including when one of its individual lanes is selected. */
export function flowRowSelected(projection: FlowProjection, seatFilter: string | null, seatKey: string): boolean {
  if (seatFilter === null) return false;
  return flowLanes(projection, seatKey).some(lane => flowSeatMatches(projection, seatFilter, lane));
}

/** What clicking an aggregate seat row selects: its one lane when it stands on a single lane, else the seat itself. */
export function flowRowTarget(projection: FlowProjection, seatKey: string): string {
  const lanes = flowLanes(projection, seatKey);
  return lanes.length === 1 ? lanes[0]! : seatKey;
}

/** The running number shown beside a one-lane member row, matching its lane heading. */
export function flowRowNumber(projection: FlowProjection, seatKey: string): number | undefined {
  const lanes = flowLanes(projection, seatKey);
  return lanes.length === 1 ? projection.memberNumbers.get(lanes[0]!) : undefined;
}
