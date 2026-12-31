import type { ReactNode } from 'react';
import { WaitingStatus } from './WaitingStatus';
import { WorkMark } from '@/features/people/RunSteps';
import { SoonRing } from './SoonRing';
import { i18n } from '@alpacawork/i18n';
import { notify } from '@/lib/notify';
import { useTranslation } from "react-i18next";
import { useWriteDisabled } from "@/data/queries";
import { useSteadySend } from '@/data/send-wait';
import { draftKey, useDraftStore } from "@/features/forms/draft-store";
import { recordFailure } from '@/lib/notify';
import { useConversation } from "./coordinator";
import { canTakeBack, takeBack, cancelUnsent, useOutbox } from "./editor/outbox";
import { focusCoordinator } from "./editor/draft";
import { localDeliveryText } from './delivery-copy';
import type { LocalTurn } from "./shown";
import { LINE_ACTION } from './delivery-presentation';
import { cn } from '@/lib/utils';

/** Takes a message back within its grace, its words into the input, and goes there. */
export function CancelUnsent({ turn, className, children }: { turn: LocalTurn; className: string; children: ReactNode }) {
  const root = useConversation(state => state.root);
  const conversationId = useConversation(state => state.conversation?.id);
  const cancel = () => {
    try {
      if (cancelUnsent(root, turn.id) !== 'cancelled') return;
      takeBack(root, turn.id, conversationId ? draftKey(root, 'coordinator', conversationId) : null);
      focusCoordinator();
    } catch (error) { notify.failure(error, { about: 'cancel unsent message' }); }
  };
  return <button type="button" data-coordinator-cancel-unsent className={className} onClick={cancel}>{children}</button>;
}

/** Each action follows the outbox's fixed request and last intent, independent of where the row is drawn. */
export function LocalOutcome({ turn, cancellation = 'inline' }: { turn: LocalTurn; cancellation?: 'inline' | 'external' }) {
  const { t } = useTranslation("ui");
  const steady = useSteadySend(useWriteDisabled(), () => turn.stage);
  const root = useConversation(state => state.root);
  const conversationId = useConversation(state => state.conversation?.id);
  const destination = conversationId ? draftKey(root, 'coordinator', conversationId) : null;
  const back = useDraftStore(state => (turn.stage === "refused" || turn.stage === 'cancelled') && canTakeBack(state.entries, root, turn.id, destination));
  const inlineCancellation = cancellation === 'inline';
  if (turn.stage === 'waiting') return <div role="status" className="flex min-w-0 items-center gap-1.5 text-muted"><SoonRing until={turn.due} />
    <span className="cap-box">{t('coordinatorCard.soon')}</span>
    {inlineCancellation && <CancelUnsent turn={turn} className={cn(LINE_ACTION, 'flex h-lh flex-none items-center')}><span className="cap-box">{i18n.t('undo.toast.undo')}</span></CancelUnsent>}</div>;
  const text = localDeliveryText(turn, t);
  const withdraw = async () => {
    try { await useConversation.getState().messageAction('withdraw', turn.id); }
    catch (error) { recordFailure(error, 'coordinator withdraw'); }
  };
  if (turn.stage === "sending") return <span role="status" data-coordinator-posting className="inline-flex min-h-lh items-center gap-1.5 text-muted"><WorkMark className="text-accent" /><span className="cap-box">{text}</span></span>;
  const withdrawButton = inlineCancellation && <button type="button" data-coordinator-withdraw disabled={turn.stage === 'unknown' && steady.disabled} className={LINE_ACTION}
    onClick={turn.stage === 'unknown' ? steady.press(() => void withdraw()) : () => void withdraw()}>{t('coordinatorCard.withdraw')}</button>;
  if (turn.stage === 'queued') return <WaitingStatus>{text}{withdrawButton}</WaitingStatus>;
  if (turn.stage === 'unknown') return <div role="alert" className="text-warn">{text}
    {turn.last !== 'withdraw' && !turn.blocked && <button type="button" data-coordinator-resend disabled={steady.disabled} className={LINE_ACTION} onClick={steady.press(() => void useOutbox.getState().resend?.(turn.id))}>{t("coordinatorCard.resend")}</button>}
    {withdrawButton}</div>;
  const takeBackButton = <button type="button" data-coordinator-take-back disabled={!back} title={back ? undefined : t("coordinatorCard.takeBackHint")} className={LINE_ACTION}
    onClick={() => { if (takeBack(root, turn.id, destination)) focusCoordinator(); }}>{t("coordinatorCard.takeBack")}</button>;
  if (turn.cancelled) return <div role="status" className="text-muted">{text}{takeBackButton}</div>;
  return <div role="alert" className={`${turn.stage === 'cancelled' ? 'text-muted' : 'text-error'} [overflow-wrap:anywhere]`}>{text}{takeBackButton}</div>;
}
