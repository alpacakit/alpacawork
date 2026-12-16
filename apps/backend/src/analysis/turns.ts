import { eventOf, type RunContribution, type RunId } from '@alpacawork/contract';
import { compareRunIds } from '@alpacawork/contract/run';
import type { AnalysisTurnLink } from '@alpacawork/contract/analysis';
import type { TaskActor, TaskLog } from '@alpacawork/raw';
import type { StoredRequestFacts, StoredReturn } from '@alpacawork/runs';
import { decisionEntries, indexVerdicts, type Decision, type VerdictSubject } from '../control/recorded-verdicts.js';
import type { RecordsReader, TaskBundle } from '../receiver/projection-contract.js';
import type { TurnRun } from '../receiver/history-turn-records.js';
import { turnLaunch } from '../receiver/history-turn-work.js';
import { modelRun, type ModelRun } from './rules.js';

type Origin = { id: string; at: string; kind: 'message' | 'request' | 'answer'; text: string | null };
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

/** Pure list of IDs referenced by one Task's material during attribution. */
export function turnReferences(material: TurnMaterial): readonly string[] {
  const ids = new Set<string>();
  for (const run of material.runs) {
    ids.add(run.requestId);
    if (run.caller) ids.add(run.caller);
    if (run.into) ids.add(run.into);
  }
  for (const request of material.requests) {
    const message = isMessage(request.author);
    if (message) ids.add(message);
  }
  for (const log of material.logs) {
    if (log.message) ids.add(log.message);
    if (log.runId) ids.add(log.runId);
  }
  for (const row of material.returns) {
    if (row.requestId) ids.add(row.requestId);
    if (row.causeLogId) ids.add(row.causeLogId);
    if (row.boundaryRunId) ids.add(row.boundaryRunId);
    for (const wake of row.receivedBy) ids.add(wake);
  }
  for (const decision of material.decisions) {
    if (decision.fact.subjectRun) ids.add(decision.fact.subjectRun);
    if (decision.fact.subjectRequest) ids.add(decision.fact.subjectRequest);
    if (decision.fact.subjectLog) ids.add(decision.fact.subjectLog);
    if (decision.answer?.run) ids.add(decision.answer.run);
  }
  for (const dialogue of material.dialogues) ids.add(dialogue.messageId);
  return [...ids];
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

export type ScreenMessageTrial = {
  readonly message: string;
  readonly run: TurnRun;
  readonly linkedMessages: readonly string[];
};

/**
 * Single Owner of walking screen messages through coordinator execution trials, joined carriers
 * (`into` -> `coordinatorRequestOfRun`), and `joinedMessages`. Both `turnIndex` and cluster
 * partitioning use this expansion path so they stay closed over the exact same edges.
 */
export function* expandScreenMessages(
  records: RecordsReader,
  seeds: Iterable<string>,
  onMessage?: (id: string) => void,
): Generator<ScreenMessageTrial, void, void> {
  const screenTrials = (id: string) => {
    if (records.coordinatorTrials) return records.coordinatorTrials(id);
    const execution = records.coordinatorRun(id)?.execution;
    return execution ? [execution] : [];
  };
  const pending = [...seeds];
  const seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    onMessage?.(id);
    for (const run of screenTrials(id)) {
      const linkedMessages: string[] = [];
      if (run.state === 'joined' && run.into) {
        const carrier = records.coordinatorRequestOfRun?.(run.into);
        if (carrier) {
          linkedMessages.push(carrier);
          pending.push(carrier);
        }
      }
      for (const joined of records.joinedMessages(run.id)) {
        linkedMessages.push(joined);
        pending.push(joined);
      }
      yield { message: id, run, linkedMessages };
    }
  }
}

function combine(links: readonly Link[], basis: AnalysisTurnLink): Link {
  if (!links.length) return unknown;
  return { origins: [...new Set(links.flatMap(link => link.origins))].sort(), basis,
    incomplete: links.some(link => link.incomplete) };
}

export const attribution = (link: Link) =>
  link.origins.length > 1 ? 'merged' : link.incomplete ? 'unknown' : 'assigned';

/**
 * Canonical analysis attribution. A Request, an input taken into a Run, or a delivered return is an edge.
 * Timestamps only limit which recorded receipts a Run could have seen when it wrote a record.
 * When adding any new lookup target here, update `turnDefines`, `turnReferences`, `turnMessages`, and
 * `expandScreenMessages` so cluster partitioning stays closed over every lookup.
 */
export function* turnIndex(records: RecordsReader, materials: readonly TurnMaterial[], visibleMessage: (id: string) => boolean) {
  const requests = new Map<string, TurnRequest>(), logs = new Map<string, TurnLog>();
  const runs = new Map<RunId, TurnRunFacts>(), trials = new Map<string, TurnRunFacts[]>();
  const logTasks = new Map<string, string>();
  const returns = new Map<string, TurnReturn[]>(), closing = new Map<string, TurnReturn>();
  const feeds = new Map<RunId, TurnRunFacts[]>(), turns = new Map<string, Turn>();
  const messages = new Map<string, Origin>();
  const messageTasks = new Map<string, Set<string>>();
  const addRun = (run: TurnRunFacts) => {
    if (runs.has(run.id)) return;
    runs.set(run.id, run);
    const list = trials.get(run.requestId) ?? [];
    list.push(run); trials.set(run.requestId, list);
  };
  const addMessage = (id: string, task: string) => {
    const tasks = messageTasks.get(id) ?? new Set<string>();
    tasks.add(task); messageTasks.set(id, tasks);
  };
  const newTurn = (origin: Origin) => {
    let turn = turns.get(origin.id);
    if (!turn) {
      turn = { origin, direct: new Set(), tasks: new Set(), requests: [], runs: [], replies: [], notes: [], decisions: new Map() };
      turns.set(origin.id, turn);
    }
    return turn;
  };
  for (const bundle of materials) {
    const task = bundle.task;
    for (const run of bundle.runs) { addRun(run); yield; }
    for (const request of bundle.requests) {
      requests.set(request.id, request);
      const message = isMessage(request.author);
      if (message) addMessage(message, task);
      yield;
    }
    for (const log of bundle.logs) {
      logs.set(log.id, log); logTasks.set(log.id, task);
      if (log.kind === 'answered') {
        const message = log.message;
        if (message) addMessage(message, task);
        else if (log.direct) {
          const turn = newTurn({ id: log.id, at: log.at, kind: 'answer', text: log.answer ?? null });
          turn.direct.add(task); turn.tasks.add(task);
        }
      }
      yield;
    }
    for (const dialogue of bundle.dialogues) {
      addMessage(dialogue.messageId, task);
      // External quotations have no screen message row.
      const message = records.screenMessage?.(dialogue.messageId);
      if (message || !records.screenMessage) messages.set(dialogue.messageId, {
        id: dialogue.messageId, at: message?.at ?? dialogue.at, kind: 'message',
        text: visibleMessage(dialogue.messageId) ? message?.text ?? dialogue.words : null,
      });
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
  // Include every execution trial of linked screen messages. A taken, unlinked message can still make their Run shared.
  for (const { run } of expandScreenMessages(records, messageTasks.keys(), id => {
    const message = records.screenMessage?.(id);
    if (message) messages.set(id, { id, at: message.at, kind: 'message',
      text: messageTasks.has(id) && visibleMessage(id) ? message.text : null });
  })) {
    addRun(runFacts(run));
    yield;
  }
  for (const [id, message] of messages) {
    const turn = newTurn(message);
    for (const task of messageTasks.get(id) ?? []) turn.tasks.add(task);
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
    request.purpose !== 'return_continuation' && request.author.kind === 'human' ? [request.id] : []));
  for (const request of requests.values()) {
    if (request.purpose === 'return_continuation') continue;
    const message = isMessage(request.author);
    const origin = message ? messages.get(message) : isDirect(request.author)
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
    if (message) return messages.has(message) ? only(message) : unknown;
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
      if (message) return { edges: [messages.has(message) ? only(message) : unknown] };
      if (turns.has(node.id)) return { edges: [only(node.id)] };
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
    if (request.purpose === 'return_continuation') continue;
    for (const id of fromRequest(request.id).origins) {
      const turn = turns.get(id)!;
      if (turn.origin.kind === 'message' && !messageTasks.has(id)) continue;
      turn.requests.push(request); turn.tasks.add(request.taskId);
    }
    yield;
  }
  const verdicts = indexVerdicts(materials.flatMap(bundle => bundle.decisions), id => {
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
      const turn = turns.get(id)!;
      turn.runs.push(item);
      if (run.task !== null && (turn.origin.kind !== 'message' || messageTasks.has(id))) turn.tasks.add(run.task);
    }
    if (run.task === null) continue;
    const task = run.task;
    for (const decision of [verdicts.of({ id: run.id, request: run.requestId, supersededBy: run.supersededBy }),
      ...verdicts.answers.get(run.id) ?? []]) {
      if (!decision) continue;
      const judged = fromRun(run.id, decision.answer?.askedAt);
      for (const id of judged.origins) turns.get(id)!.decisions.set(decision.fact.id,
        { ...decision, task, run: run.id, attribution: attribution(judged) });
    }
    yield;
  }
  for (const [id, log] of logs) {
    const task = logTasks.get(id)!;
    if (!log.reply && !log.trigger && !log.placed && log.kind !== 'answered') continue;
    const link = fromLog(log);
    for (const origin of link.origins) {
      const turn = turns.get(origin)!;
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
  for (const bundle of materials) for (const { messageId, answer } of bundle.dialogues) {
    const turn = turns.get(messageId), run = records.coordinatorRun(messageId)?.execution;
    const key = JSON.stringify([messageId, bundle.task]);
    if (!turn || !run?.ended_at || answer === null || !visibleMessage(messageId) || screenReplies.has(key)) continue;
    screenReplies.add(key);
    turn.replies.push({ task: bundle.task, at: run.ended_at, id: messageId, run: run.id, kind: 'message', text: answer });
    yield;
  }
  return { turns, runs: linked.filter(({ run, link }) => run.task !== null || link.origins.some(id => messageTasks.has(id))), returns };
}
export type TurnIndex = ReturnType<typeof turnIndex> extends Generator<unknown, infer Index, unknown> ? Index : never;
