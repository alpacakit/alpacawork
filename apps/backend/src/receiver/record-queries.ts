/**
 * Single Owner of composite record queries and reverse-index name mappings over a narrow port.
 * Both `DatabaseWorkspaceRecords` and `DerivationReader` supply their own port (resolution point / successor)
 * without duplicating index names, filtering, or graph walks.
 */
import { hasRequesterSeat, isSeatContinuation, type ReadRunRecord, type RunId } from '@alpacawork/contract';
import { isCoordinatorRun, runNumber, type RuntimeRunRecord } from '@alpacawork/contract/run';
import type { StoredRequestFacts } from '@alpacawork/runs';
import type { MessageRow, RecordsReader, TaskBundle, TaskId, TaskRecordPart, TaskRecordParts, TaskSummary } from './projection-contract.js';
import { parentOf } from './task-tree.js';
import {
  historyNames, historyReferrersOf,
  type HistoryAudience, type HistoryReferrersReader,
} from './workspace-history-refs.js';

export type ReverseIndexName = 'children' | 'dependents' | 'runsByTask' | 'runsByPlacement' | 'runByRequest' | 'runReferrers'
  | 'requestsByReceiver' | 'logOwner' | 'placementOwner' | 'returnOwner' | 'closedRequests' | 'returnsByCauseLog'
  | 'deliveriesByWakeRequest' | 'questionsByDestination' | 'dialogueTasks' | 'joinedMessages' | 'messageTasks'
  | 'placementWritesTo' | 'placementsByTask' | 'returnCauseLog' | 'historyReferrers' | 'requestOwner' | 'requestsByCaller' | 'schemaUsers' | 'fieldUsers'
  | 'inputsByAttempt' | 'inputsByInstruction' | 'requesterTasks' | 'runWritesTo' | 'returnsByCauseTask';
export type ReverseOwnerIndexName = 'logOwner' | 'requestOwner' | 'placementOwner' | 'returnOwner';

export interface RecordQueryPort {
  summary(task: TaskId): TaskSummary | undefined;
  bundle(task: TaskId): TaskBundle | undefined;
  recordParts<K extends TaskRecordPart>(task: TaskId, selection: ReadonlySet<K>): TaskRecordParts<K> | undefined;
  values(index: ReverseIndexName, key: string): readonly string[];
  residentValues(index: ReverseIndexName, key: string): readonly string[];
  owner(index: ReverseOwnerIndexName, id: string): TaskId | undefined;
  closingReturnOwner(request: string): TaskId | undefined;
  run(id: RunId): ReadRunRecord | undefined;
  runtimeRun(id: RunId): RuntimeRunRecord | undefined;
  runByRequest(request: string): RunId | undefined;
  runOwner(run: RunId): TaskId | null;
  frozenHistoryNames(id: TaskId): ReadonlyMap<TaskId, HistoryAudience> | undefined;
}

const requestParts = new Set<keyof TaskBundle>(['requests']);
const returnParts = new Set<keyof TaskBundle>(['returns']);
const logParts = new Set<TaskRecordPart>(['taskLog']);
const unique = (values: Iterable<string>): string[] => [...new Set(values)].sort();

/** Immutable Request arrays share their lookup across publications; replacement arrays get a fresh lookup. */
const requestIndexes = new WeakMap<TaskBundle['requests'], ReadonlyMap<string, TaskBundle['requests'][number]>>();
export function requestIn(requests: TaskBundle['requests'], id: string): TaskBundle['requests'][number] | undefined {
  let index = requestIndexes.get(requests);
  if (!index) {
    index = new Map(requests.map(request => [request.id, request]));
    requestIndexes.set(requests, index);
  }
  return index.get(id);
}

export const childrenOf = (port: RecordQueryPort, task: TaskId): readonly TaskId[] =>
  port.values('children', task);

export const dependentsOf = (port: RecordQueryPort, task: TaskId): readonly TaskId[] =>
  port.values('dependents', task);

export const runReferrersOf = (port: RecordQueryPort, run: RunId): readonly RunId[] =>
  port.values('runReferrers', run) as readonly RunId[];

export const targetsFromAllOf = (port: RecordQueryPort, task: TaskId): readonly TaskId[] =>
  port.values('requesterTasks', task);

export const deliveriesByWakeRequestOf = (port: RecordQueryPort, request: string): readonly string[] =>
  port.values('deliveriesByWakeRequest', request);

export const questionsByDestinationOf = (port: RecordQueryPort, task: TaskId): readonly TaskId[] =>
  port.values('questionsByDestination', task);

export const dialogueTasksOf = (port: RecordQueryPort, request: string): readonly TaskId[] =>
  port.values('dialogueTasks', request);

export const messageTasksOf = (port: RecordQueryPort, message: string): readonly TaskId[] =>
  port.values('messageTasks', message);

export const schemaUsersOf = (port: RecordQueryPort, project: TaskId): readonly TaskId[] =>
  port.values('schemaUsers', project);

export const fieldUsersOf = (port: RecordQueryPort, field: string): readonly TaskId[] =>
  port.values('fieldUsers', field);

export function placementWritesToOf(port: RecordQueryPort, placement: string): readonly TaskId[] {
  const owner = port.owner('placementOwner', placement);
  return port.values('placementWritesTo', placement).filter(task => task !== owner);
}

function requestFactOf(port: RecordQueryPort, id: string): StoredRequestFacts | undefined {
  const owner = port.owner('requestOwner', id);
  const requests = owner ? port.recordParts(owner, requestParts)?.requests : undefined;
  return requests ? requestIn(requests, id) : undefined;
}

function senderOf(port: RecordQueryPort, request: StoredRequestFacts | undefined): TaskId | null {
  if (!request || isSeatContinuation(request.purpose) || !hasRequesterSeat(request)) return null;
  if (request.returnTaskId !== undefined) return request.returnTaskId;
  const run = port.runByRequest(request.id);
  const caller = run && port.runtimeRun(run)?.caller?.run;
  return caller ? port.runOwner(caller) : null;
}

export function sendersToOf(port: RecordQueryPort, task: TaskId): readonly TaskId[] {
  return unique(port.values('requestsByReceiver', task).flatMap(id => {
    const sender = senderOf(port, requestFactOf(port, id));
    return sender && port.closingReturnOwner(id) === undefined ? [sender] : [];
  }));
}

export function returnsByCauseTaskOf(port: RecordQueryPort, task: TaskId, otherTasksOnly?: true): readonly TaskId[] {
  // Edges across Tasks are resident. Only returns to the cause Task itself may need reconstruction.
  const ids = otherTasksOnly ? port.residentValues('returnsByCauseTask', task) : port.values('returnsByCauseTask', task);
  return unique(ids.flatMap(id => {
    const owner = port.owner('returnOwner', id);
    return owner && (!otherTasksOnly || owner !== task) ? [owner] : [];
  }));
}

export function joinedMessagesOf(port: RecordQueryPort, run: RunId): readonly string[] {
  const trial = port.runtimeRun(run);
  if (!trial || !isCoordinatorRun(trial) || trial.attempt === undefined) return port.values('joinedMessages', run);
  return unique(port.residentValues('runByRequest', trial.requestId)
    .filter(id => runNumber(id as RunId) <= runNumber(run))
    .flatMap(id => port.values('joinedMessages', id)));
}

export function historyReferrersQueryOf(port: RecordQueryPort, task: TaskId): readonly TaskId[] {
  const historyReader: HistoryReferrersReader = {
    runOwner: id => port.runOwner(id),
    run: id => port.run(id),
    placementOwner: id => port.owner('placementOwner', id),
    runByRequest: id => port.runByRequest(id),
    summary: id => port.summary(id),
    parent: id => parentOf(t => port.summary(t), id),
    runReferrers: id => runReferrersOf(port, id),
  };
  const own = port.values('historyReferrers', task);
  const authors = port.residentValues('placementsByTask', task)
    .flatMap(placement => port.residentValues('placementWritesTo', placement));
  const caused = port.values('returnsByCauseTask', task).flatMap(id => {
    const owner = port.owner('returnOwner', id);
    return owner ? port.recordParts(owner, returnParts)?.returns.filter(value => value.id === id) ?? [] : [];
  });
  return historyReferrersOf(
    historyReader,
    task,
    [...own, ...authors],
    id => {
      const frozen = port.frozenHistoryNames(id);
      if (frozen) return frozen;
      const bundle = port.bundle(id);
      return bundle && historyNames(historyReader, bundle);
    },
    caused,
    run => port.values('runWritesTo', run),
    id => port.recordParts(id, logParts)?.task.meta.log ?? [],
  );
}

export type MessageRowReverseIndex = 'messageTasks' | 'runByRequest' | 'joinedMessages';
const MESSAGE_ROW_REVERSE_INDEXES = new Set<ReverseIndexName>(['messageTasks', 'runByRequest', 'joinedMessages']);
export const isMessageRowReverseIndex = (index: ReverseIndexName): index is MessageRowReverseIndex =>
  MESSAGE_ROW_REVERSE_INDEXES.has(index);

export const messageDepKey = {
  reverse: (index: MessageRowReverseIndex, key: string) => `rev:${index}:${key}`,
  run: (id: RunId) => `run:${id}`,
  request: (id: string) => `req:${id}`,
};

export type MessageRowSource = Pick<
  RecordsReader,
  'screenMessage' | 'messageTasks' | 'coordinatorTrials' | 'coordinatorRequestOfRun' | 'joinedMessages' | 'coordinatorRun'
>;

/** Single Owner constructing one scope-independent `MessageRow` from the standard `RecordsReader` methods. */
export function messageRowOf(reader: MessageRowSource, message: string): MessageRow {
  const screen = reader.screenMessage(message);
  const tasks = Object.freeze([...reader.messageTasks(message)]);
  const trials = Object.freeze([...reader.coordinatorTrials(message)]);
  const nextSet = new Set<string>();
  for (const trial of trials) {
    if (trial.state === 'joined' && trial.into) {
      const carrier = reader.coordinatorRequestOfRun(trial.into);
      if (carrier) nextSet.add(carrier);
    }
    for (const joined of reader.joinedMessages(trial.id)) nextSet.add(joined);
  }
  const next = Object.freeze([...nextSet]);
  const reply = reader.coordinatorRun(message)?.execution;
  return Object.freeze({ screen, tasks, trials, next, reply });
}
