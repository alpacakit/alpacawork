import type { EventTurn, RunId } from '@alpacawork/contract';
import { historyCursor, historyEventKey } from '@alpacawork/contract';
import type { TurnLink } from '@alpacawork/contract/analysis';
import type { TurnCauses } from './history-turn-causes.js';
import type { HistoryEvent } from './task-reads.js';
import { finishRecords } from './record-work.js';

export type Boundary = {
  key: string;
  from: string;
  start?: { key: string; cursor: string };
  beforeFirstAsk: boolean;
  asks: HistoryEvent[];
  result: HistoryEvent | null;
  waiting?: HistoryEvent;
  /** Its place among the turns. */
  order: number;
};
type Assignment = { turn: Boundary; link: TurnLink };

const notices = new Set<HistoryEvent['kind']>(['error', 'run_end', 'urgent', 'changed', 'expired', 'withdrawn']);
const external = (event: HistoryEvent) => event.author?.kind === 'human' || event.author?.kind === 'main' || event.author?.kind === 'parent';
const isRequestOrAnswer = (event: HistoryEvent) => event.kind === 'request' || event.kind === 'answer';
/** Words said to the Coordinator are an ask only when a record passed them on to a Task. */
const isAsk = (event: HistoryEvent, passed: ReadonlySet<string>) => !event.fromChild && (
  event.kind === 'dialogue' && passed.has(event.id) ||
  event.kind === 'answer' && external(event) ||
  event.kind === 'request' && event.recipient?.role !== 'member' && external(event));
const isResult = (event: HistoryEvent) => !event.fromChild && event.author?.kind === 'owner' &&
  (event.kind === 'report' || event.kind === 'review' || event.kind === 'question' && event.askedTo === 'user');

/** What the jobs of a turn's work say themselves. A question to or from a child, its failure and its answers are not theirs, nor is what a person asked a member. */
const toldAsJob = (event: HistoryEvent) => event.kind === 'request' && event.recipient?.role === 'member' && event.author?.kind !== 'human' || !!event.runId && event.fromChild && (event.kind === 'report' || event.kind === 'review' && !event.open);

/** The Run a record is of: its writer, or the one whose end it is. */
const runOf = (event: HistoryEvent) => event.runId ?? (event.kind === 'run_end' || event.kind === 'error' && event.state === null ? event.id as RunId : undefined);

/** The first instruction for an unanswered task stays together with the later instructions it received before replying. */
type Causes = Pick<TurnCauses, 'requests' | 'runs' | 'creator' | 'requestOf' | 'givenTo'>;
export function historyTurnBoundaries(events: readonly HistoryEvent[], causes?: Causes) {
  return finishRecords(turnBoundarySteps(events, causes));
}

export function* turnBoundarySteps(events: readonly HistoryEvent[], causes?: Causes) {
  /** The words said here that a record passed on to a Task: only these open or join a turn. */
  const passed = new Set(events.flatMap(event => isRequestOrAnswer(event) && event.message ? [event.message] : []));
  const boundaries: Boundary[] = [];
  const parts = new Map<HistoryEvent, EventTurn>();
  const messages = new Map<string, Boundary>();
  const questions = new Map<string, Boundary>();
  const questionTurn = (task: string, question: string | null | undefined) =>
    question ? questions.get(`${task}:${question}`) : undefined;
  const requests = new Map<string, Boundary>();
  /** The requests and answers the Task was given, oldest first. */
  const given: { at: number; turn: Boundary }[] = [];
  /** Your answers to this Task's questions, by the question: the turn each opened or joined. */
  const answered = new Map<string, Boundary>();
  /** Every table that names a turn by its own key: a turn that joins another leaves none naming it (absorb). */
  const tables = [messages, questions, requests, answered];
  /** The words said here a record passes on. */
  const wordsOf = (event: HistoryEvent) => event.message ? messages.get(event.message) : undefined;
  /**
   * Where an ask stands besides a turn of its own: under the words it passes on, or, for a request that follows up
   * an answer while that answer's turn is still the latest, with that answer. Never with the question it answers: an
   * answer is a new ask, and the work it starts is its own turn's; a reply that comes after another turn has opened is one too.
   */
  const followed = (event: HistoryEvent) => {
    const turn = event.kind === 'request' && event.answers ? answered.get(`${event.taskId}:${event.answers}`) : undefined;
    return turn && turn === boundaries.at(-1) ? turn : undefined;
  };
  const referenced = (event: HistoryEvent) => wordsOf(event) ?? followed(event);
  const atTime = (at: string): Boundary | undefined => {
    const time = Date.parse(at);
    let low = 0, high = boundaries.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (Date.parse(boundaries[mid]!.from) <= time) low = mid + 1;
      else high = mid;
    }
    return boundaries[Math.max(0, low - 1)];
  };
  const lastAt = (time: number): Boundary | undefined => {
    let low = 0, high = given.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (given[mid]!.at <= time) low = mid + 1;
      else high = mid;
    }
    return given[low - 1]?.turn;
  };
  /** The turn the Task's own owner is in: the newest of what its Run was given, an answer that came back as a return included. */
  const ownerAt = (run: RunId, at?: string): Assignment | undefined => {
    let newest: Assignment | undefined;
    for (const each of causes?.givenTo(run, at) ?? []) {
      const turn = each.request === null ? lastAt(Date.parse(each.at)) : requests.get(each.request);
      if (turn && (!newest || turn.order > newest.turn.order ||
        turn === newest.turn && newest.link === 'return' && each.request !== null))
        newest = { turn, link: each.request === null ? 'return' : 'request' };
    }
    return newest;
  };
  /** Up the requests, each to the Run that sent it, until one of them is asked here; else when the first of them was made. */
  const turnOf = (request: string | undefined, run: RunId | undefined, at?: string): Assignment | undefined => {
    const seen = new Set<string>();
    let key = request, sender = run, time = at;
    for (;;) {
      if (!key && sender) {
        const own = ownerAt(sender, time);
        if (own) return seen.size && own.link !== 'return' ? { ...own, link: 'caller' } : own;
        key = causes?.requestOf(sender, time);
      }
      const held = key ? causes?.requests.get(key) : undefined;
      const own = (key ? requests.get(key) : undefined) ?? (held && questionTurn(held.taskId, held.answersQuestion));
      if (own) return { turn: own, link: seen.size ? 'caller' : 'request' };
      const first = (key ? causes?.creator.get(key) : undefined) ?? (sender ? causes?.runs.get(sender) : undefined);
      time = held?.submittedAt ?? first?.created_at ?? time;
      const from: RunId | undefined = first?.caller?.run;
      if (!from || seen.has(from) || !causes?.runs.has(from)) {
        const turn = time === undefined ? undefined : atTime(time);
        return turn && { turn, link: 'time' };
      }
      seen.add(from);
      sender = from;
      key = undefined;
    }
  };
  const open = (event: HistoryEvent, beforeFirstAsk: boolean): Boundary => {
    const boundary: Boundary = { key: event.id, from: event.at, start: { key: historyEventKey(event), cursor: historyCursor(event) },
      beforeFirstAsk, asks: [], result: null, order: boundaries.length };
    boundaries.push(boundary);
    return boundary;
  };
  /** What a turn ended with: the newest of it; an earlier answer of the Task's is no longer what it ended with. */
  const settle = (turn: Boundary, result: HistoryEvent) => {
    const earlier = turn.result;
    if (earlier) parts.set(earlier, { key: turn.key, part: earlier.open ? 'notice' : 'work' });
    turn.result = result;
    if (result.open && (result.kind === 'review' || result.kind === 'question' && result.askedTo === 'user')) turn.waiting = result;
  };
  /**
   * A turn lasts as long as the Task's own work for it goes on. A turn opened since (on a hold, a resume, or another
   * ask) was asked while this one went on: it joins this one, so no record of this turn stands after a newer turn's start.
   */
  const absorb = (turn: Boundary) => {
    const later = boundaries.splice(turn.order + 1);
    if (!later.length) return;
    const absorbed = new Set(later), keys = new Set(later.map(each => each.key));
    for (const each of later) {
      turn.asks.push(...each.asks);
      if (each.result) settle(turn, each.result);
      if (each.waiting && (!turn.waiting || Date.parse(each.waiting.at) >= Date.parse(turn.waiting.at))) turn.waiting = each.waiting;
    }
    turn.asks.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    turn.beforeFirstAsk &&= !turn.asks.length;
    for (const table of tables) for (const [key, each] of table) if (absorbed.has(each)) table.set(key, turn);
    for (const each of given) if (absorbed.has(each.turn)) each.turn = turn;
    for (const [event, part] of parts) if (keys.has(part.key)) parts.set(event, { ...part, key: turn.key });
  };
  // Within a timestamp, register the cause before a record that points to it.
  const precedence = (event: HistoryEvent) => event.kind === 'dialogue' ? 0 :
    event.kind === 'request' && !event.answers ? 1 : event.kind === 'question' ? 2 :
      event.kind === 'answer' ? 3 : event.kind === 'request' ? 4 : 5;
  function* chronological() {
    let end = events.length;
    while (end) {
      let start = end - 1;
      while (start > 0 && events[start - 1]!.at === events[end - 1]!.at) start--;
      if (end - start === 1) yield events[start]!;
      else yield* events.slice(start, end).reverse().sort((a, b) => precedence(a) - precedence(b));
      end = start;
    }
  }
  /** Something was answered since the last ask, whichever turn it stands in: the next ask opens its own. */
  let replied = false;
  for (const event of chronological()) {
    yield;
    let turn = boundaries.at(-1);
    let part: EventTurn['part'];
    if (isAsk(event, passed)) {
      const linked = referenced(event);
      if (linked) turn = linked;
      else if (!turn || turn.beforeFirstAsk || turn.result || replied || event.kind === 'answer') turn = open(event, false);
      part = linked && event.kind === 'request' ? 'covered' : 'ask';
      replied = false;
      turn.asks.push(event);
      if (event.kind !== 'dialogue') given.push({ at: Date.parse(event.at), turn });
      if (event.message && !messages.has(event.message)) messages.set(event.message, turn);
      if (event.kind === 'dialogue') messages.set(event.id, turn);
      if (event.kind === 'answer' && event.answers) answered.set(`${event.taskId}:${event.answers}`, turn);
    } else if (event.fromChild && isRequestOrAnswer(event) && wordsOf(event)) {
      // What the Coordinator passed on to a child of words said here is covered by those words, as what it passed on here is.
      turn = wordsOf(event)!;
      part = 'covered';
    } else {
      const run = runOf(event);
      // A failed Run's end is its whole work's; a record is of what its Run was working on when it was written.
      if (isRequestOrAnswer(event)) {
        turn = questionTurn(event.taskId, event.answers) ??
          (event.kind === 'request' ? turnOf(event.id, undefined, event.at)?.turn : undefined) ?? turn;
      }
      else if (run) turn = turnOf(undefined, run, run === event.id ? undefined : event.at)?.turn ?? turn;
      if (!turn) {
        // Until work starts, incidental records stand on their own in History.
        if (!run && !isRequestOrAnswer(event) &&
          event.author?.kind !== 'owner' && event.author?.kind !== 'member') continue;
        turn = open(event, true);
      }
      // What a child says goes on in its own History; here it keeps a turn open no longer.
      if (!event.fromChild) absorb(turn);
      // A member's Run ending belongs with its work; one that waits for a decision still says so itself.
      if ((event.kind === 'error' || event.kind === 'run_end') && event.author?.kind === 'member') part = 'work';
      // A child's urgent report is for this Task's owner to read: the work between.
      else if (notices.has(event.kind) && !(event.fromChild && event.kind === 'urgent')) part = 'notice';
      else if (isResult(event) || !event.fromChild &&
        (event.kind === 'review' && event.open || event.kind === 'question' && event.open && event.askedTo === 'user')) {
        settle(turn, event);
        replied = true;
        part = 'result';
      } else if (!event.fromChild && (external(event) && (event.kind === 'confirm' || event.kind === 'report') ||
        (event.kind === 'comment' || event.kind === 'request' || event.kind === 'dialogue') && event.author?.kind === 'human')) part = 'after';
      else part = 'work';
    }
    if (event.kind === 'question') questions.set(`${event.taskId}:${event.id}`, turn);
    if (event.kind === 'request') requests.set(event.id, turn);
    if (part === 'work' && toldAsJob(event)) part = 'told';
    parts.set(event, { key: turn.key, part });
  }
  // An execution can survive without any visible event (for example, a continuation whose request is not shown).
  if (!boundaries.length && causes) {
    let first: { id: string; at: string } | undefined;
    for (const run of causes.runs.values())
      if (run.state !== 'joined' && (!first || Date.parse(run.created_at) < Date.parse(first.at)))
        first = { id: run.id, at: run.created_at };
    if (first) boundaries.push({ key: first.id, from: first.at, beforeFirstAsk: true, asks: [], result: null, order: 0 });
  }
  return { boundaries, parts, turnOf,
    /** The turn of what a Run wrote (by a time) or did (in the end). */
    ofRun: (run: RunId, at?: string) => turnOf(undefined, run, at)?.turn.key,
    atTime: (at: string) => atTime(at)?.key,
    /** The turn a record was written in: by the Run written at that time, else by its time. */
    recordTurn: (run: RunId | undefined, at: string) =>
      (run ? turnOf(undefined, run, at)?.turn : undefined) ?? atTime(at) };
}
export type HistoryTurnBoundaries = ReturnType<typeof historyTurnBoundaries>;
