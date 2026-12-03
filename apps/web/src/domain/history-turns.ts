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

const sameRows = (a: readonly HistoryRow[], b: readonly HistoryRow[]) => a.length === b.length && a.every((row, at) => sameRow(row, b[at]!));
const samePassed = (a: FeedTurn["passed"], b: FeedTurn["passed"]) => a.size === b.size && [...a].every(([key, rows]) => sameRows(rows, b.get(key) ?? []));
const sameHead = (a: TurnHead | null, b: TurnHead | null) => a === b || !!a && !!b && a.version === b.version && a.from === b.from && a.to === b.to && a.seats === b.seats && a.live === b.live && a.reasons.join() === b.reasons.join();
/** The rows (newest first) by turn, the turns newest first by when they started: a turn stays where it is however long it goes on. What is the same as `drawn` is that object, so a History read again draws only the turns it changed. */
export function feedTurns(rows: readonly HistoryRow[], heads: ReadonlyMap<string, TurnHead>, told: readonly Told[] = [], drawn: readonly FeedTurn[] = []): FeedTurn[] {
  const turns = new Map<string, FeedTurn>();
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
    let turn = turns.get(key);
    if (!turn) turns.set(key, turn = { key, at: Date.parse(said && heads.get(key)?.from || row.report.at), head: said && heads.get(key) || null, above: [], work: [], asks: [], passed: new Map(), told: [] });
    const of = passes(row);
    if (of) { const passed = turn.passed as Map<string, HistoryRow[]>; passed.set(of, [...passed.get(of) ?? [], row]); continue; }
    const part = !said ? "notice" : row.report.kind === "dialogue" ? "ask" : said.part;
    // What waits on somebody, or what a person can act on, is never folded into the work; nor is anything where nobody worked.
    (part === "ask" ? turn.asks : (part === "work" || part === "covered") && !!turn.head?.seats && !row.report.pinned && !row.report.question && !row.report.runId ? turn.work : turn.above).push(row);
  }
  for (const { key: record, at, turn: key } of told) {
    let turn = turns.get(key);
    if (!turn) turns.set(key, turn = { key, at: Date.parse(heads.get(key)?.from ?? at), head: heads.get(key) ?? null, above: [], work: [], asks: [], passed: new Map(), told: [] });
    turn.told.push(record);
  }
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
/** How many pieces of work a seat was asked for, a request to put one right not counted again. */
export const askedOf = (work: TurnWork, seat: string) => new Set(work.jobs.filter(job => job.seat === seat)
  .flatMap(job => job.requests.filter(request => !request.again).map(request => request.id))).size;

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
  // and effort the end records. None is guessed: where that still leaves two, the row names the end in words.
  const seatFor = (end: FlowEnd | null): string | null => {
    if (!end) return null;
    const role = end.party === "you" ? "user" : end.party === "self" ? end.role === "member" ? "member" : "owner" : end.party;
    const all = work.seats.filter(seat => seat.role === role && (role !== "child" && role !== "parent" || !seat.task || seat.task === end.taskId));
    if (all.length < 2) return all[0]?.key ?? null;
    const ran = all.filter(seat => (end.modelId == null || seat.modelId === end.modelId) && (end.effort == null || seat.effort === end.effort));
    return ran.length === 1 ? ran[0]!.key : null;
  };
  const failures = new Set(work.jobs.flatMap(job => job.report?.failure ? [runPhaseKey(job.report.run, "finished")] : []));
  // A member's record is that member's whose work its Run was, or the one member's when the turn has one.
  const ranBy = new Map(work.jobs.flatMap(job => job.runs.map(run => [run as string, job.seat])));
  const members = work.seats.filter(seat => seat.role === "member");
  const memberOf = (row: HistoryRow) => (row.report.wroteIn ? ranBy.get(row.report.wroteIn) : undefined) ?? (members.length === 1 ? members[0]!.key : seatFor(row.flow.from));
  return [
    ...work.jobs.map((job): WorkItem => ({ key: job.id, at: job.report?.at ?? job.ending?.at ?? job.requests.at(-1)?.at ?? job.at ?? "", seat: job.seat, kind: "job", job })),
    ...work.notes.filter(speaks).map((note): WorkItem => ({ key: note.id, at: note.at, seat: note.seat, kind: "note", note })),
    // A member's failed Run the work says as its result is said there; one whose work another Run took on stands by itself.
    ...records.filter(({ report }) => report.kind !== "error" || report.author?.kind !== "member" || !failures.has(report.key)).map((row): WorkItem => ({ key: row.key, at: row.report.at, kind: "record", row,
      seat: row.flow.from.role === "member" ? memberOf(row) : seatFor(row.flow.from), to: seatFor(row.flow.to) })),
  ].sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
}

/**
 * The Runs going on from a row's moment to the next row's, so each moment of a Run is drawn on one row: one that starts
 * at the next row begins there, and the newest row stands for everything since it.
 */
export const workingOver = (working: TurnWork["working"], from: string, to: string | undefined) =>
  working.filter(span => (to === undefined || span.from < to || span.from <= from) && (span.to === null || span.to >= from));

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
 * party's. One record, so each row is that record with only its own part: your words alone, and the reply alone. Kept
 * by the record's row, so a History read again hands each row the object it drew.
 */
const spoken = new WeakMap<HistoryRow, { words: HistoryRow; reply: HistoryRow }>();
export function dialogueRows(row: HistoryRow): { words: HistoryRow; reply: HistoryRow } | null {
  if (row.report.kind !== "dialogue" || !row.report.description || !row.flow.to) return null;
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
 * (`hands`: its line runs up to that with a head) and whether what is right under it handed it what it says (`fed`:
 * its line stops short there, for that head), and its part of the frame round its exchange (`frame`).
 * A record (`record`) says whether it is the Coordinator's request passing on your words (`passed`), whether it answers
 * a question (`answers`: what was passed on is the answer, or the words it was passed on of), that what ended it stands
 * right above it (`endAbove`: your confirmation, or the answer framed with it), and that how the turn's result was taken stands under it
 * (`verdicts`). A dialogue's reply (`reply`) is the Coordinator's row right above your words. The turn's work (`work`)
 * is the owner's row of its own, from `at`: under the report or question it produced, or, until one comes, above the
 * record it is of.
 * `across`, at a turn's foot only: your words this place took up, by their row, when they stand in another turn now
 * (AnswerMoves). They hand up to it from there only when that turn is the one right under (crossesUp).
 */
export type RailPlace = { hands: boolean; fed: boolean; frame: Frame | null; across: string | null } & ({ part: "record"; row: HistoryRow; passed: boolean; answers: boolean; endAbove: boolean; verdicts: boolean; /** Your answer, standing over the question it answers (AnswerMoves). */ moved: boolean }
  | { part: "reply"; row: HistoryRow } | { part: "work"; row: null; at: string });
/**
 * A place's part of the frame round its exchange, newest first: the top of it, inside it, its foot, or all of it. One
 * exchange is your words with the Coordinator's reply and what it passed on of them, or a question with your answer.
 */
export type Frame = "first" | "middle" | "last" | "only";

/**
 * Your words that answered a question stand right over that question, in the turn it was asked in, so the two read as
 * one exchange; the turn those words started keeps what the Coordinator did with them. `away`: such words, by their
 * row; `over`: them again, by the question's row. Which question a turn's words answered, the record that passed them
 * on says (its `answers`); nothing is told from the order or the times. Only a question among the turns given is
 * answered so: while its turn is not read yet, the words stay where they were said. Words whose question stands in
 * their own turn stay where they are too.
 */
export type AnswerMoves = { away: ReadonlySet<string>; over: ReadonlyMap<string, HistoryRow> };
const questionKey = (taskId: string, id: string) => `${taskId}:${id}`;
export function answerMoves(turns: readonly FeedTurn[]): AnswerMoves {
  const questions = new Map<string, { row: string; turn: string }>();
  for (const turn of turns) for (const { key, report } of turn.above) if (report.kind === "question") questions.set(questionKey(report.taskId, report.id), { row: key, turn: turn.key });
  const away = new Set<string>(), over = new Map<string, HistoryRow>();
  if (questions.size) for (const turn of turns) for (const ask of turn.asks) {
    const answer = turn.passed.get(ask.key)?.find(carriesAnswer)?.report;
    const question = answer?.answers ? questions.get(questionKey(answer.taskId, answer.answers)) : undefined;
    if (!question || question.turn === turn.key || over.has(question.row)) continue;
    away.add(ask.key);
    over.set(question.row, ask);
  }
  return { away, over };
}
const NO_MOVES: AnswerMoves = { away: new Set(), over: new Map() };

/**
 * Whether what the Coordinator passed on is an answer to a question: the answer's own record, or the request that
 * carries it to the Task. The record says so itself; nothing is told from the times.
 */
export const carriesAnswer = ({ report }: HistoryRow) => report.kind === "answer" || report.kind === "request" && !!report.answers;
type Placed = ({ part: "record"; row: HistoryRow; passed: boolean; answers: boolean; moved: boolean } | { part: "reply"; row: HistoryRow } | { part: "work"; row: null })
  & { /** The exchange it is framed with. */ group?: string; /** Your words under it, by their row, when they stand in the turn of the question they answered. */ across?: string };
/**
 * A turn on the rail: each record; for your words, what was passed on of them and the Coordinator's reply right above
 * them, the reply nearest; and when the turn shows its work (`worked`), that work as the owner's row right under the
 * report or question it produced or, until one comes, right above the record it is of. Work going on now (`now`) is
 * the newest thing of its turn: it stands at the top, and how a result was taken waits for it to end. `self` is the open
 * Task's owner's flow, the one the work has. The reply hands up to what was passed on of the same words: both are the
 * Coordinator's answer to them, the reply telling you what it passed on, so following the rail up from your words goes
 * through the reply to the instruction and on to the work.
 * Your answers that stand over their question in another turn (`moves`, AnswerMoves) leave the turn they started and
 * stand in the question's: the question hands up to its answer, and the foot of the turn the answer left names the
 * words it took up (`across`), for the turn right under it to hand them up to (crossesUp). Each exchange is framed as
 * one (Frame): your words with the reply and what was passed on of them, and a question with the answer right over it.
 */
export function turnRail(turn: FeedTurn, self: Flow, worked: boolean, now = false, moves: AnswerMoves = NO_MOVES): RailPlace[] {
  const end = turn.head && !now ? turnEnd(turn) : null, lead = verdictsRow(turn), standing = worked && !end && !now;
  const work: Placed = { part: "work", row: null };
  const items: Placed[] = [];
  const asked = new Set(turn.asks);
  if (worked && (now || !turn.above.length && standing)) items.push(work);
  for (const row of turnRows(turn)) {
    const passed = [...turn.passed.get(row.key) ?? []].sort((a, b) => b.report.at.localeCompare(a.report.at));
    const answered = moves.over.get(row.key), away = moves.away.has(row.key);
    const group = answered ? `answer:${row.key}` : asked.has(row) ? row.key : undefined;
    for (const each of passed) items.push({ part: "record", row: each, passed: true, answers: carriesAnswer(each), moved: false, group });
    // Your words are an answer when what was passed on of them is one. Words that answer and ask for more at once
    // (an answer and a new request passed on of the same message) are an answer too: the question they close is what
    // the reader looks for under it, and the request passed on says the rest on its own row.
    const answers = passed.some(carriesAnswer), dialogue = dialogueRows(row);
    if (answered) items.push({ part: "record", row: dialogueRows(answered)?.words ?? answered, passed: false, answers: true, moved: true, group });
    if (dialogue) items.push({ part: "reply", row: dialogue.reply, group, across: away ? row.key : undefined }, ...away ? [] : [{ part: "record", row: dialogue.words, passed: false, answers, moved: false, group } as const]);
    else if (!away) items.push({ part: "record", row, passed: false, answers, moved: false, group });
    else if (items.at(-1)?.group === group) items.at(-1)!.across = row.key;
    if (worked && (row === end || row === lead && standing)) items.push(work);
  }
  // An answer given to the Task itself stands right over its question already: the two are one exchange as well.
  items.forEach((each, at) => { const under = items[at + 1];
    if (each.part !== "record" || each.group || each.row.report.kind !== "answer" || !each.row.report.answers) return;
    if (under?.part !== "record" || under.group || under.row.report.kind !== "question" || under.row.report.id !== each.row.report.answers || under.row.report.taskId !== each.row.report.taskId) return;
    each.group = under.group = `answer:${under.row.key}`; });
  const flows = items.map(each => each.row?.flow ?? self);
  const hands = items.map((each, at) => { const above = items[at - 1];
    // A question hands up to the answer standing over it, whoever the record says it was asked of.
    return at > 0 && handedUp(flows[at]!, flows[at - 1]!) || each.part === "reply" && above?.part === "record" && above.passed || above?.part === "record" && above.moved; });
  const framed = (at: number): Frame | null => {
    const group = items[at]!.group;
    if (!group) return null;
    const top = items[at - 1]?.group !== group, foot = items[at + 1]?.group !== group;
    return top && foot ? "only" : top ? "first" : foot ? "last" : "middle";
  };
  return items.map((each, at): RailPlace => {
    // Only the turn's foot can be handed to from the turn under it: further up, the next row carries the line on.
    const joins = { hands: hands[at]!, fed: !!hands[at + 1], frame: framed(at), across: at === items.length - 1 && each.across || null };
    // The work starts when what is right under it handed it on, else when the turn did.
    if (each.part === "work") return { part: each.part, row: each.row, ...joins, at: hands[at + 1] && items[at + 1]?.row?.report.at || turn.head?.from || "" };
    if (each.part === "reply") return { part: each.part, row: each.row, ...joins };
    // How it ended stands right above it: a review's confirmation, or a question's answer in its frame (grouped by the question's row).
    const over = items[at - 1], ended = each.row.outcome?.kind;
    const endAbove = ended === "confirmed" ? over?.row?.report.kind === "confirm" : ended === "answered" && each.group === `answer:${each.row.key}` && over?.group === each.group;
    return { part: each.part, row: each.row, passed: each.passed, answers: each.answers, moved: each.moved, ...joins, endAbove, verdicts: worked && !!end && each.row === lead };
  });
}

/**
 * Whether a turn's first place is your answer handing up, across the divider, to the foot of the turn right above it
 * (`over`, that turn's rail): only when that foot took up those very words. That an answer stands first and that the
 * turn above gave words away is not enough: the words it gave away may answer another question, and the answer here
 * may have been taken up in a turn further up or in another day, which no line of this rail reaches.
 */
export function crossesUp(rail: readonly RailPlace[], over: readonly RailPlace[] | undefined): boolean {
  const first = rail[0], foot = over?.at(-1);
  return first?.part === "record" && first.moved && !!foot?.across && foot.across === first.row.key;
}
