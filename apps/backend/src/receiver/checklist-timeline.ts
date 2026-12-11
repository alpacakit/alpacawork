import {
  checklistId,
  type ChecklistRunContext,
  type ChecklistRunTally,
  type ChecklistTimelineActor,
  type ChecklistTimelineEntry,
  type ReadRunRecord,
  type TaskChecklistTimeline,
} from '@alpacawork/contract';
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { conversationChanges, isRunEnded, runFolder } from '@alpacawork/contract/run';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { supportsTally, tallyTracksSkills, type Tally } from '../agents/adapters/tally.js';
import { readRunTally } from '../analysis/tally-file.js';
import { tallyGroups } from '../analysis/usage-axes.js';
import { runStepIndexOf, type ObservedSkillStep } from '../runs/run-steps.js';
import type { TaskActor } from '@alpacawork/raw';
import { citedResultDecisions } from '../control/result-decisions.js';
import { readControl } from '../control/task-store.js';
import { listedTurnBundle } from './history-turn-causes.js';
import type { PublishedFrame } from './projection-contract.js';
import type { ProjectedHistory } from './task-reads.js';

const PREVIEW_LIMIT = 240;

function runActor(run: Pick<ReadRunRecord, 'role' | 'agent' | 'launch'>): ChecklistTimelineActor {
  const { modelId, effort } = launchModelAndEffort(run.launch);
  return { role: run.role === 'owner' ? 'owner' : 'member', agent: run.agent, modelId, effort };
}

function compactPreview(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > PREVIEW_LIMIT ? `${oneLine.slice(0, PREVIEW_LIMIT - 1)}…` : oneLine;
}

function tallySkills(tally: Tally | null): string[] {
  if (!tally) return [];
  return tallyGroups(tally, 'skill')
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))
    .map(group => group.name);
}

function classifyTally(
  run: ReadRunRecord,
  tally: Tally | null,
  resumedFrom: string | null,
  priorSkills: string[],
  stepSkillsUntimed: string[],
): ChecklistRunTally {
  const adapter = run.launch.adapter;
  if (!supportsTally(adapter) || tally?.state === 'unsupported') {
    return { status: 'unsupported', skills: [], resumedFrom, priorSkills, stepSkillsUntimed };
  }
  if (!tallyTracksSkills(adapter)) {
    return { status: 'out_of_scope', skills: [], resumedFrom, priorSkills, stepSkillsUntimed };
  }
  if (!tally) {
    return { status: 'pending', skills: [], resumedFrom, priorSkills, stepSkillsUntimed };
  }
  const skills = tallySkills(tally);
  if (tally.state === 'partial') {
    return { status: 'partial', skills, resumedFrom, priorSkills, stepSkillsUntimed };
  }
  return { status: skills.length > 0 ? 'recorded' : 'empty', skills, resumedFrom, priorSkills, stepSkillsUntimed };
}

/**
 * Single server-side read projection for one checklist item's recorded timeline.
 * Reads Run tallies and step logs on demand for only the Runs linked to this item;
 * missing or unreadable Run files never fail the projection.
 */
export async function checklistTimeline(
  frame: PublishedFrame,
  taskId: string,
  itemId: string,
  root: string,
  historyReads: ProjectedHistory,
): Promise<TaskChecklistTimeline> {
  const bundle = frame.records.bundle(taskId);
  if (!bundle) {
    throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', { task: taskId }, { reason: { kind: 'task_does_not_exist' } });
  }
  const itemEvents = (bundle.checklist ?? []).filter(event => checklistId(event.item) === itemId);
  if (!itemEvents.length) {
    throw new Problem(PROBLEM_CODE.notFound, 'Checklist item does not exist', { task: taskId, item: itemId });
  }

  const runsById = new Map<string, ReadRunRecord>(bundle.runs.map(run => [run.id, run]));
  const related = new Map<string, ReadRunRecord>();
  const queue: ReadRunRecord[] = [];
  const enqueue = (run: ReadRunRecord | undefined) => {
    if (!run || related.has(run.id)) return;
    related.set(run.id, run);
    queue.push(run);
  };

  // The checklist and conversation records supply the relationships independently of their timestamps.
  for (let i = itemEvents.length - 1; i >= 0; i--) {
    const runId = itemEvents[i]!.run;
    if (runId) enqueue(runsById.get(runId));
  }

  const predecessor = (run: ReadRunRecord) => {
    const previous = run.resumes && !run.newConversation ? runsById.get(run.resumes) : undefined;
    return previous?.placementId === run.placementId ? previous : undefined;
  };

  // Walk recorded conversation predecessors (`resumes` within the same conversation) and same-task callers.
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const run = queue[cursor]!;
    enqueue(predecessor(run));
    const callerId = run.caller?.run;
    if (callerId && runsById.has(callerId)) enqueue(runsById.get(callerId));
  }

  const relatedRuns = [...related.values()];
  const rawTallies = new Map<string, Tally | null>();
  const stepReadsByRun = new Map<string, ObservedSkillStep[]>();

  for (const run of relatedRuns) {
    if (run.pids.agent !== null && isRunEnded(run.state) && run.state !== 'joined') {
      try {
        rawTallies.set(run.id, await readRunTally(runFolder(root, run.id), 'async'));
      } catch {
        rawTallies.set(run.id, null);
      }
    } else {
      rawTallies.set(run.id, null);
    }
    try {
      const index = await runStepIndexOf(root, run);
      stepReadsByRun.set(run.id, index ? index.skillReads() : []);
    } catch {
      stepReadsByRun.set(run.id, []);
    }
  }

  const ownSkillsOf = (run: ReadRunRecord): string[] => {
    const found = new Set<string>();
    for (const step of stepReadsByRun.get(run.id) ?? []) {
      for (const skill of step.skills) found.add(skill);
    }
    return [...found];
  };

  const priorSkillsOf = (run: ReadRunRecord): string[] => {
    const found = new Set<string>();
    const seen = new Set<string>([run.id]);
    let current: ReadRunRecord | undefined = run;
    while (current && !current.newConversation && current.resumes && !seen.has(current.resumes)) {
      seen.add(current.resumes);
      const prev = predecessor(current);
      if (!prev) break;
      for (const skill of ownSkillsOf(prev)) found.add(skill);
      current = prev;
    }
    return [...found].sort();
  };

  const runs: Record<string, ChecklistRunContext> = {};
  const entries: ChecklistTimelineEntry[] = [];

  for (const run of relatedRuns) {
    const actor = runActor(run);
    const { modelId, effort } = launchModelAndEffort(run.launch);
    const steps = stepReadsByRun.get(run.id) ?? [];
    const untimed = new Set<string>();
    for (const step of steps) {
      const at = step.startedAt ?? step.endedAt;
      if (at) {
        const timeSource = (step.startedAt ? step.startSource : step.endSource) ?? 'observed';
        entries.push({
          kind: 'skill_read',
          id: `skill:${run.id}:${step.n}`,
          at,
          run: run.id,
          actor,
          skills: step.skills,
          timeSource,
          state: step.state,
        });
      } else {
        for (const skill of step.skills) untimed.add(skill);
      }
    }
    const resumedFrom = predecessor(run)?.id ?? null;
    runs[run.id] = {
      id: run.id,
      role: run.role,
      agent: run.agent,
      modelId,
      effort,
      startedAt: run.started_at,
      endedAt: run.ended_at,
      resumes: run.resumes ?? null,
      tally: classifyTally(run, rawTallies.get(run.id) ?? null, resumedFrom, priorSkillsOf(run), [...untimed].sort()),
    };
    if (run.started_at) {
      entries.push({
        kind: 'run_start',
        id: `run-start:${run.id}`,
        at: run.started_at,
        run: run.id,
        actor,
      });
    }
  }

  // Recorded conversation boundaries (newConversation / compactions) for related Runs only.
  const convChanges = conversationChanges(bundle.runs.map(run => ({
    id: run.id, placementId: run.placementId, resumes: run.resumes, state: run.state, startedAt: run.started_at,
    supersededBy: run.supersededBy, newConversation: run.newConversation, compactions: run.compactions,
  })));
  convChanges.forEach((change, index) => {
    const run = related.get(change.run);
    if (!run) return;
    entries.push({
      kind: 'conversation',
      id: `conv:${change.run}:${index}`,
      at: change.at,
      run: change.run,
      actor: runActor(run),
      change: change.change,
      because: change.change === 'new' ? change.because ?? null : change.trigger ?? null,
      beforeTokens: change.change === 'compacted' ? change.beforeTokens : null,
      afterTokens: change.change === 'compacted' ? change.afterTokens : null,
    });
  });

  const cited = new Set<string>();
  for (const event of itemEvents) {
    if (event.because) cited.add(event.because);
    if (event.kind !== 'added') continue;
    const source = event.detail.source;
    const authority = source.kind === 'catalog' ? source.authority : source;
    if (authority?.kind === 'instruction') cited.add(authority.id);
  }
  const parents = frame.records.ancestors(taskId);
  const relatedSource = (id: string) => {
    const source = listedTurnBundle(frame.records, id);
    return source && (id === taskId || parents.includes(id) || frame.records.ancestors(id).includes(taskId)) ? source : undefined;
  };
  // The citation names an immutable decision that preceded it. A standalone decision may
  // have no operation log row of its own, so read the cited records by their saved IDs.
  const decisions = !cited.size ? [] : readControl(root, db => citedResultDecisions(db, [...cited]))
    .filter(fact => relatedSource(fact.task));
  // A cause can refer to a request or answer recorded in another task.
  const instructionIds = new Set([...cited, ...decisions.map(fact => fact.source)]);
  const sources = new Set([bundle]);
  for (const id of instructionIds) {
    const owner = frame.records.logOwner(id) ?? frame.records.requestOwner(id);
    const source = owner ? relatedSource(owner) : undefined;
    if (source) sources.add(source);
  }
  const actorOf = (author: TaskActor, sender?: string): ChecklistTimelineActor | null => {
    if (author.kind !== 'placement') return { role: author.kind === 'human' ? 'user' : 'coordinator' };
    const owner = frame.records.placementOwner(author.placementId);
    const source = owner ? listedTurnBundle(frame.records, owner) : undefined;
    const place = source?.placements.find(each => each.id === author.placementId);
    if (!place || !source) return null;
    const fromRun = source.runs.find(each => each.id === sender && each.placementId === place.id);
    const role = parents.includes(source.task.id) ? 'parent'
      : frame.records.ancestors(source.task.id).includes(taskId) ? 'child'
      : fromRun ? runActor(fromRun).role : place.responsible ? 'owner' : 'member';
    return { ...(fromRun ? runActor(fromRun) : { agent: place.profileKey }), role, task: source.task.id };
  };

  const operationTexts = new Map<string, string>();
  for (const source of sources) {
    const id = source.task.id;
    const index = historyReads.turnRecords(frame, id);
    const questions = new Map(source.task.meta.log.filter(log => log.kind === 'asked').map(log => [log.id, log.runId]));
    const logs = new Map(source.task.meta.log.map(log => [log.id, log]));
    const messages = new Map(source.dialogues.map(message => [message.messageId, message]));
    const linkedMessages = new Set<string>();
    for (const request of source.requests) {
      if (request.purpose === 'return_continuation' || request.deliveryState === 'aborted') continue;
      const recipient = index.recipient(request);
      const run = recipient ?? source.runs.find(each => each.requestId === request.id);
      const question = request.answersQuestion ?? logs.get(request.id)?.answers;
      if (!(run && related.has(run.id)) && !instructionIds.has(request.id) && !(question && related.has(questions.get(question) ?? ''))) continue;
      const from = actorOf(request.author, index.sender(request.id) ?? run?.caller?.run);
      if (!from) continue;
      const turn = index.jobOfRequest.get(request.id)?.turn;
      const preview = compactPreview(request.body);
      const more = request.body !== preview;
      const message = request.author.kind === 'main' && request.author.message ? messages.get(request.author.message) : undefined;
      if (message && !linkedMessages.has(message.messageId)) {
        linkedMessages.add(message.messageId);
        const words = compactPreview(message.words);
        entries.push({ kind: 'instruction', id: `words:${id}:${message.messageId}`, at: message.at,
          relation: 'run_request', run: run?.id ?? null, from: { role: 'user' }, to: { role: 'coordinator' },
          preview: words, more: words !== message.words, body: message.words, turnRef: null });
      }
      entries.push({
        kind: 'instruction', id: `req:${request.id}`, sourceId: request.id, at: request.submittedAt,
        relation: question ? 'answer' : from.role === 'parent' ? 'parent_request'
          : from.role === 'owner' || from.role === 'member' ? 'member_request' : 'run_request',
        run: run?.id ?? null, from, to: run ? runActor(run) : null,
        ...(!message && request.author.kind === 'main' && request.author.quote ? { userQuote: request.author.quote } : {}),
        preview, more, body: more && turn ? null : request.body,
        turnRef: turn ? { task: id, turn, job: request.id } : null,
      });
    }
    for (const entry of source.task.meta.log) {
      const words = entry.description || entry.title;
      if (instructionIds.has(entry.id) && words) operationTexts.set(entry.id, words);
      if (entry.kind !== 'answered' || !entry.questionId) continue;
      const run = related.get(questions.get(entry.questionId) ?? '');
      if (!run && !instructionIds.has(entry.id)) continue;
      const from = actorOf(entry.actor, entry.runId);
      if (!from) continue;
      const body = source.answerTexts[entry.id] ?? null;
      const preview = compactPreview(body ?? '');
      entries.push({
        kind: 'instruction', id: `ans:${entry.id}`, sourceId: entry.id, at: entry.at, relation: 'answer', run: run?.id ?? null,
        from, to: run ? runActor(run) : null, preview, more: body !== null && preview !== body, body, turnRef: null,
      });
    }
  }
  if (decisions.length) {
    const instructions = new Map(entries.flatMap(entry => entry.kind === 'instruction' && entry.sourceId
      ? [[entry.sourceId, entry] as const] : []));
    for (const fact of decisions) {
      const instruction = instructions.get(fact.source);
      const decision = { id: fact.id, source: fact.source, task: fact.task, taken: fact.taken };
      if (instruction && !instruction.decision) {
        instruction.decision = decision;
        continue;
      }
      const from: ChecklistTimelineActor | null = fact.actor === 'agent'
        ? fact.actorPlacement === null ? null : actorOf({ kind: 'placement', placementId: fact.actorPlacement }, fact.actorRun ?? undefined)
        : { role: fact.actor === 'user' ? 'user' : 'coordinator' };
      if (!from) continue;
      const body = fact.taken.note ?? operationTexts.get(fact.source) ?? null;
      const preview = compactPreview(body ?? '');
      entries.push({
        kind: 'instruction', id: `decision:${fact.id}`, sourceId: fact.id, at: fact.at, relation: 'decision',
        decision, from, run: fact.actorRun, body, preview, more: body !== null && body !== preview, turnRef: null,
      });
    }
  }
  return { task: taskId, item: itemId, runs, entries };
}
