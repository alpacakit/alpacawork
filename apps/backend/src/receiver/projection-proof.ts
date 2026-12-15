/**
 * Derivation proofs based on `recordVersionOf` identity tokens.
 *
 * Each proof records only opaque version tokens and primitive results — never references to
 * bundles, frozen records, derived values, or earlier frames — so proofs cannot pin old memory.
 */
import type { RunId } from '@alpacawork/contract';
import {
  recordVersionOf, type ProjectedTaskSummary, type ProofInput, type ProofOwnerIndex, type ProofPartName,
  type RecordsReader, type TaskDerived, type TaskId, type TaskProof, type TaskRecordPart, type TaskSummary, type TaskSummaryFacts,
} from './projection-contract.js';
import type { DatabaseWorkspaceRecords } from './workspace-records.js';

export type { ProofInput, ProofOwnerIndex, ProofPartName, TaskProof } from './projection-contract.js';

export type ProofVerdict = 'ok' | 'held-mismatch' | 'input-mismatch';

/** Single table mapping `taskFact` names to the bundle part they read. */
const taskFactPart: { readonly [K in keyof TaskSummaryFacts]: ProofPartName } = {
  unfinished: 'unfinished',
  menuRunning: 'runs',
  watchedRuns: 'runs',
  searchText: 'task',
  finishedAt: 'task',
  reset: 'reset',
};

/** Single table expanding composite `recordParts` selections to every sub-part read with them. */
const expandedParts: Partial<Record<TaskRecordPart, readonly ProofPartName[]>> = {
  runs: ['runs', 'resultStates', 'headRunIds'],
  returns: ['returns', 'returnCauseTasks'],
  checklist: ['checklist', 'checklistVerdictVersions'],
};

/** Single rule for any observed value's proof tag: object identity token for objects, value itself for primitives. */
const valueTag = (value: unknown): unknown =>
  typeof value === 'object' && value !== null ? recordVersionOf(value) : value;

type RecordedRead =
  | { readonly kind: 'part'; readonly task: TaskId; readonly part: ProofPartName }
  | { readonly kind: 'summaryField'; readonly task: TaskId; readonly field: keyof TaskSummary }
  | { readonly kind: 'run'; readonly run: RunId }
  | { readonly kind: 'runByRequest'; readonly request: string; readonly run: RunId | undefined }
  | { readonly kind: 'closedRequest'; readonly request: string; readonly closed: boolean; readonly frozenOwnerTasks: readonly TaskId[] }
  | { readonly kind: 'owner'; readonly index: ProofOwnerIndex; readonly id: string; readonly owner: TaskId | undefined }
  | { readonly kind: 'settings' };

export interface ProofCollector {
  wrap(reader: RecordsReader): RecordsReader;
  seedFrom(proof: TaskProof): void;
  finalize(records: DatabaseWorkspaceRecords, id: TaskId, heldDerived: TaskDerived | ProjectedTaskSummary | undefined): TaskProof;
}

const inputKey = (input: ProofInput): string => {
  switch (input.kind) {
    case 'part': return `p:${input.task}:${input.part}`;
    case 'summaryField': return `sf:${input.task}:${input.field}`;
    case 'run': return `r:${input.run}`;
    case 'runByRequest': return `rr:${input.request}`;
    case 'closedRequest': return `cr:${input.request}`;
    case 'owner': return `o:${input.index}:${input.id}`;
    case 'settings': return 's';
  }
};

/** Collect every `RecordsReader` input touched during derivation and `frozenRecordFacts`, then snapshot their final tags. */
export function createProofCollector(readRecords: DatabaseWorkspaceRecords): ProofCollector {
  const seeded = new Map<string, ProofInput>();
  let seededRunErrors: { readonly tag: object | undefined } | undefined;
  let seededShelf: { readonly tag: object | undefined } | undefined;
  const reads = new Map<string, RecordedRead>();
  const addPart = (task: TaskId, part: ProofPartName) => {
    const key = `p:${task}:${part}`;
    if (!seeded.has(key) && !reads.has(key)) reads.set(key, { kind: 'part', task, part });
  };
  const addSummaryField = (task: TaskId, field: keyof TaskSummary) => {
    const key = `sf:${task}:${field}`;
    if (!seeded.has(key) && !reads.has(key)) reads.set(key, { kind: 'summaryField', task, field });
  };
  const addRun = (run: RunId) => {
    const key = `r:${run}`;
    if (!seeded.has(key) && !reads.has(key)) reads.set(key, { kind: 'run', run });
  };
  const addRunByRequest = (request: string, run: RunId | undefined) => {
    const key = `rr:${request}`;
    if (!seeded.has(key)) reads.set(key, { kind: 'runByRequest', request, run });
  };
  const addClosedRequest = (request: string, closed: boolean) => {
    const key = `cr:${request}`;
    if (seeded.has(key)) return;
    const frozenOwnerTasks = closed ? readRecords.closingReturnOwners(request) : [];
    reads.set(key, { kind: 'closedRequest', request, closed, frozenOwnerTasks });
  };
  const addOwner = (index: ProofOwnerIndex, id: string, owner: TaskId | undefined) => {
    const key = `o:${index}:${id}`;
    if (!seeded.has(key)) reads.set(key, { kind: 'owner', index, id, owner });
  };
  const addSettings = () => {
    if (!seeded.has('s') && !reads.has('s')) reads.set('s', { kind: 'settings' });
  };

  const wrap = (reader: RecordsReader): RecordsReader => {
    const proxy: RecordsReader = new Proxy(reader, {
      get(target, property) {
        switch (property) {
          case 'bundle':
            return (task: TaskId) => {
              addPart(task, 'bundle');
              return target.bundle(task);
            };
          case 'recordParts':
            return <K extends TaskRecordPart>(task: TaskId, selection: ReadonlySet<K>) => {
              for (const part of selection) {
                const sub = expandedParts[part];
                if (sub) for (const item of sub) addPart(task, item);
                else addPart(task, part);
              }
              return target.recordParts(task, selection);
            };
          case 'summary':
            return (task: TaskId) => {
              // Record existence via `id`, and record only the specific fields the caller actually reads.
              addSummaryField(task, 'id');
              const summary = target.summary(task);
              if (!summary) return summary;
              return new Proxy(summary, {
                get(object, prop, receiver) {
                  if (typeof prop === 'string' && Object.hasOwn(object, prop)) {
                    addSummaryField(task, prop as keyof TaskSummary);
                  }
                  return Reflect.get(object, prop, receiver);
                },
              });
            };
          case 'parent':
            return (task: TaskId) => {
              addSummaryField(task, 'id');
              addSummaryField(task, 'parentId');
              return target.parent(task);
            };
          case 'ancestors':
            return (task: TaskId) => {
              addSummaryField(task, 'id');
              addSummaryField(task, 'parentId');
              const chain = target.ancestors(task);
              for (const ancestor of chain) {
                addSummaryField(ancestor, 'id');
                addSummaryField(ancestor, 'parentId');
              }
              return chain;
            };
          case 'projectOf':
            return (task: TaskId) => {
              addSummaryField(task, 'id');
              addSummaryField(task, 'parentId');
              addSummaryField(task, 'kind');
              const project = target.projectOf(task);
              for (const ancestor of target.ancestors(task)) {
                addSummaryField(ancestor, 'id');
                addSummaryField(ancestor, 'parentId');
                addSummaryField(ancestor, 'kind');
                if (ancestor === project) break;
              }
              return project;
            };
          case 'scopes':
            return (task: TaskId) => {
              addSummaryField(task, 'id');
              addSummaryField(task, 'parentId');
              addSummaryField(task, 'kind');
              for (const ancestor of target.ancestors(task)) {
                addSummaryField(ancestor, 'id');
                addSummaryField(ancestor, 'parentId');
                addSummaryField(ancestor, 'kind');
              }
              return target.scopes(task);
            };
          case 'taskFact':
            return <K extends keyof TaskSummaryFacts>(task: TaskId, fact: K) => {
              addPart(task, taskFactPart[fact]);
              return target.taskFact(task, fact);
            };
          case 'sentRequests':
            return (task: TaskId) => {
              addPart(task, 'unclosedSent');
              return target.sentRequests(task);
            };
          case 'run':
            return (run: RunId) => {
              addRun(run);
              return target.run(run);
            };
          case 'runOwner':
            return (run: RunId) => {
              addRun(run);
              return target.runOwner(run);
            };
          case 'runByRequest':
            return (request: string) => {
              const result = target.runByRequest(request);
              addRunByRequest(request, result);
              return result;
            };
          case 'closedRequest':
            return (request: string) => {
              const result = target.closedRequest(request);
              addClosedRequest(request, result);
              return result;
            };
          case 'logOwner':
          case 'placementOwner':
          case 'returnOwner':
            return (id: string) => {
              const result = target[property](id);
              addOwner(property, id, result);
              return result;
            };
          case 'requestOwner':
            return (id: string) => {
              const result = target.requestOwner(id);
              addOwner('requestOwner', id, result ?? undefined);
              return result;
            };
          case 'schemaOf':
            return (project: TaskId) => {
              addPart(project, 'schema');
              for (const ancestor of target.ancestors(project)) {
                addSummaryField(ancestor, 'id');
                addSummaryField(ancestor, 'parentId');
                addPart(ancestor, 'schema');
              }
              return target.schemaOf(project);
            };
          case 'seatSettings':
            return () => {
              addSettings();
              return target.seatSettings();
            };
          default: {
            const value = Reflect.get(target, property);
            return typeof value === 'function' ? value.bind(target) : value;
          }
        }
      },
    });
    return proxy;
  };

  const seedFrom = (proof: TaskProof) => {
    seededRunErrors = { tag: proof.runErrors };
    seededShelf = { tag: proof.shelf };
    for (const input of proof.inputs) {
      const key = inputKey(input);
      seeded.set(key, input);
      reads.delete(key);
    }
  };

  const finalize = (records: DatabaseWorkspaceRecords, id: TaskId, heldDerived: TaskDerived | ProjectedTaskSummary | undefined): TaskProof => {
    const inputs: ProofInput[] = [...seeded.values()];
    for (const read of reads.values()) {
      switch (read.kind) {
        case 'part':
          // The Task's own non-schema records are guarded by `heldRecords` so freezing `id` keeps one consistent token.
          if (read.task === id && read.part !== 'schema') break;
          inputs.push({ kind: 'part', task: read.task, part: read.part, tag: records.partTag(read.task, read.part) });
          break;
        case 'summaryField':
          if (read.task === id) break;
          inputs.push({ kind: 'summaryField', task: read.task, field: read.field, tag: valueTag(records.summary(read.task)?.[read.field]) });
          break;
        case 'run':
          inputs.push({ kind: 'run', run: read.run, tag: records.runTag(read.run) });
          break;
        case 'runByRequest':
          inputs.push({ kind: 'runByRequest', request: read.request, run: records.residentRunByRequest(read.request) ?? read.run });
          break;
        case 'closedRequest': {
          const frozenOwners = read.frozenOwnerTasks
            .filter(owner => records.isFrozen(owner))
            .map(owner => [owner, records.heldRecordTag(owner)] as const);
          inputs.push({ kind: 'closedRequest', request: read.request, closed: read.closed, frozenOwners });
          break;
        }
        case 'owner':
          inputs.push({
            kind: 'owner',
            index: read.index,
            id: read.id,
            owner: read.owner,
            frozenTag: read.owner && records.isFrozen(read.owner) ? records.heldRecordTag(read.owner) : undefined,
          });
          break;
        case 'settings':
          inputs.push({ kind: 'settings', tag: records.settingsTag() });
          break;
      }
    }
    return Object.freeze({
      inputs: Object.freeze(inputs),
      runErrors: seededRunErrors ? seededRunErrors.tag : records.runErrorsTag(),
      shelf: seededShelf ? seededShelf.tag : records.shelfTag(),
      heldDerived: recordVersionOf(heldDerived),
      heldRecords: records.heldRecordTag(id),
    });
  };

  return { wrap, seedFrom, finalize };
}

/** Verify a Task's proof strictly against the published records without DB reads or thawing. */
export function verifyTaskProof(
  records: DatabaseWorkspaceRecords,
  id: TaskId,
  heldDerived: ProjectedTaskSummary | undefined,
  proof: TaskProof,
): ProofVerdict {
  if (recordVersionOf(heldDerived) !== proof.heldDerived || records.heldRecordTag(id) !== proof.heldRecords) {
    return 'held-mismatch';
  }
  if (records.runErrorsTag() !== proof.runErrors || records.shelfTag() !== proof.shelf) {
    return 'input-mismatch';
  }
  for (const input of proof.inputs) {
    switch (input.kind) {
      case 'part':
        if (records.partTag(input.task, input.part) !== input.tag) return 'input-mismatch';
        break;
      case 'summaryField':
        if (valueTag(records.summary(input.task)?.[input.field]) !== input.tag) return 'input-mismatch';
        break;
      case 'run':
        if (records.runTag(input.run) !== input.tag) return 'input-mismatch';
        break;
      case 'runByRequest':
        if (records.residentRunByRequest(input.request) !== input.run) return 'input-mismatch';
        break;
      case 'closedRequest': {
        const residentClosed = records.residentClosedRequest(input.request);
        if (residentClosed !== input.closed) {
          if (!input.closed || !input.frozenOwners.length) return 'input-mismatch';
          const stillFrozen = input.frozenOwners.every(([owner, tag]) =>
            records.isFrozen(owner) && records.heldRecordTag(owner) === tag);
          if (!stillFrozen) return 'input-mismatch';
        }
        break;
      }
      case 'owner': {
        const resident = records.residentOwner(input.index, input.id);
        if (resident !== input.owner) {
          if (!input.owner || !input.frozenTag || !records.isFrozen(input.owner)
            || records.heldRecordTag(input.owner) !== input.frozenTag) return 'input-mismatch';
        }
        break;
      }
      case 'settings':
        if (records.settingsTag() !== input.tag) return 'input-mismatch';
        break;
    }
  }
  return 'ok';
}
