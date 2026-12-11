import type { TurnJob, TurnNote, TurnVerdict, TurnWork } from "@alpacawork/contract";
import { settlesResult } from "@alpacawork/raw/reasons";
import { sentBack, verdictsOf, type WorkItem } from "./history-turns";
import type { HistoryRow } from "./history-rows";

/**
 * The rows of a turn's work, on History's own row rule: one row per hand-over or act, each at its own time. A piece of
 * work is no row of its own: what was asked of it, what came back and how that was taken are three rows, sorted with the
 * records and the notes into the one time order of the list.
 */
type Request = TurnJob["requests"][number];
/** Records without a hand-over. */
export type WorkNote =
  | { of: "note"; note: Exclude<TurnNote, { kind: "conversation" }> }
  | { of: "ending" | "used" | "placed"; job: TurnJob };
export type WorkRow = {
  key: string; at: string;
  /** Whose row it is (its dot stands on their lane), and whom it was handed to. */
  seat: string | null; to: string | null;
} & (
  | { kind: "request"; job: TurnJob; request: Request; previous: TurnJob | null; starts: TurnWork["working"][number] | null; workingSince?: string }
  | { kind: "report"; job: TurnJob; result: FlowResult | null }
  | { kind: "verdict"; job: TurnJob; verdict: TurnVerdict }
  /** A record of the Task between. `verdict`: the answer it is says how a result was taken, so that is said here and on no row of its own.
   * `used`: work of no request or result whose Run wrote this record, so what it used is said under it, not on a row of its own. */
  | { kind: "record"; row: HistoryRow; verdict: TurnVerdict | null; job: TurnJob | null; used: TurnJob | null }
  | { kind: "note"; note: WorkNote });

export type ResultKind = "adopted" | "sentBack" | "dropped" | "held";
export type FlowResult = { kind: ResultKind; verdict: TurnVerdict; judge: string | null; next: TurnJob | null };
type Change = TurnJob["conversation"][number]["change"];
export type ConversationMark = { id: string; run: string; at: string; change: Change };

export function conversationBySeat(work: TurnWork): ReadonlyMap<string, ConversationMark[]> {
  const marks = new Map<string, ConversationMark[]>();
  const add = (seat: string, mark: ConversationMark) => {
    const list = marks.get(seat) ?? [];
    list.push(mark);
    marks.set(seat, list);
  };
  for (const note of work.notes) if (note.kind === "conversation") add(note.seat, note);
  for (const job of work.jobs) {
    const run = job.runs[0];
    if (run) job.conversation.forEach((event, index) => add(job.seat, { id: `${job.id}:conversation:${index}`, run, ...event }));
  }
  for (const list of marks.values()) list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return marks;
}

function resultOf(job: TurnJob, work: TurnWork, jobs: ReadonlyMap<string, TurnJob>): FlowResult | null {
  if (!job.report || job.report.failure) return null;
  const verdict = verdictsOf(job).filter(each => settlesResult(each.code) || each.code === "later").at(-1);
  if (!verdict) return null;
  const kind = sentBack(verdict) ? "sentBack" : verdict.code === "later" ? "held" : verdict.code === "dropped" ? "dropped" : "adopted";
  const next = verdict.next?.job ? jobs.get(verdict.next.job) ?? null : null;
  return { kind, verdict, judge: judgeSeat(job, verdict, work), next: next?.requests.length ? next : null };
}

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
  const jobs = new Map(work.jobs.map(job => [job.id, job]));
  const working = new Map(work.working.map(span => [span.run, span]));
  const liveRequests = new Map(work.working.flatMap(span => span.to === null && span.request ? [[span.request, span] as const] : []));
  const results = new Map(work.jobs.map(job => [job.id, resultOf(job, work, jobs)]));
  const judged = new Map<string, { job: TurnJob; verdict: TurnVerdict }>();
  for (const job of work.jobs) for (const verdict of job.verdicts) {
    if (verdict.question && verdict.at && !job.report) judged.set(`${verdict.question.id}:${verdict.at}`, { job, verdict });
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
      if (item.note.kind === "conversation") continue;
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
    for (const [index, request] of requests.entries()) {
      const live = liveRequests.get(request.id);
      rows.push({
        key: `request:${job.id}:${request.id}`, at: request.at, seat: request.asker, to: job.seat, kind: "request", job, request,
        previous: request.again?.job ? jobs.get(request.again.job) ?? null : null,
        starts: index === 0 ? working.get(job.runs[0]!) ?? null : null,
        workingSince: !report && !ending && live?.seat === job.seat ? live.from : undefined,
      });
    }
    if (report) rows.push({ key: `report:${job.id}`, at: report.at, seat: job.seat, to: job.asker, kind: "report", job, result: results.get(job.id) ?? null });
    if (ending) note("ending", ending.at);
    // Work with none of these: its Runs used something, and said nothing of it here.
    if (onlyUsed(job) && !housed.has(job)) note("used", job.at ?? "");
    if (!report) verdictsOf(job).forEach((verdict, at) => {
      if (!told.has(verdict)) rows.push({ key: `verdict:${job.id}:${verdict.source ?? at}`, at: verdict.at ?? jobTime(job),
        seat: judgeSeat(job, verdict, work), to: null, kind: "verdict", job, verdict });
    });
  }
  return rows.sort(byTime);
}
