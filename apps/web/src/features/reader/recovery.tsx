import { issueText } from '@/features/forms/problem-text';
import { canSendWrites, useConnection, workspaceWriteBasis } from '@/data/connection';
import { openInput } from '@/state/open-input';
import { useDialogStore } from '@/state/dialog-store';
import { useEffect, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { checkDirectIntent, resumeDirectIntents } from '@/data/direct-write';
import { useWorkspaceInfo } from '@/data/queries';
import { notify, recordFailure } from '@/lib/notify';
import { Trans } from 'react-i18next';
import { i18n } from '@alpacawork/i18n';
import { personalSettings } from '@alpacawork/contract';
import { ApiError, errorText, retryOf } from '@/data/client';
import { useViewStore } from '@/state/view-store';
import type { Departure } from './next-question';
import { writeCheckFailure, intentKeyParts, useCheckedHere, useWriteIntentStore, reloadedWrites, writeIntentFailure, seeWriteRefusal, type WriteIntent } from '@/data/write-intent';
import type { Task } from '@/data/types';
import { directNoticeTarget, onTaskOperationAdmission, ownsTaskNotice, taskNoticeSlot, type TaskOperation } from '@/data/task-notice-order';

/** The presentation of the current operation's result, including while its workspace is away. */
type Notice = { operation: TaskOperation; draw?: () => void; confirmation?: ReactNode };
const notices = new Map<string, Notice>();
const noticeId = ({ operationId }: TaskOperation) => `reader-operation:${operationId}`;
const inWorkspace = ({ root }: TaskOperation) => workspaceWriteBasis().root === root;

/** What the notice says was done: a card's answer, or Restore (a hold taken back). */
export type RecoveryAnswer = Departure['answer'] | 'restore';

function noticeFor(operation: TaskOperation) {
  const notice = notices.get(taskNoticeSlot(operation));
  return notice?.operation.operationId === operation.operationId ? notice : undefined;
}

function publishFailure(operation: TaskOperation, draw: () => void) {
  const notice: Notice = { operation, draw };
  notices.set(taskNoticeSlot(operation), notice);
  if (inWorkspace(operation)) draw();
}

onTaskOperationAdmission(operations => {
  for (const operation of operations) {
    const old = notices.get(taskNoticeSlot(operation));
    if (old) dismissRecovery(old.operation);
  }
});

/** A completed check says its confirmation once, in the same place as the question. */
export function clearRecovery(operation: TaskOperation) {
  const notice = noticeFor(operation);
  if (!notice || !ownsTaskNotice(operation)) return;
  const { confirmation } = notice;
  notice.draw = notice.confirmation = undefined;
  if (confirmation && inWorkspace(operation)) notify.success(confirmation, { id: noticeId(operation) });
  else notify.dismiss(noticeId(operation));
}

/** Delivery is known, but its outcome is not: keep the same event hidden until the coordinator's result. */
export function acknowledgeRecovery(operation: TaskOperation) {
  const notice = noticeFor(operation);
  if (!notice?.draw || !ownsTaskNotice(operation)) return;
  const { confirmation } = notice;
  notice.draw = notice.confirmation = undefined;
  if (confirmation && inWorkspace(operation)) notify.success(confirmation, { id: noticeId(operation), ongoing: true });
  else notify.suspend(noticeId(operation));
}

/** Ending the presentation leaves the admission in place. */
export function dismissRecovery(operation: TaskOperation) {
  if (noticeFor(operation)) notices.delete(taskNoticeSlot(operation));
  notify.dismiss(noticeId(operation));
}

function suspendRecovery(operation: TaskOperation) {
  const notice = noticeFor(operation);
  if (notice) notice.draw = notice.confirmation = undefined;
  notify.suspend(noticeId(operation));
}

function recoveryMessage(task: Pick<Task, 'id' | 'title'>, answer: RecoveryAnswer, kind: 'refused' | 'unknown' | 'confirmed') {
  const messages = {
    hold: [i18n.t('reader:recovery.refusedHold'), i18n.t('reader:recovery.unknownHold'), i18n.t('reader:recovery.confirmedHold')],
    restore: [i18n.t('reader:recovery.refusedRestore'), i18n.t('reader:recovery.unknownRestore'), i18n.t('reader:recovery.confirmedRestore')],
    send: [i18n.t('reader:recovery.refusedSend'), i18n.t('reader:recovery.unknownSend'), i18n.t('reader:recovery.confirmedSend')],
    done: [i18n.t('reader:recovery.refusedDone'), i18n.t('reader:recovery.unknownDone'), i18n.t('reader:recovery.confirmedDone')],
    stop: [i18n.t('reader:recovery.refusedStop'), i18n.t('reader:recovery.unknownStop'), i18n.t('reader:recovery.confirmedStop')],
  };
  return <Trans i18n={i18n} defaults={messages[answer][{ refused: 0, unknown: 1, confirmed: 2 }[kind]]} values={{ title: recoveryTitle(task) }}
    components={{ subject: <span />, title: <RecoveryTitle /> }} />;
}

/** A Task is named by its ID and the start of its title on one line, so what happened to it stays in sight. */
const recoveryTitle = (task: Pick<Task, 'id' | 'title'>) => `${task.id} ${task.title}`;
const RecoveryTitle = ({ children }: { children?: ReactNode }) =>
  <span data-recovery-title className="inline-block max-w-[16em] truncate align-bottom">{children}</span>;

/** A reason, ended as a sentence, then the next step: serve's reasons often have no closing stop of their own. */
export const withNextStep = (reason: string, next: string) => i18n.t('problem.withNext', {
  reason: /[.!?\u3002\uff01\uff1f]$/.test(reason) ? reason : `${reason}${i18n.t('problem.sentenceEnd')}`, next });

type RecoveryActions = { check?: () => void; reopen?: () => boolean; seen?: () => void };
export function readerFailure(operation: TaskOperation, task: Pick<Task, 'id' | 'title'>, answer: RecoveryAnswer, error: unknown, actions: RecoveryActions, displayReason?: string) {
  if (!ownsTaskNotice(operation)) return false;
  recordFailure(error, `reader ${answer}`);
  const retry = retryOf(error), reason = displayReason ?? errorText(error), next = i18n.t(`problem.retry.${retry}`);
  // The notice has a button for opening the latest state or checking the result.
  const own = error instanceof ApiError && error.code === 'restore_changed' || retry === 'reread' || retry === 'check';
  const detail = reason === next || own ? reason || next : withNextStep(reason, next);
  const kind = retry === 'check' ? 'unknown' : 'refused';
  showReaderFailure(operation, task, answer, kind, recoveryMessage(task, answer, kind), detail, actions);
  return true;
}

export function readerSubmissionEnded(operation: TaskOperation, task: Pick<Task, 'id' | 'title'>, answer: RecoveryAnswer, end: 'cancelled' | 'closed', reopen: () => boolean) {
  if (!ownsTaskNotice(operation)) return;
  const message = <Trans i18n={i18n} i18nKey={`reader:recovery.${end}`} values={{ title: recoveryTitle(task) }} components={{ title: <RecoveryTitle /> }} />;
  showReaderFailure(operation, task, answer, 'refused', message, '', { reopen });
}

function showReaderFailure(operation: TaskOperation, task: Pick<Task, 'id' | 'title'>, answer: RecoveryAnswer,
  kind: 'unknown' | 'refused', message: ReactNode, detail: string, { check, reopen, seen }: RecoveryActions) {
  const id = noticeId(operation), unknown = kind === 'unknown';
  const current = () => {
    const notice = noticeFor(operation);
    return notice?.draw === draw && inWorkspace(operation) && ownsTaskNotice(operation) ? notice : undefined;
  };
  const draw = () => {
    // A definitive result is a new event after an unknown result, even when the person hid the unknown result.
    if (!unknown) notify.end(id);
    notify.error(message, { id, ongoing: unknown, detail,
      closed: unknown ? undefined : () => {
        if (!current()) return;
        dismissRecovery(operation);
        seen?.();
      },
      action: unknown ? check && { label: i18n.t('reader:recovery.check'), run: () => {
        const notice = current();
        if (!notice) return;
        notice.confirmation = recoveryMessage(task, answer, 'confirmed');
        check();
      } } : {
        label: i18n.t('reader:recovery.latest'),
        run: () => {
          if (!current()) return;
          if (useDialogStore.getState().dialog?.kind === 'input' || reopen && !reopen()) {
            showReaderFailure(operation, task, answer, kind, message, i18n.t('ui:coordinatorCard.takeBackHint'), { reopen, seen });
            return;
          }
          if (!reopen) useViewStore.getState().openTask(task.id, { reader: true });
          dismissRecovery(operation);
          seen?.();
        },
      },
    });
  };
  publishFailure(operation, draw);
}

/** Fixed direct requests outlive their originating row/dialog. The existing notice is their check entrance. */
/**
 * What a write whose result is unknown is called where a person reads it: a Task by its ID; a personal setting by the
 * name its row shows (its registered label, in the language now); a write about no Task (the server's settings) as
 * the settings. One rule for every setting: the stored label is the setting's key, never shown as it is.
 */
export function recoverySubject(recovery: NonNullable<WriteIntent['recovery']>) {
  if (recovery.response === 'personal') {
    const definition = personalSettings.find((item) => item.key === recovery.label);
    if (definition) return i18n.t(definition.labelKey, { ns: 'panels' });
  }
  return recovery.label || i18n.t('chrome:appBar.settings');
}

export function useDirectWriteRecovery() {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  useEffect(() => {
    let active = true;
    // The check callback publishes its terminal result before notify releases its event.
    const checking = new Set<string>();
    type State = ReturnType<typeof useWriteIntentStore.getState>;
    /** The one place an unknown result is said. The notice it replaces while checking is this press's to end, whatever comes back. */
    const publishUnknown = (key: string, entry: WriteIntent, recovery: NonNullable<WriteIntent['recovery']>) => {
      const id = `write-intent:${entry.operationId}`;
      const subject = recoverySubject(recovery);
      const failure = writeCheckFailure(root, entry.operationId);
      // Only the write owner settles the operation; hiding its notification does not unlock submission.
      notify.error(i18n.t('forms:writeFailure.checkWhich', { subject }), {
        id, ongoing: true,
        detail: failure?.displayMessage ?? i18n.t('forms:writeFailure.operationUnconfirmed'),
        action: !failure ? { label: i18n.t('reader:recovery.check'), run: () => {
          checking.add(id);
          notify.pending(i18n.t('forms:draft.checking'), { id, ongoing: true });
          void checkDirectIntent(client, key).then(() => {
            if (!active) return;
            notify.success(i18n.t('forms:writeResult.confirmed', { subject }), { id });
          }, error => {
            if (!active) return;
            const now = useWriteIntentStore.getState().entries[key];
            // Still unknown, by a new attempt or because the check could not begin: the same question stands.
            if (now?.status === 'unconfirmed') { publishUnknown(key, now, recovery); return; }
            // A definite refusal permits a new operation, and is said by the observer when it reports every outcome.
            if (recovery.outcomes !== 'all') notify.failure(error, { id, about: `check ${recovery.label}` });
          }).finally(() => { checking.delete(id); });
        } } : undefined,
      });
    };
    const observe = (state: State, before?: State) => {
      if (!before || state.unavailable !== before.unavailable) {
        if (state.unavailable) notify.error(i18n.t('forms:draft.storageUnavailable'), { id: 'write-intent-storage', ongoing: true });
        else notify.dismiss('write-intent-storage');
      }
      // Notifications consume store transitions, not React renders of the page frame.
      for (const [key, entry] of Object.entries(before?.entries ?? {})) {
        if (intentKeyParts(key).root === root && state.entries[key]?.operationId !== entry.operationId) {
          notify.dismiss(`write-intent:${entry.operationId}`);
          if (entry.reader) dismissRecovery(directNoticeTarget(root, entry.reader.taskId, entry.operationId));
        }
      }
      for (const [key, entry] of Object.entries(state.entries)) {
        // Storage availability changes the check offered by an unknown record, not any settled result.
        if (entry === before?.entries[key] && (entry.status !== 'unconfirmed' || state.unavailable === before?.unavailable)) continue;
        if (intentKeyParts(key).root !== root) continue;
        if (entry.reader) {
          const reader = entry.reader, operationId = entry.operationId, operation = directNoticeTarget(root, reader.taskId, operationId);
          if (entry.seen || entry.status === 'cancelled') { dismissRecovery(operation); continue; }
          if (!ownsTaskNotice(operation)) continue;
          if (useCheckedHere.getState()[key] || entry.status === 'unconfirmed' && reloadedWrites.has(key)) {
            suspendRecovery(operation);
            continue;
          }
          if (entry.status === 'confirmed') clearRecovery(operation);
          else if (entry.status !== 'pending' && entry.status !== 'waiting') {
            const unavailable = entry.status === 'unconfirmed' && writeCheckFailure(root, operationId);
            const task = { id: reader.taskId, title: reader.title };
            const error = unavailable || writeIntentFailure(entry)
              || new ApiError(i18n.t('forms:writeFailure.operationUnconfirmed'), 'network_error', 'check');
            readerFailure(operation, task, reader.recovery, error, {
              check: unavailable ? undefined : () => {
                const beforeCheck = useWriteIntentStore.getState();
                void checkDirectIntent(client, key).catch(() => {
                  // If the check could not start, there is no transition to say why it is still unknown.
                  if (active && useWriteIntentStore.getState() === beforeCheck) observe(beforeCheck);
                });
              },
              reopen: () => {
                useViewStore.getState().openTask(task.id, { reader: true });
                openInput({ form: 'report', taskId: task.id, answerCard: null });
                return true;
              },
              seen: () => seeWriteRefusal(key, operationId),
            });
          }
          continue;
        }
        if (entry.status === 'unconfirmed' && reloadedWrites.has(key)) { notify.suspend(`write-intent:${entry.operationId}`); continue; }
        if (entry.status === 'cancelled') { notify.dismiss(`write-intent:${entry.operationId}`); continue; }
        const id = `write-intent:${entry.operationId}`;
        const recovery = entry.recovery;
        if (recovery?.outcomes === 'all' && (entry.status === 'refused' || entry.status === 'conflict')) {
          if (useCheckedHere.getState()[key]) { notify.suspend(id); continue; }
          const failure = entry.failure;
          if (!failure || failure.retry === 'check') { notify.dismiss(id); continue; }
          if (before?.entries[key] === entry || !before) continue;
          notify.failure(writeIntentFailure(entry)!, {
            id, about: `saved ${recovery.label}`,
            ...(failure.issues?.length ? { detail: [recoverySubject(recovery), ...failure.issues.map(issueText)].join(' ') } : {}),
            action: { label: i18n.t('reader:recovery.latest'), run: () => {
              if (useDialogStore.getState().dialog) return;
              const { operation, about: task } = intentKeyParts(key);
              if (operation === 'project/new') useDialogStore.getState().openProject();
              else if (operation === 'task/archive' && task) useDialogStore.getState().openProject(task);
              else if (task && (operation === 'move' || operation === 'responsible')) openInput({ form: operation, taskId: task });
            } },
          });
          continue;
        }
        if (entry.status !== 'unconfirmed') {
          if (entry.status !== 'pending' && entry.status !== 'waiting' && !checking.has(id)) notify.dismiss(id);
          continue;
        }
        // A dialog showing this same check (its own Check) says it there; the toast comes when it closes.
        if (recovery && useCheckedHere.getState()[key]) { notify.suspend(id); continue; }
        if (recovery) publishUnknown(key, entry, recovery);
      }
    };
    const unsubscribe = useWriteIntentStore.subscribe(observe);
    const unsubscribeHere = useCheckedHere.subscribe(() => observe(useWriteIntentStore.getState()));
    const resume = () => {
      if (!canSendWrites({ ...workspaceWriteBasis(), root })) return;
      // Consuming deferred checks also ends their notification hold. A check refused before it
      // starts (missing identity or unavailable storage) leaves no write transition to observe.
      if (resumeDirectIntents(client, root)) observe(useWriteIntentStore.getState());
    };
    const unsubscribeConnection = useConnection.subscribe(resume);
    resume();
    // Send results already received in this tab remain available on a return to their workspace.
    for (const notice of notices.values()) {
      if (notice.operation.root === root && ownsTaskNotice(notice.operation)) notice.draw?.();
    }
    observe(useWriteIntentStore.getState());
    return () => {
      active = false;
      unsubscribe(); unsubscribeHere(); unsubscribeConnection();
      // What a workspace's writes say goes with it: a notice left behind would open a task of the same ID in the next.
      for (const [key, entry] of Object.entries(useWriteIntentStore.getState().entries)) {
        if (intentKeyParts(key).root !== root) continue;
        notify.dismiss(`write-intent:${entry.operationId}`);
        if (entry.reader) dismissRecovery(directNoticeTarget(root, entry.reader.taskId, entry.operationId));
      }
      for (const notice of notices.values()) {
        if (notice.operation.root === root) notify.suspend(noticeId(notice.operation));
      }
      notify.dismiss('write-intent-storage');
    };
  }, [root, client]);
}
