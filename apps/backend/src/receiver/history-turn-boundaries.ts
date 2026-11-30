import type { EventTurn } from '@alpacawork/contract';
import type { RunId } from '@alpacawork/contract';
import type { TurnCauses } from './history-turn-causes.js';
import type { HistoryEvent } from './task-reads.js';

export type Boundary = {
  key: string;
  from: string;
  beforeFirstAsk: boolean;
  asks: HistoryEvent[];
  result: HistoryEvent | null;
  /** Its place among the turns. */
  order: number;
};

const notices = new Set<HistoryEvent['kind']>(['error', 'run_end', 'urgent', 'changed', 'expired', 'withdrawn']);
const external = (event: HistoryEvent) => event.author?.kind === 'human' || event.author?.kind === 'main' || event.author?.kind === 'parent';
const isAsk = (event: HistoryEvent) => !event.fromChild && (event.kind === 'dialogue' ||
  event.kind === 'answer' && external(event) ||
  event.kind === 'request' && event.recipient?.role !== 'member' && external(event));
const isResult = (event: HistoryEvent) => !event.fromChild && event.author?.kind === 'owner' &&
  (event.kind === 'report' || event.kind === 'review' || event.kind === 'question' && event.askedTo === 'user');

/** What the jobs of a turn's work say themselves. A question to or from a child, its failure and its answers are not theirs, nor is what a person asked a member. */
const toldAsJob = (event: HistoryEvent) => event.kind === 'request' && event.recipient?.role === 'member' && event.author?.kind !== 'human' || !!event.runId && event.fromChild && (event.kind === 'report' || event.kind === 'review' && !event.open);

/** The Run a record is of: its writer, or the one whose end it is. */
const runOf = (event: HistoryEvent) => event.runId ?? (event.kind === 'run_end' || event.kind === 'error' && event.state === null ? event.id as RunId : undefined);

/** The first instruction for an unanswered task stays together with the later instructions it received before replying. */
export function historyTurnBoundaries(events: readonly HistoryEvent[], causes?: Pick<TurnCauses, 'requests' | 'runs' | 'creator' | 'joinedOf' | 'requestOf' | 'goesOn'>) {
  const boundaries: Boundary[] = [];
  const parts = new Map<HistoryEvent, EventTurn>();
  const messages = new Map<string, Boundary>();
  const answers = new Map<string, Boundary>();
  const requests = new Map<string, Boundary>();
  /** The requests and answers the Task was given, oldest first. */
  const given: { at: number; turn: Boundary }[] = [];
  const referenced = (event: HistoryEvent) => (event.message ? messages.get(event.message) : undefined) ??
    (event.kind === 'request' && event.answers ? answers.get(event.answers) : undefined);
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
    let at = given.length - 1;
    while (at >= 0 && given[at]!.at > time) at--;
    return given[at]?.turn;
  };
  /** The turn of the Task's own owner going on: what the Task was last given when it started, or what it took in since. */
  const goingOn = (run: RunId, at?: string): Boundary | undefined => {
    if (!causes?.goesOn(run)) return undefined;
    const began = Date.parse(causes.runs.get(run)!.created_at), joined = causes.joinedOf(run, at);
    const last = lastAt(began), since = joined ? requests.get(joined) : undefined;
    return since && (!last || since.order > last.order) ? since : last;
  };
  /** Up the requests, each to the Run that sent it, until one of them is asked here; else when the first of them was made. */
  const turnOf = (request: string | undefined, run: RunId | undefined, at?: string): Boundary | undefined => {
    const seen = new Set<string>();
    let key = request, sender = run, time = at;
    for (;;) {
      if (!key && sender) {
        const going = goingOn(sender, time);
        if (going) return going;
        key = causes?.requestOf(sender, time);
      }
      const held = key ? causes?.requests.get(key) : undefined, own = key ? requests.get(key) : undefined;
      if (own) return own;
      const first = (key ? causes?.creator.get(key) : undefined) ?? (sender ? causes?.runs.get(sender) : undefined);
      time = held?.submittedAt ?? first?.created_at ?? time;
      const from: RunId | undefined = first?.caller?.run;
      if (!from || seen.has(from) || !causes?.runs.has(from)) return time === undefined ? undefined : atTime(time);
      seen.add(from);
      sender = from;
      key = undefined;
    }
  };
  const open = (event: HistoryEvent, beforeFirstAsk: boolean): Boundary => {
    const boundary = { key: event.id, from: event.at, beforeFirstAsk, asks: [], result: null, order: boundaries.length };
    boundaries.push(boundary);
    return boundary;
  };
  // In one timestamp bucket, put the original words and answer before the requests they can be linked to.
  const precedence = (event: HistoryEvent) => event.kind === 'dialogue' ? 0 : event.kind === 'answer' ? 1 : event.kind === 'request' ? 2 : 3;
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
    let turn = boundaries.at(-1);
    let part: EventTurn['part'];
    if (isAsk(event)) {
      const linked = referenced(event);
      if (linked) turn = linked;
      else if (!turn || turn.beforeFirstAsk || turn.result || replied || event.kind === 'answer' ||
        turn.asks.every(ask => ask.kind === 'dialogue') &&
        (event.kind === 'dialogue' || turn.asks.some(ask => ask.summary.trim()))) turn = open(event, false);
      part = linked && event.kind === 'request' ? 'covered' : 'ask';
      replied = false;
      turn.asks.push(event);
      if (event.kind === 'request') requests.set(event.id, turn);
      if (event.kind !== 'dialogue') given.push({ at: Date.parse(event.at), turn });
      if (event.message) messages.set(event.message, turn);
      if (event.kind === 'dialogue') messages.set(event.id, turn);
      if (event.kind === 'answer' && event.answers) answers.set(event.answers, turn);
      // The dialogue's response lives on the same projected event as the user's words.
      if (event.kind === 'dialogue' && event.summary.trim()) turn.result = event;
      if (linked && turn.result?.kind === 'dialogue' && event.kind === 'request') turn.result = null;
    } else {
      const run = runOf(event);
      // A failed Run's end is its whole work's; a record is of what its Run was working on when it was written.
      if (event.kind === 'request') turn = turnOf(event.id, undefined, event.at) ?? turn;
      else if (run) turn = turnOf(undefined, run, run === event.id ? undefined : event.at) ?? turn;
      turn ??= open(event, true);
      // A member's Run that failed is told by the work it was doing; one that waits for a decision still says so itself.
      if (event.kind === 'error' && event.author?.kind === 'member') part = 'work';
      // A child's urgent report is for this Task's owner to read: the work between.
      else if (notices.has(event.kind) && !(event.fromChild && event.kind === 'urgent')) part = 'notice';
      else if (isResult(event) || !event.fromChild &&
        (event.kind === 'review' && event.open || event.kind === 'question' && event.open && event.askedTo === 'user')) {
        if (turn.result && turn.result.kind !== 'dialogue') {
          const earlier = turn.result;
          parts.set(earlier, { key: turn.key, part: earlier.open ? 'notice' : 'work' });
        }
        turn.result = event;
        replied = true;
        part = 'result';
      } else if (!event.fromChild && (external(event) && (event.kind === 'confirm' || event.kind === 'report') || (event.kind === 'comment' || event.kind === 'request') && event.author?.kind === 'human')) part = 'after';
      else part = 'work';
    }
    if (part === 'work' && toldAsJob(event)) part = 'told';
    parts.set(event, { key: turn.key, part });
  }
  return { boundaries, parts,
    /** The turn of the work a request started, and of what a Run wrote (by a time) or did (in the end). */
    ofRequest: (request: string, run?: RunId) => turnOf(request, run)?.key,
    ofRun: (run: RunId, at?: string) => turnOf(undefined, run, at)?.key,
    atTime: (at: string) => atTime(at)?.key };
}
export type HistoryTurnBoundaries = ReturnType<typeof historyTurnBoundaries>;
