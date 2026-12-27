import { TASK_POLICY, evaluate } from '@alpacawork/contract/task-policy';
/** Row facts: runtime and state times, attention beside another Run, and the kind of the reader's turn.
 * The index projects them for every row, including closed pages; the screen only words and clocks them. */
import { userTurn } from '@alpacawork/contract';
import { currentTransition, type ControlRunDTO, type PlacementDTO, type RowFacts, type TaskRowDTO } from '@alpacawork/contract/control';
import { isRunInTrouble, isRunStopped } from '@alpacawork/contract/run';
import type { ProjectedTaskSummary, ScreenAggregate } from './projection-contract.js';

type RowTask = Pick<TaskRowDTO, 'id' | 'state' | 'stateLog' | 'ball' | 'question'>;
type StateEntry = RowTask['stateLog'][number] | null;

const earliest = (times: (string | null)[]) => times.filter((at): at is string => !!at).map(Date.parse).sort((a, b) => a - b)[0] ?? null;

export interface RowPresentation {
  readonly running: boolean;
  readonly queued: boolean;
  readonly runningSince: number | null;
  readonly warning: RowFacts['warning'];
  readonly kind: RowFacts['kind'];
  readonly since: number | null;
  readonly hasReason: boolean;
}

function statusOf(task: RowTask, present: RowPresentation, workingBelow: number): RowFacts['status'] {
  const result = evaluate(TASK_POLICY.rowStatus, { state: task.state, running: present.running, troubled: present.warning !== null,
    queued: present.queued, below: workingBelow, since: present.since !== null, reason: present.hasReason });
  switch (result.code) {
    case 'own_running': return { kind: 'running', since: present.runningSince };
    case 'runtime_unclear': return { kind: 'unclear' };
    case 'queued': return { kind: 'queued' };
    case 'state_since': return { kind: 'since', at: present.since! };
    case 'not_started':
    case 'no_status': return null;
    default: throw new Error('Unlisted row status');
  }
}

/**
 * What waits on the reader, or why it stopped, as one word on the row: a stopped run's reason, else the kind of the
 * user's turn the ball says (a question, a review, or another reason, written out).
 * Null when neither.
 */
function kindOf(task: RowTask, runs: readonly ControlRunDTO[], error: StateEntry): RowFacts['kind'] {
  const turn = userTurn(task.ball), result = evaluate(TASK_POLICY.rowMeaning, { state: task.state, turn });
  switch (result.code) {
    case 'failure': {
      const run = runs.find(run => run.id === error?.runId);
      const errorCause = run?.errorCause;
      return { kind: 'stopped', failure: errorRunReason(run), ...errorCause ? { errorCause } : {} };
    }
    case 'question': return { kind: 'question' };
    case 'review': return { kind: 'review' };
    case 'user_followup': return { kind: 'followup', turn: turn! };
    case 'none': return null;
    default: throw new Error('Unlisted row meaning');
  }
}

/** The error record's Run is authoritative for both the row and its History event. */
export const errorRunReason = (run: ControlRunDTO | undefined): string =>
  run?.state === 'succeeded' ? 'no_report' : run?.reason ?? 'unknown';

/** An execution end owns its History row, including when it also caused a Task to enter error. */
export function historyRunKind(run: Pick<ControlRunDTO, 'state' | 'reason'> | undefined): 'error' | 'run_end' | null {
  if (!run) return null;
  if (isRunInTrouble(run.state)) return 'error';
  return isRunStopped(run) || run.state === 'cancelled' && run.reason === 'scope_invalidated' ? 'run_end' : null;
}

/** Why a Run's own History row says it ended: a stop before the Run began is said apart from one partway through. */
export const historyRunReason = (run: Pick<ControlRunDTO, 'state' | 'reason' | 'startedAt'>): string =>
  isRunStopped(run) && !run.startedAt ? 'stopped_before_start' : run.reason ?? run.state;

/** A row's own display facts, independent of the descendant aggregates. */
export function rowPresentation(task: RowTask, placements: readonly PlacementDTO[], runs: readonly ControlRunDTO[]): RowPresentation {
  const own = placements.filter(placement => placement.taskId === task.id && placement.active);
  const running = own.some(placement => placement.runtime.runningCount > 0);
  const reviewing = runs.find(run => run.state === 'needs_review' && own.some(placement => placement.id === run.placementId));
  const result = evaluate(TASK_POLICY.rowWarning, { unknown: own.some(placement => placement.runtime.displayState === 'unknown'),
    reviewing: !!reviewing, reason: reviewing?.reason ?? null });
  const warning = result.code === 'none' ? null : result.code as NonNullable<RowFacts['warning']>;
  const error = currentTransition({ state: 'error', stateLog: task.stateLog });
  const kind = kindOf(task, runs, error);
  const transition = currentTransition(task);
  const reasonAt = kind?.kind === 'stopped' ? error?.causeAt ?? error?.at
    : kind?.kind === 'followup' ? userTurn(task.ball)?.at : null;
  const since = reasonAt ?? transition?.causeAt ?? transition?.at ?? null;
  const runningSince = running ? earliest(runs.filter(run => run.state === 'running' && own.some(p => p.id === run.placementId))
    .map(run => run.startedAt)) : null;
  return { running, queued: own.some(p => p.runtime.queuedCount > 0), runningSince, warning, kind,
    since: since === null ? null : Date.parse(since), hasReason: !!reasonAt };
}

type AggregatedFacts = 'position' | 'goesOn' | 'ownGoesOn' | 'resumes';
export function projectRowFacts(row: RowTask, present: RowPresentation, runningBelow: number, workingBelow: number, runningRuns: number): Omit<RowFacts, AggregatedFacts> {
  return { status: statusOf(row, present, workingBelow), childrenRunning: runningBelow, warning: present.warning,
    runningRuns, kind: present.kind };
}

export function aggregateRowFacts({ row, rowPresentation, contribution }: ProjectedTaskSummary, aggregate: ScreenAggregate): RowFacts {
  const { id } = row;
  return { ...projectRowFacts(row, rowPresentation, aggregate.children(id)?.runningBelow ?? 0, aggregate.workingBelow(id), aggregate.runningRuns(id)),
    goesOn: aggregate.homeWork(id), ownGoesOn: contribution.homeWorking, resumes: contribution.resumes, position: aggregate.position(id) };
}
