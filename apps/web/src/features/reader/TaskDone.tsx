import { useTranslation } from 'react-i18next';
import { userTurn } from '@alpacawork/contract';
import { isRunMoving } from '@alpacawork/contract/run';
import { Icon } from '@/components/ui/icon';
import { useReaderPeople, useWriteDisabled } from '@/data/queries';
import type { Task } from '@/data/types';
import { markTool, useRowTool, useTaskActionSlot, type ActionLook } from '@/features/coordinator/task-action-slot';
import { crewOf } from '@/domain/people';
import { stateChoices } from '@/domain/tasks';
import { cn } from '@/lib/utils';
import { readerActionsHeld } from './departure';
import { useReaderCard } from './next-question';
import { useShownTaskVersion, useTaskReport } from './use-task-report';
import { useSteadyControl } from '@/lib/steady-control';

/** Whether the server offers this Task's completion: where Done stands, a review or an answer alike. */
export const canComplete = (task: Task) => stateChoices(task).includes('approve');

/** A Task the person is asked to review, and can still approve. */
export const awaitsReview = (task: Task) => canComplete(task) && userTurn(task.ball)?.reason === 'review';

/** Completion consumes the server's candidates; review identity remains awaitsReview's. */
function useDoneAction(task: Task) {
  const people = useReaderPeople(task.id);
  const disabled = useWriteDisabled(task.id);
  const head = crewOf(task.id, people).responsible?.headRunId;
  const run = head ? people.runs.get(head) : undefined;
  return { people, ready: !disabled && canComplete(task)
    && !(run && isRunMoving(run.state)) };
}

/**
 * Done completes the task directly, with the original Task's versions
 * (useTaskReport); another Task's reader stays put. It is a tool in the conversation's action row (TaskActions).
 * On its way it turns its mark; accepted, it turns green until the finished task takes it away. Neither takes a second
 * press, nor does a press while the answered reader is leaving (it would land on the next task). A refusal is told where
 * every report's failure is (the recovery notices), and Done can be pressed again. So can a Done whose result is not
 * known: it is not on its way, so it does not turn, and a press asks again (useTaskReport's complete).
 * A short wait (the task read again, serve reached again) does not dim it (useSteadyControl); a press in one goes once
 * the wait ends, unless the task shown has changed under it.
 */
export function ReviewApprove({ task, look }: { task: Task; look: ActionLook | "secondary" }) {
  const { t } = useTranslation('ui');
  const { people, ready: doneReady } = useDoneAction(task);
  const card = useReaderCard();
  const report = useTaskReport(task, people, card);
  const ready = report.completeReady && doneReady;
  const version = useShownTaskVersion(task.id);
  const steady = useSteadyControl(!ready, () => version);
  const tool = useRowTool();
  const inThread = useTaskActionSlot(state => state.inThread);
  const sending = report.completion === 'pending';
  const accepted = report.completion === 'confirmed';
  // Fill the mark on a phone and the labeled action in the conversation's foot.
  const className = look === 'mark' || (inThread && look !== "secondary")
    ? cn(tool, look === 'mark' && markTool, "border-ink bg-ink text-lit hover:bg-ink/85 hover:text-lit",
      accepted && "border-done bg-done disabled:opacity-100")
    : cn(tool, accepted && "border-done text-done disabled:opacity-100");
  return <button type="button" data-task-done data-sending={sending || undefined} data-accepted={accepted || undefined}
    aria-label={t('coordinatorCard.complete')} title={t('coordinatorCard.completeHint', { id: task.id })} aria-busy={sending || undefined}
    disabled={steady.disabled || sending || accepted} className={className}
    onClick={steady.press(() => { if (!readerActionsHeld()) void report.complete(); })}>
    <Icon name={sending ? 'pending' : 'check'} className={cn("size-4 flex-none", sending && "animate-spin")} />{look !== 'mark' && <span className="cap-box">{t('coordinatorCard.done')}</span>}
  </button>;
}
