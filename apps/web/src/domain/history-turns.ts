import type { TurnHead, TurnJob, TurnNote, TurnSeat, TurnVerdict, TurnWork } from "@alpacawork/contract";
import { settlesResult } from "@alpacawork/raw/reasons";
import { noteSpeaks, runPhaseKey } from "@alpacawork/contract";
import { sameRow, type HistoryRow } from "./history-rows";
import type { Flow, FlowEnd } from "./flow";

/**
 * One turn of the feed, newest first inside: what it ended with and whatever may not be missed (`above`), the records of
 * the work between (`work`, drawn inside the turn's work), and what was asked (`asks`), your words to the Coordinator and
 * its replies always among them: the work is the agents' own. What the Coordinator passed on of your words stands under
 * them. Which part a record is, the server says; a record it gave no turn stands alone.
 */
export type FeedTurn = { key: string; at: number; head: TurnHead | null; above: HistoryRow[]; work: HistoryRow[]; asks: HistoryRow[]; /** What was passed on of one of the asks, by the ask's row. */ passed: ReadonlyMap<string, readonly HistoryRow[]>; /** The addresses its work tells as jobs. */ told: string[] };

/** A record a turn's work says as a job: a place in the turn a link can name, never a row of its own. */
export type Told = { key: string; at: string; turn: string; /** Its job, by the request it is or the Run that wrote it. */ request?: string; run?: string };

export const sameRows = (a: readonly HistoryRow[], b: readonly HistoryRow[]) => a.length === b.length && a.every((row, at) => sameRow(row, b[at]!));
const samePassed = (a: FeedTurn["passed"], b: FeedTurn["passed"]) => a.size === b.size && [...a].every(([key, rows]) => sameRows(rows, b.get(key) ?? []));
const sameHead = (a: TurnHead | null, b: TurnHead | null) => a === b || !!a && !!b && a.number === b.number && a.version === b.version && a.from === b.from && a.to === b.to && a.seats === b.seats && a.live === b.live && a.reasons.join() === b.reasons.join() && a.result?.key === b.result?.key;
/** The rows (newest first) by turn, the turns newest first by when they started: a turn stays where it is however long it goes on. What is the same as `drawn` is that object, so a History read again draws only the turns it changed. */
export function feedTurns(rows: readonly HistoryRow[], heads: ReadonlyMap<string, TurnHead>, told: readonly Told[] = [], drawn: readonly FeedTurn[] = []): FeedTurn[] {
  const turns = new Map<string, FeedTurn>();
  const turnOf = (key: string, at: string, head: TurnHead | null) => {
    let turn = turns.get(key);
    if (!turn) turns.set(key, turn = { key, at: Date.parse(head?.from ?? at), head, above: [], work: [], asks: [], passed: new Map(), told: [] });
    return turn;
  };
  const words = new Map<string, string>();
  for (const { key, report } of rows) if (report.turn) {
    const name = (id: string) => `${report.turn!.key}\n${id}`;
    if (report.kind === "dialogue") { words.set(name(report.id), key); if (report.message) words.set(name(report.message), key); }
    else if (report.kind === "answer" && report.answers) words.set(name(report.answers), key);
  }
  /** The row of your words, held here, that a request or an answer of the Coordinator's only passes on. */
  const passing = new Map<string, string>();
  for (const { key, report, flow } of rows) {
    if (!report.turn || flow.from.party !== "coordinator" || report.turn.part !== "covered" && report.kind !== "answer") continue;
    const held = (id: string | undefined) => id ? words.get(`${report.turn!.key}\n${id}`) : undefined;
    const of = held(report.message) ?? (report.kind === "request" ? held(report.answers) : undefined);
    if (of && of !== key) passing.set(key, of);
  }
  // What passes on an answer that itself only passes your words on stands under those words.
  const passes = (row: HistoryRow) => { let of = passing.get(row.key); for (let seen = 0; of && passing.has(of) && seen < 9; seen++) of = passing.get(of); return of; };
  for (const row of rows) {
    const said = row.report.turn, key = said?.key ?? row.key;
    const turn = turnOf(key, row.report.at, said ? heads.get(key) ?? null : null);
    const of = passes(row);
    if (of) { const passed = turn.passed as Map<string, HistoryRow[]>; passed.set(of, [...passed.get(of) ?? [], row]); continue; }
    const part = !said ? "notice" : row.report.kind === "dialogue" ? "ask" : said.part;
    // What waits on somebody, or what a person can act on, is never folded into the work; nor is anything where nobody worked.
    (part === "ask" ? turn.asks : (part === "work" || part === "covered") && !!turn.head?.seats && !row.report.pinned && !row.report.question && !row.report.runId ? turn.work : turn.above).push(row);
  }
  for (const { key: record, at, turn: key } of told) turnOf(key, at, heads.get(key) ?? null).told.push(record);
  // The stream can bring the work of a turn before History brings what asked for it or came of it.
  for (const [key, head] of heads) if (head.seats) turnOf(key, head.from, head);
  const before = new Map(drawn.map(turn => [turn.key, turn]));
  return [...turns.values()].sort((a, b) => b.at - a.at).map(turn => {
    const was = before.get(turn.key);
    if (!was) return turn;
    const parts = { head: sameHead(was.head, turn.head) ? was.head : turn.head, above: sameRows(was.above, turn.above) ? was.above : turn.above,
      told: was.told.join() === turn.told.join() ? was.told : turn.told, passed: samePassed(was.passed, turn.passed) ? was.passed : turn.passed, work: sameRows(was.work, turn.work) ? was.work : turn.work, asks: sameRows(was.asks, turn.asks) ? was.asks : turn.asks };
    return was.at === turn.at && parts.head === was.head && parts.above === was.above && parts.work === was.work && parts.asks === was.asks && parts.passed === was.passed && parts.told === was.told ? was : { ...turn, ...parts };
  });
}

/**
 * A turn's records in time order, newest first: what it ended with and what was said or asked during it. Equal times
 * keep what it ended with above what started it.
 */
export const turnRows = (turn: Pick<FeedTurn, "above" | "asks">): HistoryRow[] =>
  [...turn.above, ...turn.asks].sort((a, b) => Date.parse(b.report.at) - Date.parse(a.report.at));

export const sentBack = (verdict: Pick<TurnVerdict, "code"> | null | undefined) => verdict?.code === "fix" || verdict?.code === "redo";
export const setAside = (verdict: Pick<TurnVerdict, "code"> | null | undefined) => verdict?.code === "dropped";
export const notUsed = (verdict: Pick<TurnVerdict, "code"> | null | undefined) => sentBack(verdict) || setAside(verdict);
/** Asked to go on, or held: that says nothing of the result, so it is neither adopted nor set aside. */
export const continued = (verdict: Pick<TurnVerdict, "code"> | null | undefined) => !!verdict && !settlesResult(verdict.code);
/** Taken as it is. */
export const adopted = (verdict: Pick<TurnVerdict, "code"> | null | undefined) => verdict?.code === "adopted";
/** A verdict counts on a result that came back; a Run that failed says only that. */
export const verdictsOf = (job: TurnJob) => job.verdicts.filter(verdict => verdict.question || job.report && !job.report.failure);
export const verdictOf = (job: TurnJob) => verdictsOf(job).at(-1);
/** Where one person's work stands now: a report's end, or `back` for a report sent back and not put right since. */
export type Standing = Ends["end"] | "back";
/**
 * Where one person's work stands now, in one word: a Run of theirs that failed after their last report, else where that
 * report stands — taken, set aside, failed, sent back (`back`), or sent back and where its fix got to; null while nobody
 * has judged it. How it got there (each time it was sent back, and why) is said only where it is asked for.
 */
export function standing(report: TurnJob, outcome: Pick<SeatOutcome, "failed" | "afterFailure"> | null): Standing | null {
  if (report.report?.failure || outcome?.failed && !outcome.afterFailure) return "failed";
  const verdict = verdictOf(report);
  if (adopted(verdict)) return "adopted";
  if (setAside(verdict)) return "dropped";
  if (!sentBack(verdict)) return null;
  // A fix someone else reported, not judged yet, leaves this report where the verdict put it.
  const fix = verdict!.next?.last.end;
  return !fix || fix === "reported" ? "back" : fix;
}
export const isAsker = (seat: Pick<TurnSeat, "role">) => seat.role === "user" || seat.role === "coordinator" || seat.role === "parent";

type Ends = { end: NonNullable<TurnVerdict["next"]>["last"]["end"] | "sentBack"; count: number; at: string | null };
/** What became of one seat's reports, counted from its jobs. */
export type SeatOutcome = {
  /** Whoever took them, when one did; null when several did or the record does not say. */
  by: "asker" | "coordinator" | "user" | null;
  back: { times: number; jobs: number; causes: [NonNullable<TurnVerdict["cause"]>, number][]; aspects: [TurnVerdict["aspects"][number], number][]; notes: string[]; ends: Ends[] } | null;
  dropped: { count: number; causes: [NonNullable<TurnVerdict["cause"]>, number][]; aspects: [TurnVerdict["aspects"][number], number][]; notes: string[] } | null;
  adopted: number; reports: number; failed: number;
  /** When a report came after the last failure. */
  afterFailure: string | null;
};
const tally = <T>(list: readonly T[]): [T, number][] => [...list.reduce((sum, each) => sum.set(each, (sum.get(each) ?? 0) + 1), new Map<T, number>())].sort((a, b) => b[1] - a[1]);
const reasons = (verdicts: readonly TurnVerdict[]) => {
  return { causes: tally(verdicts.flatMap(verdict => verdict.cause ?? [])), aspects: tally(verdicts.flatMap(verdict => verdict.aspects)),
    notes: verdicts.flatMap(verdict => verdict.note ?? []) };
};
export function seatOutcome(work: TurnWork, seat: string): SeatOutcome | null {
  const jobs = work.jobs.filter(job => job.seat === seat), byId = new Map(work.jobs.map(job => [job.id, job]));
  const reported = jobs.filter(job => job.report && !job.report.failure), failed = jobs.filter(job => job.report?.failure);
  const decisions = jobs.flatMap(job => verdictsOf(job).map(verdict => ({ job, verdict })));
  const backs = decisions.filter(({ verdict }) => sentBack(verdict)), dropped = decisions.filter(({ verdict }) => setAside(verdict));
  const followed = new Set(backs.flatMap(({ job, verdict }) => verdict.next?.job && verdict.next.job !== job.id ? [verdict.next.job] : []));
  const roots = new Map(backs.filter(({ job }) => !followed.has(job.id)).map(({ job, verdict }) => [job.id, verdict]));
  const told = new Set<string>();
  for (const [id] of roots) for (let at = byId.get(id); at && !told.has(at.id);) {
    told.add(at.id);
    const next = verdictsOf(at).filter(sentBack).at(-1)?.next?.job;
    at = next ? byId.get(next) : undefined;
  }
  const ends: Ends[] = [];
  for (const root of roots.values()) {
    const last = root.next?.last ?? { end: "sentBack" as const, at: null }, same = ends.find(each => each.end === last.end);
    if (same) { same.count++; same.at = last.at; } else ends.push({ end: last.end, count: 1, at: root.next ? last.at : null });
  }
  const adopted = reported.filter(job => {
    const verdict = verdictOf(job);
    return verdict?.code === "adopted" && !told.has(job.id);
  }).length;
  if (!backs.length && !dropped.length && !adopted && !failed.length) return null;
  const judges = tally(decisions.map(({ verdict }) => verdict.question?.askedTo ? null : verdict.by));
  const lastFailure = failed.at(-1)?.report?.at;
  return { by: judges.length === 1 ? judges[0]![0] : null,
    back: backs.length ? { times: backs.length, jobs: roots.size, ...reasons(backs.map(({ verdict }) => verdict)), ends } : null,
    dropped: dropped.length ? { count: dropped.length, ...reasons(dropped.map(({ verdict }) => verdict)) } : null,
    adopted, reports: reported.length, failed: failed.length,
    afterFailure: lastFailure ? reported.filter(job => job.report!.at > lastFailure).at(-1)?.report?.at ?? null : null };
}

/** The seats in the order their rows stand: a child's lines together. */
export function listedSeats(work: TurnWork): TurnSeat[] {
  const rank = ["user", "coordinator", "parent", "owner", "member", "child"];
  const seats = work.seats.filter(seat => !isAsker(seat) || seat.role === "coordinator" && (seat.skills.length > 0 || seat.mcp.length > 0))
    .sort((a, b) => rank.indexOf(a.role) - rank.indexOf(b.role) || b.ms - a.ms);
  const out: TurnSeat[] = [];
  for (const seat of seats) {
    if (out.includes(seat)) continue;
    if (seat.role === "child") out.push(...seats.filter(each => each.role === "child" && each.task === seat.task));
    else out.push(seat);
  }
  out.push(...seats.filter(seat => !out.includes(seat)));
  return out;
}

/** One thing in the rows of the work: a piece of work, a recorded reason, or a record of the Task between. */
export type WorkItem = { key: string; at: string; seat: string | null }
  & ({ kind: "job"; job: TurnJob } | { kind: "note"; note: TurnNote } | { kind: "record"; row: HistoryRow; to: string | null });
/** A reason is a row of its own when it is off the usual way or says something. */
const speaks = (note: TurnNote) => noteSpeaks(note);
/** Everything of the work, oldest first. */
export function workItems(work: TurnWork, records: readonly HistoryRow[]): WorkItem[] {
  // A record's end is the one seat of its role (and Task) here, or among several, the one whose Run ran with the model
  // and effort the end records, with the recorded agent breaking a tie. If two seats still fit, the row names the end
  // in words.
  const seatFor = (end: FlowEnd | null): string | null => {
    if (!end) return null;
    const role = end.party === "you" ? "user" : end.party === "self" ? end.role === "member" ? "member" : "owner" : end.party;
    const all = work.seats.filter(seat => seat.role === role && (role !== "child" && role !== "parent" || !seat.task || seat.task === end.taskId));
    if (all.length < 2) return all[0]?.key ?? null;
    const ran = all.filter(seat => (end.modelId == null || seat.modelId === end.modelId) && (end.effort == null || seat.effort === end.effort));
    const matched = ran.length > 1 && end.profileKey ? ran.filter(seat => seat.agent === end.profileKey) : ran;
    return matched.length === 1 ? matched[0]!.key : null;
  };
  const failures = new Set(work.jobs.flatMap(job => job.report?.failure ? [runPhaseKey(job.report.run, "finished")] : []));
  // A known writing Run identifies its participant even when several use the same model.
  const ranBy = new Map(work.jobs.flatMap(job => job.runs.map(run => [run as string, job.seat])));
  return [
    // Work is listed at its result, its end, its last request, or with none of them, its Run's start. Work that says no time has no place among the rows.
    ...work.jobs.flatMap((job): WorkItem[] => {
      const at = job.report?.at ?? job.ending?.at ?? job.requests.at(-1)?.at ?? job.at;
      return at ? [{ key: job.id, at, seat: job.seat, kind: "job", job }] : [];
    }),
    ...work.notes.filter(speaks).map((note): WorkItem => ({ key: note.id, at: note.at, seat: note.seat, kind: "note", note })),
    // A member's failed Run the work says as its result is said there; one whose work another Run took on stands by itself.
    ...records.filter(({ report }) => report.kind !== "error" || report.author?.kind !== "member" || !failures.has(report.key)).map((row): WorkItem => ({ key: row.key, at: row.report.at, kind: "record", row,
      seat: (row.report.wroteIn ? ranBy.get(row.report.wroteIn) : undefined) ?? seatFor(row.flow.from), to: seatFor(row.flow.to) })),
  ].sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
}

/**
 * The turn's seats with a line for you or the Coordinator wherever a record of its work comes from or goes to, or one of
 * them took a result, though nothing they asked opened the turn: whoever did something in it is drawn where they did it.
 */
export function seatsOfWork(work: TurnWork, records: readonly HistoryRow[]): TurnWork {
  const roles = new Set<"user" | "coordinator">();
  const named = (party: string | undefined) => party === "you" ? "user" : party === "coordinator" ? "coordinator" : null;
  for (const row of records) for (const end of [row.flow.from, row.flow.to]) { const role = named(end?.party); if (role) roles.add(role); }
  for (const verdict of [...work.verdicts, ...work.jobs.flatMap(job => job.verdicts)]) if (verdict.by === "user" || verdict.by === "coordinator") roles.add(verdict.by);
  const missing = [...roles].filter(role => !work.seats.some(seat => seat.role === role));
  return missing.length ? { ...work, seats: [...work.seats, ...missing.map((role): TurnSeat => ({ key: `@${role}`, role, task: null, title: null, agent: null, modelId: null,
    effort: null, agents: 0, ms: 0, tokens: null, skills: [], mcp: [], anew: 0, compacted: 0, aim: null }))] } : work;
}

/** One end of a hand-over: the same party, the same Task, and its owner or one of its members. */
const sameEnd = (a: FlowEnd, b: FlowEnd) => a.party === b.party && (a.taskId ?? null) === (b.taskId ?? null) && (a.role ?? "owner") === (b.role ?? "owner");
/** What stands lower on the rail (earlier) handed what it says to what stands right above it: whoever wrote that is who it went to. */
export const handedUp = (lower: Flow, upper: Flow) => !!lower.to && sameEnd(lower.to, upper.from);
/** What ended a turn: the first report or question its Task's owner sent back. */
export const turnEnd = (turn: Pick<FeedTurn, "above">): HistoryRow | null => [...turn.above].reverse().find(({ report, flow }) =>
  (report.kind === "report" || report.kind === "review" || report.kind === "question") && flow.from.party === "self" && flow.from.role !== "member") ?? null;
/** The record a turn's verdicts stand under: the one that waits on you, else what the turn ended with. */
const verdictsRow = (turn: Pick<FeedTurn, "above">): HistoryRow | undefined => turn.above[Math.max(0, turn.above.findIndex(row => row.report.currentWait))];

/** The key a dialogue's reply stands under on the rail, apart from your words: it opens and closes by itself. */
export const replyKey = (key: string) => `reply:${key}`;
/**
 * A dialogue on the rail is two rows: your words to the Coordinator, and above them its reply to you, each its own
 * party's. One record, so each row is that record with only its own part: your words alone, and the reply alone. The
 * reply's row can stand before the reply is written, with no words of its own (`turnRail` keeps it where what was passed
 * on of your words is here to put under it), so the row does not change shape when the reply arrives. Kept by the
 * record's row, so a History read again hands each row the object it drew.
 */
const spoken = new WeakMap<HistoryRow, { words: HistoryRow; reply: HistoryRow }>();
export function dialogueRows(row: HistoryRow): { words: HistoryRow; reply: HistoryRow } | null {
  if (row.report.kind !== "dialogue" || !row.flow.to) return null;
  const held = spoken.get(row);
  if (held) return held;
  const { answerFiles: _files, ...words } = row.report, { name } = row;
  const rows = { words: { ...row, report: { ...words, description: null } },
    reply: { ...row, key: replyKey(row.key), report: { ...row.report, text: "" }, flow: { from: row.flow.to, to: row.flow.from },
      name: "ends" in name ? { ends: [name.ends[1], name.ends[0]] } as const : name } };
  spoken.set(row, rows);
  return rows;
}

/**
 * A place on a turn's rail, newest first. Each says whether it handed what it says on to what is right above it
 * (`hands`): then that row says who took it up, and it need not say again who it went to.
 * A record (`record`) says whether it is the Coordinator's request passing on your words (`passed`), whether it answers
 * a question (`answers`: what was passed on is the answer, or the words it was passed on of) and which ones
 * (`answering`, questionKey: one message can answer several), that what ended it stands right above it (`endAbove`: your confirmation, or the answer
 * to it), that how the turn's result was taken stands under it (`verdicts`), and whether the turn's work stands embedded
 * inside its card (`work`). A dialogue's reply (`reply`) is the Coordinator's row right above your words. The turn's
 * standalone work row (`work`) stands for a live working card or a resultless turn, from `at`.
 */
export type RailPlace = { hands: boolean } & ({ part: "record"; row: HistoryRow; passed: boolean; answers: boolean; answering: readonly string[]; endAbove: boolean; verdicts: boolean; work: boolean }
  | { part: "reply"; row: HistoryRow; handed: readonly HistoryRow[] } | { part: "work"; row: null; at: string });

/** A record this Task's turn waits on you for: its own question to you, or the question or review its ball waits on. */
export const waitsOnYou = (row: HistoryRow) => !!row.report.currentWait || !!row.report.userQuestion;
/** A report waiting for your review: the submission the Task's ball waits on. */
export const isWaitingReview = ({ report }: HistoryRow) =>
  !!report.currentWait && (report.kind === "review" || (report.kind === "report" && report.set === "done"));
/**
 * The turn the working card stands in: the one the work is for (`work`), unless its report already waits for your review.
 * A review waits only once the Run that reported has ended, but the Task's record and its Runs are read apart, so a card
 * still listed then is a stale one: placing it would draw it under the report on its way out. A question does not close
 * the work, which can go on after asking.
 */
export const cardTurn = (work: Pick<FeedTurn, "key" | "above"> | null | undefined) =>
  work && !work.above.some(isWaitingReview) ? work.key : undefined;

/**
 * The turn that holds a record, by its key: rows are made again whenever what names them changes, while a turn whose
 * rows read the same keeps the ones it was drawn with (feedTurns).
 */
export const turnHolding = (turns: readonly FeedTurn[], key: string) => turns.find(turn => turn.above.some(row => row.key === key)) ?? null;

/**
 * The turn of a question or review waiting on you that the unplaced work going on belongs to: the newest waiting row
 * recorded at or after the work's turn started (`from`), matching `turnRail`'s rule once the turn is drawn.
 */
export function waitingTurnForWork(
  turns: readonly FeedTurn[],
  rows: readonly HistoryRow[],
  from: string | null | undefined,
): string | null {
  if (!from) return null;
  const start = Date.parse(from);
  if (!Number.isFinite(start)) return null;
  const asked = rows.find(row => waitsOnYou(row) && Date.parse(row.report.at) >= start);
  return asked ? turnHolding(turns, asked.key)?.key ?? null : null;
}

/** A question by its Task and its ID: what an answer names (its `answers`). */
export const questionKey = (taskId: string, id: string) => `${taskId}:${id}`;
/** The question a record answers, when it is an answer or the request that carries one. */
const answerOf = (row: HistoryRow): string[] => carriesAnswer(row) && row.report.answers ? [questionKey(row.report.taskId, row.report.answers)] : [];

/**
 * Whether what the Coordinator passed on is an answer to a question: the answer's own record, or the request that
 * carries it to the Task. The record says so itself; nothing is told from the times.
 */
export const carriesAnswer = ({ report }: HistoryRow) => report.kind === "answer" || report.kind === "request" && !!report.answers;
type Placed = { part: "record"; row: HistoryRow; passed: boolean; answers: boolean; answering: readonly string[] } | { part: "reply"; row: HistoryRow; handed: readonly HistoryRow[] } | { part: "work"; row: null };
/**
 * A turn on the rail: each record where it was said, and for your words, the Coordinator's reply right above them,
 * which holds what was passed on of them (`handed`; a row of its own only where there is no reply); and when the turn shows its work (`worked`), that work stands
 * embedded inside the report or question it produced (`work: true` on `end`), or as a standalone owner row when no result
 * has come yet (`standing`) or while the live working card stands for it (`now`).
 * Work going on now (`now`) is the newest thing of its turn: it stands at the top, and how a result was taken waits for
 * it to end, except while a question or review of the turn waits on you (waitsOnYou): that stands above it, and the
 * working card stands under the report or question it produced (`settled`). `self` is the open
 * Task's owner's flow, the one the work has. A reply that passed your words on hands up as the request did, so
 * following the rail up from your words goes through the reply on to the work or its result. Your answer stands where you gave it, in
 * the turn it started; when that is right over its question, the question hands up to it (handedUp).
 */
export function turnRail(turn: FeedTurn, self: Flow, worked: boolean, now = false): RailPlace[] {
  const end = turn.head && !now ? turnEnd(turn) : null, lead = verdictsRow(turn), standing = worked && !end && !now;
  const work: Placed = { part: "work", row: null };
  const waiting = now ? turn.above.find(waitsOnYou) : undefined;
  const settled = waiting && (turnEnd(turn) ?? waiting);
  const items: Placed[] = [];
  if (worked && (now && !waiting || !turn.above.length && standing)) items.push(work);
  for (const row of turnRows(turn)) {
    const passed = [...turn.passed.get(row.key) ?? []].sort((a, b) => b.report.at.localeCompare(a.report.at));
    const dialogue = dialogueRows(row);
    // The reply's row stands from the start: as soon as what was passed on of your words is here to put under it, it
    // is the row those words are read in, with no words of its own until the reply is written. A dialogue that left
    // nothing on this Task keeps one row, as it did before.
    const reply = dialogue && (dialogue.reply.report.description || passed.length) ? dialogue : null;
    // What was passed on of your words is told by the Coordinator's reply to them, on its slips (`handed`), as in the
    // conversation; it has a row of its own only where there is no reply to tell it.
    if (!reply) for (const each of passed) items.push({ part: "record", row: each, passed: true, answers: carriesAnswer(each), answering: answerOf(each) });
    // Your words are an answer when what was passed on of them is one. Words that answer and ask for more at once
    // (an answer and a new request passed on of the same message) are an answer too: the question they close is what
    // the reader looks for under it, and the request passed on says the rest on its own row.
    const answering = [...new Set([...passed.flatMap(answerOf), ...answerOf(row)])];
    if (reply) items.push({ part: "reply", row: reply.reply, handed: passed });
    items.push({ part: "record", row: reply?.words ?? row, passed: false, answers: passed.some(carriesAnswer), answering });
    if (worked && (row === lead && standing || row === settled)) items.push(work);
  }
  const flows = items.map(each => each.row?.flow ?? self);
  // A reply that tells what it passed on hands up as the request it passed to the row above did, whichever of its
  // slips that is: following the rail up from your words goes through the reply on to the work it asked for.
  const sent = (at: number) => { const each = items[at]; return each?.part === "reply" && at > 0 ? each.handed.find(one => handedUp(one.flow, flows[at - 1]!)) : undefined; };
  const hands = items.map((each, at) => at > 0 && (each.part === "reply" && each.handed.length ? !!sent(at) : handedUp(flows[at]!, flows[at - 1]!)));
  return items.map((each, at): RailPlace => {
    // The work starts when what is right under it handed it on, else when the turn did.
    if (each.part === "work") return { part: each.part, row: each.row, hands: hands[at]!, at: hands[at + 1] && (sent(at + 1) ?? items[at + 1]?.row)?.report.at || turn.head?.from || "" };
    if (each.part === "reply") return { part: each.part, row: each.row, handed: each.handed, hands: hands[at]! };
    return { part: each.part, row: each.row, passed: each.passed, answers: each.answers, answering: each.answering, hands: hands[at]!,
      endAbove: endsAbove(each.row, items[at - 1]), verdicts: worked && !!end && each.row === lead, work: worked && !!end && each.row === end };
  });
}
/** Whether the place right above a question (`over`) is an answer to it. */
export const answeredAbove = (question: HistoryRow, over: { answering?: readonly string[] } | undefined) =>
  question.report.kind === "question" && !!over?.answering?.includes(questionKey(question.report.taskId, question.report.id));
/** How a record ended stands right above it: a review's confirmation, or the answer to the question it is. */
export function endsAbove(row: HistoryRow, over: { row: HistoryRow | null; answering?: readonly string[] } | undefined): boolean {
  const ended = row.outcome?.kind;
  return ended === "confirmed" ? over?.row?.report.kind === "confirm" : ended === "answered" && answeredAbove(row, over);
}
/**
 * A turn's rail under the turn above it in its day: when its first place is a question whose answer is the foot of that
 * turn (`foot`), that answer took it up, so it does not say again who it went to (`hands`) nor how it ended (`endAbove`).
 */
export function meetAbove(rail: readonly RailPlace[], foot: RailPlace | undefined): readonly RailPlace[] {
  const [first, ...rest] = rail;
  if (first?.part !== "record" || foot?.part !== "record" || !answeredAbove(first.row, foot)) return rail;
  return [{ ...first, hands: true, endAbove: endsAbove(first.row, foot) }, ...rest];
}
