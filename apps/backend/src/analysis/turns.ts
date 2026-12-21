import { eventOf, isSeatContinuation, type RunContribution, type RunId } from '@alpacawork/contract';
import { compareRunIds, type CoordinatorRunRecord, type DeepReadonly } from '@alpacawork/contract/run';
import type { AnalysisTurnLink } from '@alpacawork/contract/analysis';
import type { TaskActor, TaskLog } from '@alpacawork/raw';
import type { StoredRequestFacts, StoredReturn } from '@alpacawork/runs';
import { decisionEntries, indexVerdicts, type Decision, type VerdictSubject } from '../control/recorded-verdicts.js';
import type { MessageRow, RecordsReader, ScreenMessage, TaskBundle } from '../receiver/projection-contract.js';
import type { TurnRun } from '../receiver/history-turn-records.js';
import { turnLaunch } from '../receiver/history-turn-work.js';
import { modelRun, type ModelRun } from './rules.js';

export type Origin = { id: string; at: string; kind: 'message' | 'request' | 'answer'; text: string | null };
type Link = { origins: readonly string[]; basis: AnalysisTurnLink; incomplete: boolean };
type Reply = { task: string; at: string; id: string; run: RunId; kind: 'message' | 'report' | 'review' | 'question'; text: string };
export type Turn = {
  origin: Origin; tasks: Set<string>; direct: Set<string>; requests: TurnRequest[];
  runs: LinkedRun[]; replies: Reply[]; notes: { task: string; trigger?: string; placed?: string }[];
  decisions: Map<string, TurnDecision & { task: string; run: RunId; attribution: ReturnType<typeof attribution> }>;
};
type TurnRunFacts = ModelRun & Pick<TurnRun, 'id' | 'task' | 'role' | 'requestId' | 'state' | 'created_at' | 'started_at' | 'ended_at' | 'into' | 'supersededBy'> & {
  caller?: RunId; usage: RunContribution | null; includesEarlier: boolean;
};
type TurnAuthor = { kind: 'main'; message?: string; quote?: string } | { kind: Exclude<TaskActor['kind'], 'main'> };
type TurnRequest = Pick<StoredRequestFacts, 'id' | 'taskId' | 'purpose' | 'submittedAt' | 'answersQuestion'> & {
  author: TurnAuthor;
  placed?: NonNullable<StoredRequestFacts['reason']>['placed'];
};
type TurnLog = Pick<TaskLog, 'id' | 'at' | 'kind' | 'runId'> & {
  message?: string; direct?: boolean; answer?: string | null; reply?: Pick<Reply, 'kind' | 'text'>;
  trigger?: string; placed?: string;
};
type TurnDecision = Pick<Decision, 'taken'> & {
  fact: VerdictSubject & Pick<Decision['fact'], 'id'>;
  entry: Pick<Decision['entry'], 'at'>; answer?: Pick<NonNullable<Decision['answer']>, 'run' | 'askedAt'>;
};
type TurnReturn = Pick<StoredReturn, 'id' | 'outcome' | 'requestId' | 'causeLogId' | 'boundaryRunId'> & { receivedBy: string[] };
export type LinkedRun = { run: TurnRunFacts; link: Link };
const unknown: Link = { origins: [], basis: 'unknown', incomplete: true };
const only = (id: string): Link => ({ origins: [id], basis: 'request', incomplete: false });
const isMessage = (actor: TurnAuthor) => actor.kind === 'main' ? actor.message : undefined;
const isDirect = (actor: TurnAuthor) => actor.kind === 'human' || actor.kind === 'main' && actor.quote !== undefined;

function runFacts(run: TurnRun): TurnRunFacts {
  const { id, task, role, requestId, state, created_at, started_at, ended_at, into, supersededBy } = run;
  const usage = turnLaunch(run), includesEarlier = run.usage?.includesEarlier ?? false;
  return { ...modelRun(run), id, task, role, requestId, state, created_at, started_at, ended_at, into, supersededBy,
    caller: run.caller?.run, usage: usage && includesEarlier ? { ...usage, tokens: null } : usage, includesEarlier };
}

function logFacts(log: TaskLog, answers: TaskBundle['answerTexts']): TurnLog {
  const { id, at, kind, runId, title, description, actor, reason } = log;
  const event = eventOf(log);
  const reply = event === 'report' || event === 'review' ? event :
    kind === 'asked' && log.askedTo === null ? 'question' : null;
  const message = isMessage(actor), trigger = reason?.trigger?.code, placed = reason?.placed?.code;
  return { id, at, kind, ...(runId && { runId }), ...(message && { message }),
    ...(kind === 'answered' && { direct: isDirect(actor), answer: answers[id] ?? null }),
    ...(reply && { reply: { kind: reply, text: title || description || '' } }), ...(trigger && { trigger }), ...(placed && { placed }) };
}

/** Keep only the pieces used by attribution and the analysis answers. No bundle or history array is held. */
export function turnMaterial(bundle: Pick<TaskBundle, 'task' | 'runs' | 'requests' | 'returns' | 'dialogues' | 'answerTexts'>) {
  return {
    task: bundle.task.id,
    runs: bundle.runs.map(runFacts),
    requests: bundle.requests.filter(row => row.deliveryState !== 'aborted').map(
      ({ id, taskId, purpose, author, submittedAt, answersQuestion, reason }): TurnRequest =>
        ({ id, taskId, purpose, submittedAt, answersQuestion, placed: reason?.placed,
          author: author.kind === 'main' ? { kind: author.kind, message: author.message, quote: author.quote } : { kind: author.kind } })),
    logs: bundle.task.meta.log.map(log => logFacts(log, bundle.answerTexts)),
    decisions: decisionEntries(bundle.task.meta.log).map(({ fact: { id, at, actorTask, origin, source, subjectLog, subjectRun, subjectRequest },
      taken, entry, answer }): TurnDecision =>
      ({ fact: { id, at, actorTask, origin, source, subjectLog, subjectRun, subjectRequest }, taken, entry: { at: entry.at }, answer: answer && { run: answer.run, askedAt: answer.askedAt } })),
    dialogues: bundle.dialogues.map(({ messageId, at, words, answer }) => ({ messageId, at, words, answer })),
    returns: bundle.returns.map(({ id, outcome, requestId, causeLogId, boundaryRunId, deliveries }): TurnReturn =>
      ({ id, outcome, requestId, causeLogId, boundaryRunId, receivedBy: deliveries.flatMap(
        item => item.receivedAt || item.consumedAt ? [item.wakeRequestId] : []) })),
  };
}
export type TurnMaterial = ReturnType<typeof turnMaterial>;

/** Pure list of IDs defined by one Task's material (Runs, Requests, and log entries). */
export function turnDefines(material: TurnMaterial): readonly string[] {
  const ids = new Set<string>();
  for (const run of material.runs) ids.add(run.id);
  for (const request of material.requests) ids.add(request.id);
  for (const log of material.logs) ids.add(log.id);
  return [...ids];
}

/** Pure list of cross-unit IDs linked by one Task's material (excluding own defines and message citations). */
export function turnLinks(material: TurnMaterial, ownDefines: ReadonlySet<string>): readonly string[] {
  const ids = new Set<string>();
  const add = (id: string | null | undefined) => {
    if (id && !ownDefines.has(id)) ids.add(id);
  };
  for (const run of material.runs) {
    add(run.requestId);
    add(run.caller);
    add(run.into);
  }
  for (const log of material.logs) {
    add(log.runId);
  }
  for (const row of material.returns) {
    add(row.requestId);
    add(row.causeLogId);
    add(row.boundaryRunId);
    for (const wake of row.receivedBy) add(wake);
  }
  for (const decision of material.decisions) {
    add(decision.fact.subjectRun);
    add(decision.fact.subjectRequest);
  }
  return [...ids];
}

/** Cross-unit link targets for one Run (`requestId`, `into`, and `caller`). */
export function runLinks(run: Pick<TurnRun, 'requestId' | 'into' | 'caller'>): readonly string[] {
  const ids: string[] = [run.requestId];
  if (run.into && run.into !== run.requestId) ids.push(run.into);
  const caller = run.caller?.run;
  if (caller && caller !== run.requestId && caller !== run.into) ids.push(caller);
  return ids;
}

/** Pure list of screen message IDs directly linked by one Task's material (expansion seeds). */
export function turnMessages(material: TurnMaterial): readonly string[] {
  const ids = new Set<string>();
  for (const request of material.requests) {
    const message = isMessage(request.author);
    if (message) ids.add(message);
  }
  for (const log of material.logs) {
    if (log.kind === 'answered' && log.message) ids.add(log.message);
  }
  for (const dialogue of material.dialogues) ids.add(dialogue.messageId);
  return [...ids];
}

export type TurnUnit = {
  readonly materials: readonly TurnMaterial[];
  readonly runs: readonly DeepReadonly<CoordinatorRunRecord>[];
};

export type MessageFacts = {
  origin(id: string): Origin | undefined;
  referenced(id: string): boolean;
  visible(id: string): boolean;
  replyRun(id: string): DeepReadonly<CoordinatorRunRecord> | undefined;
};

export type MessageView = MessageFacts & {
  readonly trials: readonly DeepReadonly<CoordinatorRunRecord>[];
};

export type RecordedMessageFact =
  | { readonly kind: 'origin'; readonly id: string; readonly value: Origin | undefined }
  | { readonly kind: 'referenced'; readonly id: string; readonly value: boolean }
  | { readonly kind: 'visible'; readonly id: string; readonly value: boolean }
  | { readonly kind: 'replyRun'; readonly id: string; readonly value: DeepReadonly<CoordinatorRunRecord> | undefined };

type SharedOriginPair = { shown?: Origin; hidden?: Origin };
const screenOrigins = new WeakMap<ScreenMessage, SharedOriginPair>();

function sharedScreenOrigin(id: string, screen: ScreenMessage, showText: boolean): Origin {
  let pair = screenOrigins.get(screen);
  if (!pair) {
    pair = {};
    screenOrigins.set(screen, pair);
  }
  const key = showText ? 'shown' : 'hidden';
  let origin = pair[key];
  if (!origin) {
    origin = Object.freeze({ id, at: screen.at, kind: 'message' as const, text: showText ? screen.text : null });
    pair[key] = origin;
  }
  return origin;
}

/**
 * Single Owner constructing one scope's per-read message view from cached `MessageRow` records.
 * Expands `referencedMessages` along `row.next` cooperatively (yielding after each completed row fetch),
 * collects coordinator trials, evaluates scope visibility lazily, and shares immutable `Origin` objects
 * per `(ScreenMessage, showText)` so unchanged origins preserve identity.
 */
export function* messageView(
  records: Pick<RecordsReader, 'messageRow' | 'projectOf'>,
  referencedMessages: ReadonlySet<string>,
  allows: (project: string) => boolean,
  rowOf: (id: string) => MessageRow = id => records.messageRow(id),
): Generator<void, MessageView, void> {
  const closure = new Map<string, MessageRow>();
  const trials: DeepReadonly<CoordinatorRunRecord>[] = [];
  const seenRuns = new Set<RunId>();
  const queue: string[] = [];
  for (const id of referencedMessages) {
    if (closure.has(id)) continue;
    closure.set(id, rowOf(id));
    queue.push(id);
    yield;
  }
  for (let i = 0; i < queue.length; i++) {
    const row = closure.get(queue[i]!)!;
    for (const trial of row.trials) {
      if (seenRuns.has(trial.id)) continue;
      seenRuns.add(trial.id);
      trials.push(trial);
    }
    for (const nextId of row.next) {
      if (closure.has(nextId)) continue;
      closure.set(nextId, rowOf(nextId));
      queue.push(nextId);
      yield;
    }
    yield;
  }

  const allowsProject = new Map<string, boolean>();
  const projectAllowed = (project: string): boolean => {
    let ok = allowsProject.get(project);
    if (ok === undefined) {
      ok = allows(project);
      allowsProject.set(project, ok);
    }
    return ok;
  };

  const visibility = new Map<string, boolean>();
  const visible = (id: string): boolean => {
    let shown = visibility.get(id);
    if (shown === undefined) {
      const row = closure.get(id) ?? rowOf(id);
      shown = true;
      for (const task of row.tasks) {
        if (!projectAllowed(records.projectOf(task))) { shown = false; break; }
      }
      visibility.set(id, shown);
    }
    return shown;
  };

  const origins = new Map<string, Origin | undefined>();
  const origin = (id: string): Origin | undefined => {
    if (origins.has(id)) return origins.get(id);
    const row = closure.get(id);
    if (!row?.screen) {
      origins.set(id, undefined);
      return undefined;
    }
    const value = sharedScreenOrigin(id, row.screen, referencedMessages.has(id) && visible(id));
    origins.set(id, value);
    return value;
  };

  const referenced = (id: string): boolean => referencedMessages.has(id);
  const replyRun = (id: string): DeepReadonly<CoordinatorRunRecord> | undefined =>
    (closure.get(id) ?? rowOf(id)).reply;

  return { trials, origin, referenced, visible, replyRun };
}

/** Wrap a `MessageFacts` lookup so one unit build records every message fact it read. */
export function recordMessageFacts(facts: MessageFacts): {
  readonly facts: MessageFacts;
  readonly recorded: RecordedMessageFact[];
} {
  const recorded: RecordedMessageFact[] = [];
  const seenOrigin = new Map<string, Origin | undefined>();
  const seenReferenced = new Map<string, boolean>();
  const seenVisible = new Map<string, boolean>();
  const seenReplyRun = new Map<string, DeepReadonly<CoordinatorRunRecord> | undefined>();
  return {
    recorded,
    facts: {
      origin(id) {
        if (seenOrigin.has(id)) return seenOrigin.get(id);
        const value = facts.origin(id);
        seenOrigin.set(id, value);
        recorded.push({ kind: 'origin', id, value });
        return value;
      },
      referenced(id) {
        const held = seenReferenced.get(id);
        if (held !== undefined) return held;
        const value = facts.referenced(id);
        seenReferenced.set(id, value);
        recorded.push({ kind: 'referenced', id, value });
        return value;
      },
      visible(id) {
        const held = seenVisible.get(id);
        if (held !== undefined) return held;
        const value = facts.visible(id);
        seenVisible.set(id, value);
        recorded.push({ kind: 'visible', id, value });
        return value;
      },
      replyRun(id) {
        if (seenReplyRun.has(id)) return seenReplyRun.get(id);
        const value = facts.replyRun(id);
        seenReplyRun.set(id, value);
        recorded.push({ kind: 'replyRun', id, value });
        return value;
      },
    },
  };
}

/** True when every recorded message fact still matches by object identity (for origins/runs) or value (for booleans). */
export function messageFactsUnchanged(recorded: readonly RecordedMessageFact[], facts: MessageFacts): boolean {
  for (const item of recorded) {
    switch (item.kind) {
      case 'origin': if (facts.origin(item.id) !== item.value) return false; break;
      case 'referenced': if (facts.referenced(item.id) !== item.value) return false; break;
      case 'visible': if (facts.visible(item.id) !== item.value) return false; break;
      case 'replyRun': if (facts.replyRun(item.id) !== item.value) return false; break;
    }
  }
  return true;
}

/** Single Owner merging partial message turns contributed by separate units into one complete turn. */
export function mergeTurns(parts: readonly Turn[]): Turn {
  if (parts.length === 1) return parts[0]!;
  const origin = parts[0]!.origin;
  const tasks = new Set<string>();
  const direct = new Set<string>();
  const requests: TurnRequest[] = [];
  const runs: LinkedRun[] = [];
  const replies: Reply[] = [];
  const notes: Turn['notes'] = [];
  const decisions: Turn['decisions'] = new Map();
  for (const part of parts) {
    for (const task of part.tasks) tasks.add(task);
    for (const task of part.direct) direct.add(task);
    for (const request of part.requests) requests.push(request);
    for (const run of part.runs) runs.push(run);
    for (const reply of part.replies) replies.push(reply);
    for (const note of part.notes) notes.push(note);
    for (const [id, decision] of part.decisions) decisions.set(id, decision);
  }
  return { origin, tasks, direct, requests, runs, replies, notes, decisions };
}

function combine(links: readonly Link[], basis: AnalysisTurnLink): Link {
  if (!links.length) return unknown;
  return { origins: [...new Set(links.flatMap(link => link.origins))].sort(), basis,
    incomplete: links.some(link => link.incomplete) };
}

export const attribution = (link: Link) =>
  link.origins.length > 1 ? 'merged' : link.incomplete ? 'unknown' : 'assigned';

/**
 * Canonical analysis attribution for one fragment unit. A Request, an input taken into a Run, or a delivered return
 * is an edge. Timestamps only limit which recorded receipts a Run could have seen when it wrote a record.
 * When adding any new lookup target here, update `turnDefines`, `turnLinks`, `runLinks`, `turnMessages`, and
 * `messageView` so unit partitioning stays closed over every non-message edge.
 */
export function* turnIndex(records: Pick<RecordsReader, 'requestBodies'>, unit: TurnUnit, facts: MessageFacts) {
  const requests = new Map<string, TurnRequest>(), logs = new Map<string, TurnLog>();
  const runs = new Map<RunId, TurnRunFacts>(), trials = new Map<string, TurnRunFacts[]>();
  const logTasks = new Map<string, string>();
  const returns = new Map<string, TurnReturn[]>(), closing = new Map<string, TurnReturn>();
  const feeds = new Map<RunId, TurnRunFacts[]>(), turns = new Map<string, Turn>();
  const addRun = (run: TurnRunFacts) => {
    if (runs.has(run.id)) return;
    runs.set(run.id, run);
    const list = trials.get(run.requestId) ?? [];
    list.push(run); trials.set(run.requestId, list);
  };
  const newTurn = (origin: Origin) => {
    let turn = turns.get(origin.id);
    if (!turn) {
      turn = { origin, direct: new Set(), tasks: new Set(), requests: [], runs: [], replies: [], notes: [], decisions: new Map() };
      turns.set(origin.id, turn);
    }
    return turn;
  };
  const turnFor = (id: string): Turn | undefined => {
    const existing = turns.get(id);
    if (existing) return existing;
    const origin = facts.origin(id);
    return origin ? newTurn(origin) : undefined;
  };
  const isOrigin = (id: string): boolean => turns.has(id) || facts.origin(id) !== undefined;

  for (const bundle of unit.materials) {
    const task = bundle.task;
    for (const run of bundle.runs) { addRun(run); yield; }
    for (const request of bundle.requests) {
      requests.set(request.id, request);
      const message = isMessage(request.author);
      if (message) turnFor(message)?.tasks.add(task);
      yield;
    }
    for (const log of bundle.logs) {
      logs.set(log.id, log); logTasks.set(log.id, task);
      if (log.kind === 'answered') {
        const message = log.message;
        if (message) turnFor(message)?.tasks.add(task);
        else if (log.direct) {
          const turn = newTurn({ id: log.id, at: log.at, kind: 'answer', text: log.answer ?? null });
          turn.direct.add(task); turn.tasks.add(task);
        }
      }
      yield;
    }
    for (const dialogue of bundle.dialogues) {
      turnFor(dialogue.messageId)?.tasks.add(task);
      yield;
    }
    for (const row of bundle.returns) {
      if (row.requestId) closing.set(row.requestId, row);
      for (const request of row.receivedBy) {
        const list = returns.get(request) ?? [];
        list.push(row); returns.set(request, list);
      }
      yield;
    }
  }
  for (const run of unit.runs) {
    addRun(runFacts(run));
    yield;
  }

  for (const list of trials.values()) list.sort(compareRunIds);
  for (const run of runs.values()) {
    if (run.state === 'joined' && run.into) {
      const list = feeds.get(run.into) ?? [];
      list.push(run); feeds.set(run.into, list);
    }
    yield;
  }
  // A person's own Request is its turn's words; a coordinator's quotes them.
  const said = records.requestBodies([...requests.values()].flatMap(request =>
    !isSeatContinuation(request.purpose) && request.author.kind === 'human' ? [request.id] : []));
  for (const request of requests.values()) {
    if (isSeatContinuation(request.purpose)) continue;
    const message = isMessage(request.author);
    const origin = message ? facts.origin(message) : isDirect(request.author)
      ? { id: request.id, at: request.submittedAt, kind: request.answersQuestion ? 'answer' as const : 'request' as const,
        text: request.author.kind === 'main' ? request.author.quote ?? null : said.get(request.id) ?? null }
      : undefined;
    if (origin) {
      const turn = newTurn(origin);
      turn.tasks.add(request.taskId); turn.direct.add(request.taskId);
    }
    yield;
  }

  type Node = { kind: 'request'; id: string } | { kind: 'run'; id: RunId; at?: string };
  type Edge = Node | Link;
  const traceRequest = (id: string): Node => ({ kind: 'request', id });
  const traceRun = (id: RunId, at?: string): Node => ({ kind: 'run', id, at });
  const keyOf = (node: Node) => node.kind === 'request'
    ? `request:${node.id}` : `run:${node.id}:${node.at ?? ''}`;

  const logEdge = (log: TurnLog): Edge => {
    const message = log.message;
    if (message) return facts.origin(message) !== undefined ? only(message) : unknown;
    if (log.kind === 'answered' && turns.has(log.id)) return only(log.id);
    return log.runId ? traceRun(log.runId, log.at) : unknown;
  };
  const returnEdge = (row: TurnReturn): Edge => {
    const log = row.causeLogId && logs.get(row.causeLogId);
    if (row.outcome === 'answer' && log) return logEdge(log);
    if (row.requestId) return traceRequest(row.requestId);
    if (log) return logEdge(log);
    return row.boundaryRunId ? traceRun(row.boundaryRunId) : unknown;
  };
  function edges(node: Node): { edges: Edge[]; basis?: AnalysisTurnLink } {
    if (node.kind === 'request') {
      const request = requests.get(node.id);
      if (request?.purpose === 'return_continuation')
        return { edges: (returns.get(node.id) ?? []).map(returnEdge), basis: 'return' };
      const message = request && isMessage(request.author);
      if (message) return { edges: [facts.origin(message) !== undefined ? only(message) : unknown] };
      if (isOrigin(node.id)) return { edges: [only(node.id)] };
      const caller = trials.get(node.id)?.[0]?.caller;
      return request && caller
        ? { edges: [traceRun(caller, request.submittedAt)], basis: 'caller' }
        : { edges: [unknown] };
    }
    const run = runs.get(node.id);
    if (!run) return { edges: [unknown] };
    const sources: Edge[] = [traceRequest(run.requestId)];
    for (const trial of trials.get(run.requestId) ?? []) {
      // A fallback's prompt contains the inputs taken by its earlier trials of the same Request.
      if (compareRunIds(trial, run) > 0) break;
      for (const input of feeds.get(trial.id) ?? []) {
        if (node.at === undefined || input.ended_at !== null && Date.parse(input.ended_at) <= Date.parse(node.at))
          sources.push(traceRequest(input.requestId));
        else if (input.ended_at === null) sources.push(unknown);
      }
    }
    return { edges: sources, basis: sources.length > 1 ? 'input' : undefined };
  }

  const resolved = new Map<string, Link>();
  /** Walk dependencies without a call stack proportional to the return chain. */
  function originOf(source: Edge): Link {
    if ('origins' in source) return source;
    const root = keyOf(source), cached = resolved.get(root);
    if (cached) return cached;
    const pending = [{ key: root, ...edges(source), links: [] as Link[] }], visiting = new Set([root]);
    while (pending.length) {
      const node = pending.at(-1)!;
      const next = node.edges[node.links.length];
      if (next === undefined) {
        const link = node.basis ? combine(node.links, node.basis) : node.links[0] ?? unknown;
        resolved.set(node.key, link);
        visiting.delete(node.key); pending.pop();
      } else if ('origins' in next) node.links.push(next);
      else {
        const key = keyOf(next), link = resolved.get(key);
        if (link || visiting.has(key)) node.links.push(link ?? unknown);
        else {
          visiting.add(key);
          pending.push({ key, ...edges(next), links: [] });
        }
      }
    }
    return resolved.get(root)!;
  }
  const fromRequest = (id: string) => originOf(traceRequest(id));
  const fromRun = (id: RunId, at?: string) => originOf(traceRun(id, at));
  const fromLog = (log: TurnLog) => originOf(logEdge(log));

  for (const request of requests.values()) {
    if (isSeatContinuation(request.purpose)) continue;
    for (const id of fromRequest(request.id).origins) {
      const turn = turnFor(id)!;
      if (turn.origin.kind === 'message' && !facts.referenced(id)) continue;
      turn.requests.push(request); turn.tasks.add(request.taskId);
    }
    yield;
  }
  const verdicts = indexVerdicts(unit.materials.flatMap(bundle => bundle.decisions), id => {
    const row = closing.get(id);
    return { resultRun: row?.boundaryRunId ?? (row?.causeLogId ? logs.get(row.causeLogId)?.runId : undefined),
      authorTask: requests.get(id)?.taskId };
  });
  const linked: LinkedRun[] = [];
  for (const run of runs.values()) {
    if (run.state === 'joined') continue;
    const link = fromRun(run.id), item = { run, link };
    linked.push(item);
    for (const id of link.origins) {
      const turn = turnFor(id)!;
      turn.runs.push(item);
      if (run.task !== null && (turn.origin.kind !== 'message' || facts.referenced(id))) turn.tasks.add(run.task);
    }
    if (run.task === null) continue;
    const task = run.task;
    for (const decision of [verdicts.of({ id: run.id, request: run.requestId, supersededBy: run.supersededBy }),
      ...verdicts.answers.get(run.id) ?? []]) {
      if (!decision) continue;
      const judged = fromRun(run.id, decision.answer?.askedAt);
      for (const id of judged.origins) turnFor(id)!.decisions.set(decision.fact.id,
        { ...decision, task, run: run.id, attribution: attribution(judged) });
    }
    yield;
  }
  for (const [id, log] of logs) {
    const task = logTasks.get(id)!;
    if (!log.reply && !log.trigger && !log.placed && log.kind !== 'answered') continue;
    const link = fromLog(log);
    for (const origin of link.origins) {
      const turn = turnFor(origin)!;
      if (log.kind === 'answered' && (log.direct || log.message)) {
        turn.direct.add(task); turn.tasks.add(task);
      }
      if (log.trigger || log.placed) turn.notes.push({ task, trigger: log.trigger, placed: log.placed });
      if (log.reply && log.runId && runs.get(log.runId)?.role === 'owner' && !link.incomplete) turn.replies.push({
        task, at: log.at, id, run: log.runId, ...log.reply,
      });
    }
    yield;
  }
  const screenReplies = new Set<string>();
  for (const bundle of unit.materials) for (const { messageId, answer } of bundle.dialogues) {
    const turn = turnFor(messageId), run = facts.replyRun(messageId);
    const key = JSON.stringify([messageId, bundle.task]);
    if (!turn || !run?.ended_at || answer === null || !facts.visible(messageId) || screenReplies.has(key)) continue;
    screenReplies.add(key);
    turn.replies.push({ task: bundle.task, at: run.ended_at, id: messageId, run: run.id, kind: 'message', text: answer });
    yield;
  }
  const visibleRuns: LinkedRun[] = [];
  const runsById = new Map<string, LinkedRun>();
  for (const entry of linked) {
    const { run, link } = entry;
    if (run.task === null && !link.origins.some(id => facts.referenced(id))) continue;
    visibleRuns.push(entry);
    runsById.set(run.id, entry);
    yield;
  }
  return { turns, runs: visibleRuns, runsById, returns };
}
export type TurnIndex = ReturnType<typeof turnIndex> extends Generator<unknown, infer Index, unknown> ? Index : never;
