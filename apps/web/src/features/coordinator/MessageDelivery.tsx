import { countUse } from '@/features/telemetry/count';
import { WorkMark } from '@/features/people/RunSteps';
import { WaitingStatus } from './WaitingStatus';
import { useDeliverySurface } from './delivery-notice';
import { useToolsHere } from './task-action-slot';
import type { ReactNode } from 'react';
import { outgoingKey, outgoingCancellation, outgoingFinished, useOutbox } from './editor/outbox';
import { useDraftStore } from '@/features/forms/draft-store';
import { useTranslation } from 'react-i18next';
import { recordFailure } from '@/lib/notify';
import { Icon } from '@/components/ui/icon';
import { useWriteDisabled } from '@/data/queries';
import { useSteadySend } from '@/data/send-wait';
import { useActionFocus } from './use-action-focus';
import { useConversation } from './coordinator';
import { useShownConversation, type LocalTurn, type SentTurn } from './shown';
import { deliveryLine, deliveryOf } from './delivery-line';
import { LocalOutcome } from './LocalOutcome';
import { cn } from '@/lib/utils';
import { STATE_LINE, STATE_ROOM } from './delivery-presentation';

/** One sent message's status and actions, wherever that message is drawn. */
export function MessageDelivery({ turn, local, children, panel = false }: { turn: SentTurn; local?: LocalTurn; children?: ReactNode; panel?: boolean }) {
  const { t } = useTranslation('ui');
  const shown = useShownConversation();
  const focus = useActionFocus();
  const root = useConversation(state => state.root);
  const conversationId = useConversation(state => state.conversation?.id ?? '');
  const key = outgoingKey(root, turn.id);
  const entry = useDraftStore(state => state.entries[key]);
  const live = useOutbox(state => state.live);
  const delivery = deliveryOf(turn, local, { root, conversationId, entries: entry ? { [key]: entry } : {}, live, shown });
  const { outcome, control } = delivery, line = deliveryLine(turn, local, delivery);
  const steady = useSteadySend(useWriteDisabled(), () => control);
  const visible = useToolsHere(false);
  useDeliverySurface(root, panel || visible, outcome && !outgoingFinished(outcome) ? turn.id : undefined, outcome?.last === 'withdraw' ? 'withdrawal-unknown' : 'delivery');
  const mode = outgoingCancellation(root, turn.id);
  const act = async (action: "withdraw" | "send-now") => {
    try {
      const work = () => useConversation.getState().messageAction(action, turn.id);
      if (action === 'send-now') countUse('coord.sendNow');
      if (action === 'send-now') await shown.press(turn.id, action, work); else await work();
    } catch (error) { recordFailure(error, `coordinator queue ${action}`); }
  };
  const inlineCancellation = !panel && (outcome?.stage === 'waiting' || outcome?.stage === 'unknown');
  // Sent now, it is handed to the work under way: under the message it says "Sending…" as any message on its way does, with
  // nothing to take back (the panel's compact row keeps its own control table).
  const withdrawHere = !inlineCancellation && (panel ? ['requested', 'send-now', 'cancel'] : ['send-now', 'cancel']).includes(control);
  const buttons = control === 'send-now' || withdrawHere;
  // What the message is doing on its way, said once wherever its row is drawn.
  // On its way it shows the same mark as the work it goes to, in the same box, in the accent until someone is at work on
  // it: as the work begins only the words and the colour change.
  const words = control === 'withdrawing' || control === 'handing' || control === 'requested'
    ? <span role="status" title={control === 'requested' ? t('coordinatorCard.sendNowHint') : undefined} className="inline-flex min-h-lh items-center gap-1.5 text-muted">
      <WorkMark className="text-accent" /><span className="cap-box">{control === 'withdrawing' ? t('coordinatorCard.withdrawing') : t('coordinatorCard.posting')}</span></span> : null;
  const status = outcome && (!panel || ['unknown', 'refused', 'cancelled'].includes(outcome.stage))
    ? <LocalOutcome turn={outcome} cancellation={inlineCancellation ? 'inline' : 'external'} /> : null;
  // At work, what the work is doing and for how long is the turn's own work (TurnWork), drawn beside this line.
  if (!panel && (line.kind === 'working' || line.kind === 'none')) return null;
  const content = <>
    {panel ? <div className="min-w-0 flex-1">{children}{status}</div> : status}
    {!panel && line.kind === 'waiting' && <WaitingStatus>{t('coordinatorCard.queuedLocally')}</WaitingStatus>}
    {/* Under a message its state is said in the conversation's own words at its states' size, from the reply's edge (as "Working on it…" is);
        the panel's compact row says it among its controls. */}
    {!panel && line.kind === 'moving' && words}
    {/* Its buttons say their words at the line's size and in its quiet tone (the ink comes under the pointer), a worded one
        underlined as the line's other worded actions (LINE_ACTION) so it reads as one without a pointer, keep a finger's
        height without moving the line's words (on a phone they take the line's own box, their words level with its), and
        stand the line's one gap apart. The panel's compact row keeps its small type. */}
    {(!outcome || !outgoingFinished(outcome)) && (panel ? !!words || buttons : buttons) && <span {...focus} data-coordinator-row-control={control}
      className={cn("flex min-h-7 flex-none items-center gap-x-2 whitespace-nowrap narrow:min-h-11", panel ? "text-xs" : "-my-[calc((--spacing(7)-1lh)/2)] narrow:-mt-(--press-up) narrow:-mb-(--press-down) narrow:*:pt-(--half-leading)")}>
      {panel && words && <span className="px-1.5">{words}</span>}
      {control === 'send-now' && <button type="button" data-coordinator-send-now data-action-focus-target="send-now" disabled={steady.disabled} title={t("coordinatorCard.sendNowHint")}
          onClick={steady.press(() => void act("send-now"))} className={cn("group/send-now inline-flex h-7 items-center gap-1 rounded-control px-1.5 hover:bg-hover disabled:opacity-40 narrow:h-11", !panel && "text-muted hover:text-ink")}>
          <Icon name="up" className="size-3.5" /><span className={cn("cap-box", !panel && "underline decoration-line underline-offset-3 group-hover/send-now:decoration-ink group-disabled/send-now:no-underline")}>{t("coordinatorCard.sendNow")}</span></button>}
      {withdrawHere && <button type="button" data-coordinator-withdraw data-action-focus-target="withdraw" aria-label={t("coordinatorCard.withdraw")} title={t("coordinatorCard.withdraw")}
        disabled={mode === 'server' && steady.disabled} onClick={mode === 'server' ? steady.press(() => void act("withdraw")) : () => void act("withdraw")}
        className="grid size-7 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink disabled:opacity-40 narrow:size-11">
        <Icon name="close" className="size-3.5" /></button>}
    </span>}
  </>;
  // Under a message its state is a line beside it, placed as the work line that follows it is (STATE_LINE).
  return panel ? <div className="contents">{content}</div>
    : <div className={STATE_ROOM}><div className={cn(STATE_LINE, "flex flex-wrap items-center gap-x-3")}>{content}</div></div>;
}
