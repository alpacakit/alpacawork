/**
 * Placement mutations under the Task→Run lock order. Who may make each is authorize's, so they take the actor it
 * decided and check only the Task's and the placements' facts. A change's record goes through TaskTransition, and a
 * Task at work tells its new responsible in the same write by a handover notice, whose line return-lines draws.
 */
import { recordResultDecision, type DecisionOptions } from './result-decisions.js';
import { givesLaunchValues, placementReason, type PlacementOptions } from './action-reasons.js';
import { randomUUID } from 'node:crypto';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { AiStackPrefix, PlacementModelPick } from '@alpacawork/contract';
import { ModelRules, modelPickInputs } from './model-rules.js';
import type { DatabaseSync } from 'node:sqlite';
import type { ActionReason, TaskActor } from '@alpacawork/raw';
import type { Selection } from '@alpacawork/contract/agent-settings';
import { TaskRepository } from './task-store.js';
import { taskAtWork, PlacementStore, type PlacementRecord } from './placements.js';
import { TaskTransition, returnsAt, tasksIn, withControlWrite, type ControlTx } from './task-transition.js';
import { readAgentsSettings, validateAgentSelection } from '../agents-settings.js';
import { placeAgentReceiptSchema, setResponsibleReceiptSchema, releaseAgentReceiptSchema,
  placeMemberReceiptSchema, releaseMemberReceiptSchema,
  type PlaceAgentInput, type SetResponsibleInput, type ReleaseAgentInput,
  type PlaceMemberInput, type ReleaseMemberInput } from '@alpacawork/contract/control';

type PlacementLaunch = { adapter: string; values: Selection };

/** What one write gives a command: the placements, and the records of their changes on the Task. */
type Write = {
  db: DatabaseSync;
  project: string;
  store: PlacementStore;
  take(logId: string, input: DecisionOptions, actorRun?: string, worker?: string): boolean;
  /** Records a placement change on the Task by the command's actor; returns the record's ID. */
  record(kind: 'responsible_changed' | 'placement_changed', placement: PlacementRecord,
    effect: 'responsible' | 'member' | 'released', launch?: PlacementLaunch, prefix?: AiStackPrefix, reason?: ActionReason, pick?: PlacementModelPick): string;
  /** A replaced or handed-over responsible: a Task at work tells its new one, caused by the record `logId`. */
  handover(logId: string): void;
};

export class PlacementCommands {
  private readonly transition = new TaskTransition();
  constructor(readonly root: string) {}
  private plan(db: DatabaseSync, project: string, role: 'owner' | 'make', input: (PlaceAgentInput | PlaceMemberInput) & PlacementOptions,
    actor: TaskActor) {
    const settings = readAgentsSettings(this.root);
    if (!settings.ok) throw settings.error;
    const placed = placementReason(input, actor, { given: givesLaunchValues(input), asked: true });
    if (!input.aiStack && input.profileKey && !Object.hasOwn(settings.config.agents, input.profileKey))
      throw new Problem(PROBLEM_CODE.invalidInput, 'Placement requires a configured launch profile', undefined,
        { reason: { kind: 'responsible_placement_requires_configured_launch_profile' },
          issues: [{ path: 'profile', code: 'unknown_profile', message: 'A configured launch profile is required' }] });
    const rules = new ModelRules(db, settings.config);
    const key = rules.keyFor(input.taskId, project, role, input);
    const userNamed = placed?.code === 'user' || actor.kind === 'human' || actor.kind === 'automation';
    const pick: PlacementModelPick = { project, key, profile: input.profileKey ?? null, userNamed, input: modelPickInputs(input) };
    const prefix = input.aiStack ?? (input.profileKey ? [{ agent: input.profileKey }] : undefined);
    const plan = rules.select({ project, key, prefix, input: pick.input, selected: input.selected, userNamed, preparingPlacement: true });
    const { agent: profileKey, values } = plan.rows[0]!;
    const adapter = validateAgentSelection(settings.config, profileKey, values);
    return { profileKey, launch: { adapter, values: input.selected ?? {} }, pick, placed, modelSummary: plan.summary };
  }
  /** One write about the active task `id` at `expectedTaskHash`, recorded as `actor`. */
  private async write<T>(id: string, expectedTaskHash: string, actor: TaskActor,
    operation: (write: Write) => T): Promise<T> {
    return withControlWrite(this.root, tx => this.writeIn(tx, id, expectedTaskHash, actor, operation));
  }
  private writeIn<T>(tx: ControlTx, id: string, expectedTaskHash: string, actor: TaskActor,
    operation: (write: Write) => T): T {
    const db = tx.store.connection;
    const repository = new TaskRepository(this.root, db);
    const task = repository.get(id);
    // placements_task_kind refuses too, but PlacementStore would report that as runs_unavailable.
    if (task.meta.kind === 'project')
      throw new Problem(PROBLEM_CODE.invalidInput, 'A project cannot have a responsible or a member', undefined,
        { reason: { kind: 'project_cannot_have_responsible_or_member' } });
    if (task.meta.lifecycle !== 'active')
      throw new Problem(PROBLEM_CODE.notFound, 'Active task does not exist', undefined, { reason: { kind: 'active_task_does_not_exist' } });
    if (task.hash !== expectedTaskHash)
      throw new Problem(PROBLEM_CODE.conflict, 'Task changed; reload before retrying', { hash: task.hash }, { reason: { kind: 'task_changed' } });
    const store = new PlacementStore(this.root, false, db);
    const record: Write['record'] = (kind, placement, effect, launch, prefix, reason, pick) => {
      if (pick) db.prepare('UPDATE placements SET ai_prefix=?, model_pick=? WHERE id=?').run(
        prefix ? JSON.stringify(prefix) : null, JSON.stringify(pick), placement.id);
      // After the Task's last record, so its log keeps its order.
      const latestAt = task.meta.log.reduce((latest, entry) => Math.max(latest, Date.parse(entry.at)), 0);
      const logId = `L${randomUUID()}`;
      this.transition.appendRecord(tx, task.id, { id: logId, kind,
        at: new Date(Math.max(Date.now(), latestAt + 1)).toISOString(),
        title: null, description: null, actor, fromState: null, toState: null,
        placementId: placement.id, placementRevision: placement.revision, placementEffect: effect, ...(reason && { reason }),
        ...(launch && { launchAdapter: launch.adapter, launchValues: { ...launch.values } }) });
      return logId;
    };
    const handover = (logId: string) => {
      if (taskAtWork(task.meta)) returnsAt(tx, task.id).notice('handover', task.id, logId);
    };
    const take: Write['take'] = (logId, options, actorRun, worker) => {
      const event = tasksIn(tx).get(id).meta.log.find(entry => entry.id === logId)!;
      return !!recordResultDecision(tx, { task, source: logId, at: event.at, actor, actorRun }, { origin: 'release', options, worker });
    };
    try { return operation({ db, project: repository.projectFor(id), store, record, handover, take }); }
    finally { store.close(); }
  }
  /** A member change by the Task's responsible, against the responsible's revision the caller read. */
  private withResponsibleAt<T>(input: { taskId: string; expectedTaskHash: string; expectedResponsibleRevision: number },
    actor: TaskActor, operation: (write: Write) => T): Promise<T> {
    return this.write(input.taskId, input.expectedTaskHash, actor, write => {
      const responsible = write.store.placements(input.taskId).find(item => item.active && item.responsible);
      if (responsible?.revision !== input.expectedResponsibleRevision)
        throw new Problem(PROBLEM_CODE.conflict, 'Responsible placement revision changed', { currentPlacementRevision: responsible?.revision ?? null },
          { reason: { kind: 'responsible_placement_revision_changed' } });
      return operation(write);
    });
  }
  async placeNewResponsible(input: PlaceAgentInput & PlacementOptions, actor: TaskActor) {
    return withControlWrite(this.root, tx => this.placeNewResponsibleIn(tx, input, actor));
  }
  /** Shares the caller's transaction with the task creation and request admission. */
  placeNewResponsibleIn(tx: ControlTx, input: PlaceAgentInput & PlacementOptions, actor: TaskActor) {
    return this.writeIn(tx, input.taskId, input.expectedTaskHash, actor, ({ db, project, store, record, handover }) => {
      const { profileKey, launch, pick, placed, modelSummary } = this.plan(db, project, 'owner', input, actor);
      const result = input.replacePlacementId === undefined
        ? { ...store.createAndPlace({ taskId: input.taskId,
          profileKey, responsible: true }, result =>
          record('responsible_changed', result.placement, 'responsible', launch, input.aiStack, placed && { placed }, pick)), previousPlacement: null }
        : store.createAndReplaceResponsible({ taskId: input.taskId,
          profileKey, replacePlacementId: input.replacePlacementId,
          expectedPlacementRevision: input.expectedPlacementRevision! }, result =>
          handover(record('responsible_changed', result.placement, 'responsible', launch, input.aiStack, placed && { placed }, pick)));
      return placeAgentReceiptSchema.parse({ ...result, modelSummary });
    });
  }
  setResponsible(input: SetResponsibleInput & PlacementOptions, actor: TaskActor) {
    return this.write(input.taskId, input.expectedTaskHash, actor, ({ store, record, handover }) => {
      const candidate = store.placements(input.taskId).find(item => item.id === input.placementId);
      if (!candidate) throw new Problem(PROBLEM_CODE.notFound, 'Placement does not belong to task', undefined, { reason: { kind: 'placement_does_not_belong_task' } });
      // Handing over keeps the AI the placement already has, so there are no launch values to match the reason against.
      const placed = placementReason(input, actor, { asked: true });
      return setResponsibleReceiptSchema.parse(store.setResponsible(input.placementId, input.expectedPlacementRevision,
        result => handover(record('responsible_changed', result.placement, 'responsible', undefined, undefined, placed && { placed }))));
    });
  }
  release(input: ReleaseAgentInput & DecisionOptions, actor: TaskActor, actorRun?: string) {
    return this.write(input.taskId, input.expectedTaskHash, actor, ({ store, record, take }) => {
      const candidate = store.placements(input.taskId).find(item => item.id === input.placementId);
      if (!candidate) throw new Problem(PROBLEM_CODE.notFound, 'Placement does not belong to task', undefined, { reason: { kind: 'placement_does_not_belong_task' } });
      let decided = false;
      const placement = store.release(input.placementId, input.expectedPlacementRevision, result => {
        const logId = record(candidate.responsible ? 'responsible_changed' : 'placement_changed', result, 'released');
        decided = take(logId, input, actorRun, candidate.responsible ? undefined : candidate.id);
      });
      return releaseAgentReceiptSchema.parse({ placement, ...(input.decision !== undefined && !decided && { ignoredDecision: true }) });
    });
  }
  placeMember(input: PlaceMemberInput & PlacementOptions, actor: TaskActor) {
    return this.withResponsibleAt(input, actor, ({ db, project, store, record }) => {
      const { profileKey, launch, pick, placed, modelSummary } = this.plan(db, project, 'make', input, actor);
      const recordCreation = (placement: PlacementRecord) =>
        record('placement_changed', placement, 'member', launch, input.aiStack, placed && { placed }, pick);
      if (input.agentId === undefined)
        return placeMemberReceiptSchema.parse({ ...store.createAndPlace({ taskId: input.taskId,
          profileKey, responsible: false }, result => recordCreation(result.placement)), modelSummary });
      const agent = store.agents().find(item => item.id === input.agentId);
      if (!agent) throw new Problem(PROBLEM_CODE.notFound, 'Agent does not exist', undefined, { reason: { kind: 'agent_does_not_exist' } });
      const placement = store.place({ taskId: input.taskId, agentId: agent.id,
        profileKey, responsible: false }, recordCreation);
      return placeMemberReceiptSchema.parse({ agent, placement, modelSummary });
    });
  }
  releaseMember(input: ReleaseMemberInput & DecisionOptions, actor: TaskActor, actorRun?: string) {
    return this.withResponsibleAt(input, actor, ({ store, record, take }) => {
      const placement = store.placements(input.taskId).find(item => item.id === input.placementId);
      if (!placement || !placement.active || placement.responsible)
        throw new Problem(PROBLEM_CODE.forbidden, 'Only an active member on this task can be released', undefined,
          { reason: { kind: 'only_active_member_on_task_can_released' } });
      let decided = false;
      const released = store.release(placement.id, input.expectedPlacementRevision, result => {
        decided = take(record('placement_changed', result, 'released'), input, actorRun, placement.id);
      });
      return releaseMemberReceiptSchema.parse({ placement: released, ...(input.decision !== undefined && !decided && { ignoredDecision: true }) });
    });
  }
}
