import { eventOf, type RunId } from '@alpacawork/contract';
import { compareRunIds } from '@alpacawork/contract/run';
import type { AnalysisTurnLink } from '@alpacawork/contract/analysis';
import type { TaskActor, TaskLog } from '@alpacawork/raw';
import type { StoredRequest, StoredReturn } from '@alpacawork/runs';
import { recordedVerdicts, type Decision } from '../control/recorded-verdicts.js';
import type { RecordsReader, TaskBundle } from '../receiver/projection-contract.js';
import type { TurnRun } from '../receiver/history-turn-records.js';

type Origin = { id: string; at: string; kind: 'message' | 'request' | 'answer'; text: string | null };
type Link = { origins: readonly string[]; basis: AnalysisTurnLink; incomplete: boolean; jobs: readonly string[]; jobsIncomplete: boolean };
type Reply = { task: string; at: string; id: string; run: RunId; kind: 'message' | 'report' | 'review' | 'question'; text: string };
export type Turn = {
  origin: Origin; tasks: Set<string>; direct: Set<string>; requests: StoredRequest[];
  runs: LinkedRun[]; replies: Reply[]; notes: { task: string; log: TaskLog }[]; decisions: Map<string, Decision & { task: string; run: RunId; attribution: ReturnType<typeof attribution> }>;
};
export type LinkedRun = { run: TurnRun; link: Link };
const unknown: Link = { origins: [], basis: 'unknown', incomplete: true, jobs: [], jobsIncomplete: true };
const only = (id: string): Link => ({ origins: [id], basis: 'request', incomplete: false, jobs: [id], jobsIncomplete: false });
const isMessage = (actor: TaskActor) => actor.kind === 'main' ? actor.message : undefined;
const isDirect = (actor: TaskActor) => actor.kind === 'human' || actor.kind === 'main' && actor.quote !== undefined;

function combine(links: readonly Link[], basis: AnalysisTurnLink): Link {
  if (!links.length) return unknown;
  return { origins: [...new Set(links.flatMap(link => link.origins))].sort(), basis,
    incomplete: links.some(link => link.incomplete), jobs: [...new Set(links.flatMap(link => link.jobs))],
    jobsIncomplete: links.some(link => link.jobsIncomplete) };
}

export const attribution = (link: Link) =>
  link.origins.length > 1 ? 'merged' : link.incomplete ? 'unknown' : 'assigned';

/**
 * Canonical analysis attribution. A Request, an input taken into a Run, or a delivered return is an edge.
 * Timestamps only limit which recorded receipts a Run could have seen when it wrote a record.
 */
export function* turnIndex(records: RecordsReader, bundles: readonly TaskBundle[], visibleMessage: (id: string) => boolean) {
  const requests = new Map<string, StoredRequest>(), logs = new Map<string, TaskLog>();
  const runs = new Map<RunId, TurnRun>(), trials = new Map<string, TurnRun[]>();
  const logTasks = new Map<string, string>();
  const returns = new Map<string, StoredReturn[]>(), closing = new Map<string, StoredReturn>();
  const feeds = new Map<RunId, TurnRun[]>(), turns = new Map<string, Turn>();
  const messages = new Map<string, Origin>();
  const messageTasks = new Map<string, Set<string>>();
  const addRun = (run: TurnRun) => {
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
  for (const bundle of bundles) {
    const task = bundle.task.id;
    for (const run of bundle.runs) { addRun(run); yield; }
    for (const request of bundle.requests) {
      if (request.deliveryState === 'aborted') continue;
      requests.set(request.id, request);
      const message = isMessage(request.author);
      if (message) addMessage(message, task);
      yield;
    }
    for (const log of bundle.task.meta.log) {
      logs.set(log.id, log); logTasks.set(log.id, task);
      if (log.kind === 'answered') {
        const message = isMessage(log.actor);
        if (message) addMessage(message, task);
        else if (isDirect(log.actor)) {
          const turn = newTurn({ id: log.id, at: log.at, kind: 'answer', text: bundle.answerTexts[log.id] ?? null });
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
      for (const delivery of row.deliveries) {
        if (!delivery.receivedAt && !delivery.consumedAt) continue;
        const list = returns.get(delivery.wakeRequestId) ?? [];
        list.push(row); returns.set(delivery.wakeRequestId, list);
      }
      yield;
    }
  }
  // Include every execution trial of linked screen messages. A taken, unlinked message can still make their Run shared.
  const screenTrials = (id: string) => records.coordinatorTrials?.(id) ??
    (records.coordinatorRun(id)?.execution ? [records.coordinatorRun(id)!.execution!] : []);
  const pending = [...messageTasks.keys()];
  const seenMessages = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (seenMessages.has(id)) continue;
    seenMessages.add(id);
    const message = records.screenMessage?.(id);
    if (message) messages.set(id, { id, at: message.at, kind: 'message',
      text: messageTasks.has(id) && visibleMessage(id) ? message.text : null });
    for (const run of screenTrials(id)) {
      addRun(run);
      if (run.state === 'joined' && run.into) {
        const carrier = records.coordinatorRequestOfRun?.(run.into);
        if (carrier) pending.push(carrier);
      }
      for (const joined of records.joinedMessages(run.id)) pending.push(joined);
      yield;
    }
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
  for (const request of requests.values()) {
    if (request.purpose === 'return_continuation') continue;
    const message = isMessage(request.author);
    const origin = message ? messages.get(message) : isDirect(request.author)
      ? { id: request.id, at: request.submittedAt, kind: request.answersQuestion ? 'answer' as const : 'request' as const,
        text: request.author.kind === 'main' ? request.author.quote ?? null : request.body }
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

  const logEdge = (log: TaskLog): Edge => {
    const message = isMessage(log.actor);
    if (message) return messages.has(message) ? only(message) : unknown;
    if (log.kind === 'answered' && turns.has(log.id)) return only(log.id);
    return log.runId ? traceRun(log.runId, log.at) : unknown;
  };
  const returnEdge = (row: StoredReturn): Edge => {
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
      const caller = trials.get(node.id)?.[0]?.caller?.run;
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
    const pending = [{ key: root, node: source, ...edges(source), links: [] as Link[] }], visiting = new Set([root]);
    while (pending.length) {
      const node = pending.at(-1)!;
      const next = node.edges[node.links.length];
      if (next === undefined) {
        const link = node.basis ? combine(node.links, node.basis) : node.links[0] ?? unknown;
        const request = node.node.kind === 'request' ? requests.get(node.node.id) : undefined;
        resolved.set(node.key, request && request.purpose !== 'return_continuation'
          ? { ...link, jobs: [request.id], jobsIncomplete: false } : link);
        visiting.delete(node.key); pending.pop();
      } else if ('origins' in next) node.links.push(next);
      else {
        const key = keyOf(next), link = resolved.get(key);
        if (link || visiting.has(key)) node.links.push(link ?? unknown);
        else {
          visiting.add(key);
          pending.push({ key, node: next, ...edges(next), links: [] });
        }
      }
    }
    return resolved.get(root)!;
  }
  const fromRequest = (id: string) => originOf(traceRequest(id));
  const fromRun = (id: RunId, at?: string) => originOf(traceRun(id, at));
  const fromLog = (log: TaskLog) => originOf(logEdge(log));

  for (const request of requests.values()) {
    if (request.purpose === 'return_continuation') continue;
    for (const id of fromRequest(request.id).origins) {
      const turn = turns.get(id)!;
      if (turn.origin.kind === 'message' && !messageTasks.has(id)) continue;
      turn.requests.push(request); turn.tasks.add(request.taskId);
    }
    yield;
  }
  const verdicts = recordedVerdicts(bundles.map(bundle => ({ id: bundle.task.id, log: bundle.task.meta.log })), id => {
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
    const event = eventOf(log);
    const kind = event === 'report' || event === 'review' ? event :
      log.kind === 'asked' && log.askedTo === null ? 'question' : null;
    if (kind === null && !log.reason?.trigger && !log.reason?.placed && log.kind !== 'answered') continue;
    const link = fromLog(log);
    for (const origin of link.origins) {
      const turn = turns.get(origin)!;
      if (log.kind === 'answered' && (isDirect(log.actor) || isMessage(log.actor))) {
        turn.direct.add(task); turn.tasks.add(task);
      }
      if (log.reason?.trigger || log.reason?.placed) turn.notes.push({ task, log });
      if (kind && log.runId && runs.get(log.runId)?.role === 'owner' && !link.incomplete) turn.replies.push({
        task, at: log.at, id, run: log.runId, kind, text: log.title || log.description || '',
      });
    }
    yield;
  }
  const screenReplies = new Set<string>();
  for (const bundle of bundles) for (const { messageId, answer } of bundle.dialogues) {
    const turn = turns.get(messageId), run = records.coordinatorRun(messageId)?.execution;
    const key = JSON.stringify([messageId, bundle.task.id]);
    if (!turn || !run?.ended_at || answer === null || !visibleMessage(messageId) || screenReplies.has(key)) continue;
    screenReplies.add(key);
    turn.replies.push({ task: bundle.task.id, at: run.ended_at, id: messageId, run: run.id, kind: 'message', text: answer });
    yield;
  }
  return { turns, requests, runs: linked.filter(({ run, link }) => run.task !== null || link.origins.some(id => messageTasks.has(id))), returns };
}
export type TurnIndex = ReturnType<typeof turnIndex> extends Generator<unknown, infer Index, unknown> ? Index : never;
