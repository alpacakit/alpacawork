import type { EventTurn } from '@alpacawork/contract';
import type { HistoryEvent } from './task-reads.js';

export type Boundary = {
  key: string;
  from: string;
  beforeFirstAsk: boolean;
  asks: HistoryEvent[];
  result: HistoryEvent | null;
  lastWork: string | null;
};

const notices = new Set<HistoryEvent['kind']>(['error', 'run_end', 'urgent', 'changed', 'expired', 'withdrawn']);
const external = (event: HistoryEvent) => event.author?.kind === 'human' || event.author?.kind === 'main' || event.author?.kind === 'parent';
const isAsk = (event: HistoryEvent) => !event.fromChild && (event.kind === 'dialogue' ||
  event.kind === 'answer' && external(event) ||
  event.kind === 'request' && event.recipient?.role !== 'member' && external(event));
const isResult = (event: HistoryEvent) => !event.fromChild && event.author?.kind === 'owner' &&
  (event.kind === 'report' || event.kind === 'review' || event.kind === 'question' && event.askedTo === 'user');

/** What the jobs of a turn's work say themselves. A question to or from a child, its failure and its answers are not theirs. */
const toldAsJob = (event: HistoryEvent) => event.kind === 'conversation' || event.kind === 'request' && (event.fromChild || event.recipient?.role === 'member') ||
  event.fromChild && (event.kind === 'report' || event.kind === 'review' && !event.open);

/** The first instruction for an unanswered task stays together with the later instructions it received before replying. */
export function historyTurnBoundaries(events: readonly HistoryEvent[], requestOf: (run: string) => string | undefined = () => undefined) {
  const boundaries: Boundary[] = [];
  const parts = new Map<HistoryEvent, EventTurn>();
  const messages = new Map<string, Boundary>();
  const answers = new Map<string, Boundary>();
  const requests = new Map<string, Boundary>();
  const referenced = (event: HistoryEvent) => (event.message ? messages.get(event.message) : undefined) ??
    (event.kind === 'request' && event.answers ? answers.get(event.answers) : undefined);
  const open = (event: HistoryEvent, beforeFirstAsk: boolean): Boundary => {
    const boundary = { key: event.id, from: event.at, beforeFirstAsk, asks: [], result: null, lastWork: null };
    boundaries.push(boundary);
    return boundary;
  };
  const workAt = (turn: Boundary, at: string) => {
    if (turn.lastWork === null || Date.parse(turn.lastWork) < Date.parse(at)) turn.lastWork = at;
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
  for (const event of chronological()) {
    let turn = boundaries.at(-1);
    let part: EventTurn['part'];
    if (isAsk(event)) {
      const linked = referenced(event);
      if (linked) turn = linked;
      else if (!turn || turn.beforeFirstAsk || turn.result || event.kind === 'answer' ||
        turn.asks.every(ask => ask.kind === 'dialogue') &&
        (event.kind === 'dialogue' || turn.asks.some(ask => ask.summary.trim()))) turn = open(event, false);
      part = linked && event.kind === 'request' ? 'covered' : 'ask';
      turn.asks.push(event);
      if (event.kind === 'request') requests.set(event.id, turn);
      if (event.message) messages.set(event.message, turn);
      if (event.kind === 'dialogue') messages.set(event.id, turn);
      if (event.kind === 'answer' && event.answers) answers.set(event.answers, turn);
      // The dialogue's response lives on the same projected event as the user's words.
      if (event.kind === 'dialogue' && event.summary.trim()) turn.result = event;
      if (linked && turn.result?.kind === 'dialogue' && event.kind === 'request') turn.result = null;
    } else {
      const origin = event.runId ? requestOf(event.runId) : undefined;
      if (origin) turn = requests.get(origin) ?? turn;
      turn ??= open(event, true);
      // A member's Run that failed is told by the work it was doing; one that waits for a decision still says so itself.
      if (event.kind === 'error' && event.author?.kind === 'member') part = 'work';
      else if (notices.has(event.kind)) part = 'notice';
      else if (isResult(event) || !event.fromChild &&
        (event.kind === 'review' && event.open || event.kind === 'question' && event.open && event.askedTo === 'user')) {
        if (turn.result && turn.result.kind !== 'dialogue') {
          const earlier = turn.result;
          parts.set(earlier, { key: turn.key, part: earlier.open ? 'notice' : 'work' });
          if (!earlier.open) workAt(turn, earlier.at);
        }
        turn.result = event;
        part = 'result';
      } else if (!event.fromChild && external(event) && (event.kind === 'confirm' || event.kind === 'report')) part = 'after';
      else part = 'work';
    }
    if (part === 'work') workAt(turn, event.at);
    if (part === 'work' && toldAsJob(event)) part = 'told';
    parts.set(event, { key: turn.key, part });
  }
  return { boundaries, parts };
}
