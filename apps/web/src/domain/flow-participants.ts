import type { TurnSeat, TurnWork } from "@alpacawork/contract";

const placementSeat = (seat: TurnSeat) => seat.role === "owner" || seat.role === "member";
export const flowRoles: readonly TurnSeat["role"][] = ["user", "coordinator", "parent", "owner", "member", "child"];

/** TurnAgents reads the model totals. The timeline projects the same records onto their actual participants. */
export function flowParticipants(work: TurnWork): TurnWork {
  const grouped = new Map(work.seats.map(seat => [seat.key, seat]));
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
  const working = work.working.map(span => ({ ...span, seat: participant(span.seat, span.placement) }));
  const askerOf = (key: string | null, placement: string | undefined) => key === null ? null : participant(key, placement);
  const jobs = work.jobs.map(job => {
    const seat = participant(job.seat, job.placement), member = job.placement && placements.get(job.placement);
    if (member && member.role === "member" && !member.aim) member.aim = job.request?.words ?? null;
    const requests = job.requests.map(request => ({ ...request, asker: askerOf(request.asker, request.askerPlacement) }));
    return { ...job, seat, requests, request: requests[0] ?? null, asker: askerOf(job.asker, job.askerPlacement) };
  });
  const notes = work.notes.map(note => note.kind === "conversation" ? { ...note, seat: participant(note.seat, note.placement) } : note);
  // A record may name a grouped seat without a placement. Resolve it only when exactly one participant fits.
  const resolve = (key: string) => {
    const keys = expanded.get(key);
    return keys?.size === 1 ? keys.values().next().value! : key;
  };
  const resolveAsker = (key: string | null) => key === null || (expanded.get(key)?.size ?? 0) > 1 ? null : resolve(key);
  return { ...work, working, notes: notes.map(note => ({ ...note, seat: resolve(note.seat) })),
    jobs: jobs.map(job => {
      const requests = job.requests.map(request => ({ ...request, asker: resolveAsker(request.asker) }));
      return { ...job, requests, request: requests[0] ?? null, asker: resolveAsker(job.asker) };
    }),
    seats: [...work.seats.filter(seat => !expanded.has(seat.key)), ...placements.values()]
      .sort((a, b) => flowRoles.indexOf(a.role) - flowRoles.indexOf(b.role)) };
}
