import type { TurnJob, TurnNote, TurnVerdict, TurnWork } from "@alpacawork/contract";
import { settlesResult } from "@alpacawork/raw/reasons";
import { sentBack, verdictOf, verdictsOf, type WorkItem } from "./history-turns";
import { handOverOf, handOverOpen, type HistoryRow } from "./history-rows";

/**
 * The rows of a turn's work, on History's own row rule: one row per hand-over or act, each at its own time. A piece of
 * work is no row of its own: what was asked of it, what came back and how that was taken are three rows, sorted with the
 * records and the notes into the one time order of the list.
 */
type Request = TurnJob["requests"][number];
/** What only stands between the rows, with no dot: a recorded reason, what happened to a conversation, a Run's end without a result, what was used. */
export type WorkNote =
  | { of: "note"; note: TurnNote }
  | { of: "ending" | "used" | "placed"; job: TurnJob }
  | { of: "conversation"; job: TurnJob; change: TurnJob["conversation"][number]["change"] };
export type WorkRow = {
  key: string; at: string;
  /** Whose row it is (its dot stands on their lane), and whom it was handed to. */
  seat: string | null; to: string | null;
} & (
  | { kind: "request"; job: TurnJob; request: Request }
  | { kind: "report"; job: TurnJob }
  | { kind: "verdict"; job: TurnJob; verdict: TurnVerdict }
  /** A record of the Task between. `verdict`: the answer it is says how a result was taken, so that is said here and on no row of its own.
   * `used`: work of no request or result whose Run wrote this record, so what it used is said under it, not on a row of its own. */
  | { kind: "record"; row: HistoryRow; verdict: TurnVerdict | null; job: TurnJob | null; used: TurnJob | null }
  | { kind: "note"; note: WorkNote });

/**
 * Whose line a judgment is drawn on: the Coordinator's or the user's that recorded it, or else the asker's. The asker is
 * the very seat that asked for the work (`job.asker`) whenever it stands for the Task the verdict was made from
 * (`actorTask`, which names a Task, not who in it); another Task's judge is its one seat that is not a member. Where that
 * Task has several (an owner replaced by another), none is guessed: the row says the Task in words.
 */
export const judgeSeat = (job: TurnJob, verdict: TurnVerdict, work: TurnWork): string | null => {
  if (verdict.by !== "asker") return verdict.by ? work.seats.find(seat => seat.role === verdict.by)?.key ?? null : null;
  const task = verdict.actorTask ?? verdict.question?.askedTo, asker = work.seats.find(seat => seat.key === job.asker);
  if (!task || asker && asker.task === task && asker.role !== "member") return job.asker;
  const judges = work.seats.filter(seat => seat.task === task && seat.role !== "member");
  return judges.length === 1 ? judges[0]!.key : null;
};

/** Work with no request, result or end: its Runs only used something. */
const onlyUsed = (job: TurnJob) => !job.report && !job.ending && !job.requests.length;
const jobTime = (job: TurnJob) => job.report?.at ?? job.ending?.at ?? job.requests.at(-1)?.at ?? job.at ?? "";
const byTime = (a: WorkRow, b: WorkRow) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0;

/** The rows of what is listed (workItems, oldest first), oldest first. Rows of the same moment keep the order they came about in. */
export function workRows(items: readonly WorkItem[], work: TurnWork): WorkRow[] {
  const judged = new Map<string, { job: TurnJob; verdict: TurnVerdict }>();
  for (const job of work.jobs) for (const verdict of job.verdicts) {
    if (verdict.question && verdict.at) judged.set(`${verdict.question.id}:${verdict.at}`, { job, verdict });
  }
  /** The verdict an answer shown here gave: said on the answer's row. */
  const answered = new Map<string, { job: TurnJob; verdict: TurnVerdict }>();
  for (const item of items) {
    const answer = item.kind === "record" ? item.row.report : null;
    const said = answer?.answers ? judged.get(`${answer.answers}:${answer.at}`) : undefined;
    if (said) answered.set(item.key, said);
  }
  const told = new Set([...answered.values()].map(({ verdict }) => verdict));
  // Work that only used something is said under the first record one of its Runs wrote here.
  const firstOfRun = new Map<string, string>();
  for (const item of items) {
    const run = item.kind === "record" ? item.row.report.wroteIn : undefined;
    if (run && !firstOfRun.has(run)) firstOfRun.set(run, item.key);
  }
  const usedUnder = new Map<string, TurnJob>();
  for (const item of items) {
    if (item.kind !== "job" || !onlyUsed(item.job)) continue;
    const under = item.job.runs.map(run => firstOfRun.get(run)).find(key => key !== undefined && !usedUnder.has(key));
    if (under) usedUnder.set(under, item.job);
  }
  const housed = new Set(usedUnder.values());
  const rows: WorkRow[] = [];
  for (const item of items) {
    if (item.kind === "note") {
      rows.push({ key: `note:${item.key}`, at: item.at, seat: item.seat, to: null, kind: "note", note: { of: "note", note: item.note } });
      continue;
    }
    if (item.kind === "record") {
      const said = answered.get(item.key);
      rows.push({ key: `record:${item.key}`, at: item.at, seat: item.seat, to: item.to, kind: "record", row: item.row, verdict: said?.verdict ?? null, job: said?.job ?? null,
        used: usedUnder.get(item.key) ?? null });
      continue;
    }
    const { job } = item, { report, ending, requests } = job, note = (of: "ending" | "used" | "placed", at: string) =>
      rows.push({ key: `${of}:${job.id}`, at, seat: job.seat, to: null, kind: "note", note: { of, job } });
    if (job.placed && (job.placed.code === "lighter" || job.placed.code === "exception")) note("placed", requests[0]?.at ?? job.at ?? jobTime(job));
    for (const request of requests) rows.push({ key: `request:${job.id}:${request.id}`, at: request.at, seat: request.asker, to: job.seat, kind: "request", job, request });
    job.conversation.forEach((each, at) => rows.push({ key: `conversation:${job.id}:${at}`, at: each.at, seat: job.seat, to: null, kind: "note", note: { of: "conversation", job, change: each.change } }));
    if (report) rows.push({ key: `report:${job.id}`, at: report.at, seat: job.seat, to: job.asker, kind: "report", job });
    if (ending) note("ending", ending.at);
    // Work with none of these: its Runs used something, and said nothing of it here.
    if (onlyUsed(job) && !housed.has(job)) note("used", job.at ?? "");
    verdictsOf(job).forEach((verdict, at) => {
      if (!told.has(verdict)) rows.push({ key: `verdict:${job.id}:${verdict.source ?? at}`, at: verdict.at ?? jobTime(job),
        seat: judgeSeat(job, verdict, work), to: null, kind: "verdict", job, verdict });
    });
  }
  return rows.sort(byTime);
}

/** One row's place on the lanes: where its dot stands, whose lane it bends into, and the later row that took it up. */
export type WorkAct = { lane: number | null; to?: number; taken?: number; open?: boolean };
/** A judged piece of work: its seat's lane from the row that asked for it to the row that reported it. `failed`: its Run failed. */
export type WorkBand = { lane: number; from: number; to: number; verdict: TurnVerdict | null };

/**
 * Which row took which up, for the lines between them (`lane`: the lane a seat stands on here, below zero for none):
 * - a request, by its work's report, or else by the end of its Run;
 * - a report, by the first verdict on it said on the lane it was handed to;
 * - a verdict that sent the result back, by the request to put it right, when the same party made it;
 * - a record, as History takes it up (handOverOf): a question by its answer, a request, an answer or a confirmation by
 *   the next row of the very seat it was handed to; a record handed to nobody, by its own party's next row (it still
 *   holds the work).
 * A hand-over nobody took stays `open` where History's rule says so (handOverOpen). Only the seat a row names takes it
 * up: another of the same role or Task is someone else.
 * And the stretch of each judged or failed piece of work, from its first request to its report.
 */
export function workThreads(rows: readonly WorkRow[], lane: (seat: string | null) => number): { acts: WorkAct[]; bands: WorkBand[] } {
  const reports = new Map<string, number>(), endings = new Map<string, number>();
  const requests = new Map<string, number[]>(), verdicts = new Map<string, number[]>(), answers = new Map<string, number[]>();
  const ownLanes = rows.map(row => lane(row.seat));
  const nextBySeat: (number | undefined)[] = [], nextByReceiver: (number | undefined)[] = [];
  const laterBySeat = new Map<string, number>();
  for (let index = rows.length - 1; index >= 0; index--) {
    const { seat, to, kind } = rows[index]!;
    if (to !== null) nextByReceiver[index] = laterBySeat.get(to);
    if (seat === null) continue;
    nextBySeat[index] = laterBySeat.get(seat);
    if (kind !== "note") laterBySeat.set(seat, index);
  }
  const push = (map: Map<string, number[]>, key: string, index: number) => {
    const list = map.get(key);
    if (list) list.push(index);
    else map.set(key, [index]);
  };
  rows.forEach((row, index) => {
    if (row.kind === "report") reports.set(row.job.id, index);
    else if (row.kind === "request") {
      push(requests, row.job.id, index);
      if (row.request.answers) push(answers, row.request.answers.id, index);
    } else if (row.kind === "note" && row.note.of === "ending") endings.set(row.note.job.id, index);
    else if ((row.kind === "verdict" || row.kind === "record") && row.verdict && row.job) push(verdicts, row.job.id, index);
    if (row.kind === "record" && row.row.report.answers) push(answers, row.row.report.answers, index);
  });
  const onLaneAfter = (matches: number[] | undefined, index: number, on: number) =>
    matches?.find(match => match > index && ownLanes[match] === on);
  const acts = rows.map((row, index): WorkAct => {
    const own = ownLanes[index]!, other = lane(row.to);
    if (own < 0 || row.kind === "note") return { lane: null };
    const act: WorkAct = { lane: own };
    if (other >= 0 && other !== own) act.to = other;
    if (row.kind === "request") {
      const end = reports.get(row.job.id) ?? endings.get(row.job.id);
      if (end !== undefined && end > index) act.taken = end;
    } else if (row.kind === "report") {
      if (act.to !== undefined) act.taken = onLaneAfter(verdicts.get(row.job.id), index, other);
    } else if (row.verdict && sentBack(row.verdict) && row.verdict.next?.job) {
      act.taken = onLaneAfter(requests.get(row.verdict.next.job), index, act.to ?? own);
    } else if (row.kind === "record") {
      const { report } = row.row, handed = handOverOf(report);
      // Nobody takes up what was let go or never received, and its writer does not go on with it either.
      if (handOverOpen(row.row)) act.open = act.to !== undefined;
      else if (act.to === undefined) {
        // A hand-over still names its receiver when that seat is hidden or cannot be resolved.
        if (row.to === row.seat || row.to === null && "own" in row.row.name) act.taken = nextBySeat[index];
      } else if (handed === "answer") act.taken = onLaneAfter(answers.get(report.id), index, other);
      else if (handed === "receiver") act.taken = nextByReceiver[index];
    }
    return act;
  });
  const bands: WorkBand[] = [];
  for (const [job, to] of reports) {
    const row = rows[to]!, from = requests.get(job)?.[0], at = lane(row.seat);
    if (row.kind !== "report" || from === undefined || from > to || at < 0) continue;
    const verdict = row.job.report?.failure ? null : verdictOf(row.job) ?? null;
    if (row.job.report?.failure || verdict && settlesResult(verdict.code)) bands.push({ lane: at, from, to, verdict });
  }
  return { acts, bands };
}
