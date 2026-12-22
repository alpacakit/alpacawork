import { useDeliverySurface } from './delivery-notice';
import { ROW_GIVES_WAY, useToolsHere } from './task-action-slot';
import { CancelUnsent } from './LocalOutcome';
import { LINE_ACTION } from './delivery-presentation';
import { i18n } from '@alpacawork/i18n';
import { SoonRing } from './SoonRing';
import { isOutgoingIn, latestOutgoing, outgoingFinished, useOutbox } from './editor/outbox';
import { localDeliveryText } from './delivery-copy';
import { deliveryLine, deliveryLineWords, deliveryOf, type DeliveryFacts, type DeliveryLine } from './delivery-line';
import { useChatArrival } from "@/state/chat-arrival";
import { passedOn } from "@/domain/handed-over";
import { taskIndex, useTask } from "@/data/queries";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { useCurrentReader } from "@/state/view-store";
import { sameValue } from "@/domain/history-rows";
import { useDraftStore } from '@/features/forms/draft-store';
import { useShallow } from 'zustand/react/shallow';
import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { useConversation } from "./coordinator";
import { useShownConversation, type SentTurn, type Shown } from "./shown";
import { firstSentence } from "./foot";
import { coordinatorErrorReason, useWorkingFor, useWorkingWords } from "./parts";
import { UnreadMark } from "./unread-mark";

/** Shared pill frame for the folded coordinator status button and its phone loading skeleton. */
export const COORDINATOR_PILL_FRAME = "flex h-9 max-w-full items-center gap-2 rounded-full border border-lit-line bg-raised pr-3.5 pl-3 text-sm shadow-float";

/**
 * What the conversation says last while it is folded: what the open conversation says under its latest message at work
 * or on its way, from the same decision (deliveryLine), or its last turn's own words (its answer's first sentence, or that
 * it failed or was stopped), unread until its end has been on screen (`read`: read-boundary).
 * Said by the one way into the folded conversation over the input (LastWordsPill).
 */
/** `saying`: what it says while running: that it thinks, or what it passes on to which tasks. */
type LastWords = { running: true; said: null; unread: false; saying: ReactNode; waiting?: never }
  | { running: false; said: string | null; unread: boolean; waiting?: boolean; saying?: never };
type Speaking = { turn: SentTurn; line: DeliveryLine };
/**
 * The message the folded line speaks for: the latest whose line says more than that it waits; else the latest waiting
 * (a message waiting behind work leaves the line to the work, and the waiting count beside it says it waits).
 */
function speaking(shown: Shown, facts: DeliveryFacts): Speaking | undefined {
  const rows = [...shown.thread.filter(turn => turn.status === 'running' || turn.status === 'queued' || turn.status === 'sending').map(turn => ({ turn, local: undefined })),
    ...shown.tail.map(row => row.kind === 'local' ? { turn: row.turn, local: row.turn } : { turn: row.turn, local: undefined })]
    .filter(({ local }) => !local || !outgoingFinished(local) && local.stage !== 'waiting');
  const lines = rows.map(({ turn, local }) => ({ turn, line: deliveryLine(turn, local, deliveryOf(turn, local, facts)) })).filter(({ line }) => line.kind !== 'none');
  return lines.filter(({ line }) => !waits(line)).at(-1) ?? lines.at(-1);
}
const waits = (line: DeliveryLine) => line.kind === 'waiting' || line.kind === 'outcome' && line.turn.stage === 'queued';
type Passed = ReturnType<typeof passedOn>;
function lastWords(shown: Shown, now: Speaking | undefined, passed: Passed, read: boolean, working: string, t: TFunction<'ui'>): LastWords {
  const mine = latestOutgoing(shown.local);
  const last = shown.thread.at(-1);
  // The last turn's own words: its answer's first sentence, or that it failed or was stopped (not an older answer).
  const answer = !last ? null : last.status === "succeeded" ? last.answer ? firstSentence(last.answer) : null
    : last.status === "failed" ? t("coordinatorCard.failed", { reason: coordinatorErrorReason(last) }) : null;
  const unread = !read && !!answer;
  if (now) {
    const words = deliveryLineWords(now.line, t) ?? '';
    // A message on its way or at work says what it is still passing on; else `otherwise`. The seconds are counted
    // at work alone, as the line at work counts them: before serve holds it, the message has only its sender's time.
    const onItsWay = (otherwise: string, since?: string) => passed ? <PassingOn {...passed} at={since} /> : otherwise;
    if (now.line.kind === 'working') return { running: true, said: null, unread: false, saying: onItsWay(working, now.turn.at) };
    // An answer not read yet stays the notice over a message that only waits.
    if (waits(now.line)) return unread ? { running: false, said: answer, unread } : { running: false, said: words, unread: false, waiting: true };
    if (now.line.kind === 'outcome' && now.line.turn.stage !== 'sending') return { running: false, said: words, unread: true };
    const withdrawing = now.line.kind === 'moving' && now.line.key === 'coordinatorCard.withdrawing';
    return { running: true, said: null, unread: false, saying: withdrawing ? words : onItsWay(words) };
  }
  // A send that did not go, when nothing is under way, is the conversation's last word.
  if (mine) return { running: false, said: localDeliveryText(mine, t), unread: true };
  return { running: false, said: answer, unread };
}
/** The message the folded line takes back while in its grace (nothing else of the conversation's stands beside it then). */
export function useSoon() {
  const mine = latestOutgoing(useShownConversation().local);
  return mine?.stage === 'waiting' ? mine : undefined;
}
function useLastWords(): LastWords {
  const { t } = useTranslation("ui");
  const shown = useShownConversation();
  const root = useConversation(state => state.root);
  const conversationId = useConversation(state => state.conversation?.id ?? '');
  // Only this conversation's sends: an input edit changes drafts too.
  const entries = useDraftStore(useShallow(state => Object.fromEntries(Object.entries(state.entries).filter(([key]) => isOutgoingIn(key, root)))));
  const live = useOutbox(state => state.live);
  const now = speaking(shown, { root, conversationId, entries, live, shown });
  const working = useWorkingWords(now?.line.kind === 'working' ? now.turn : undefined);
  const open = useCurrentReader(reader => reader.task);
  const passed = useWorkspaceSelector(data => now ? passedOn(now.turn, taskIndex(data.tasks).byId, open) : null, sameValue);
  const read = useConversation(state => state.read);
  return lastWords(shown, now, passed, read, working, t);
}
/**
 * What is being passed on, to which tasks (none for an answer to the task open), and at work the seconds since it was
 * sent (`at`).
 * Short of room, the words around give way; the task numbers and the seconds stay whole.
 */
function PassingOn({ kind, tasks, at }: NonNullable<Passed> & { at: string | undefined }) {
  const { t, i18n } = useTranslation("ui");
  const named = tasks.length > 2 ? t("coordinatorCard.passingOn.andMore", { task: tasks[0], count: tasks.length - 1 })
    : new Intl.ListFormat(i18n.resolvedLanguage).format(tasks);
  const slot = "\uFFFC";
  const [before, after] = t(`coordinatorCard.passingOn.${tasks.length ? kind : "answerHere"}`, { tasks: slot }).split(slot);
  const [, seconds] = useWorkingFor(at, slot).split(slot);
  return <span className="flex min-w-0 items-baseline">
    <span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">{before}</span>
    <bdi className="shrink-0 whitespace-nowrap">{named}</bdi>
    <span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">{after}</span>
    <span className="shrink-0 whitespace-pre">{seconds}</span>
  </span>;
}

/** Keep both sides of the translated title intact, including verbs that follow the title. */
function TitledLine({ line, title, id }: { line: "created" | "started"; title: string; id: string }) {
  const { t } = useTranslation("tree");
  const slot = "￼";
  const [before, after] = t(`home.${line}`, { title: slot }).split(slot);
  return <>
    <span className="shrink-0 whitespace-pre">{before}</span>
    <bdi className="min-w-0 truncate">{title}</bdi>
    <span className="shrink-0 whitespace-pre">{after}</span>
    <bdi className="ms-1 shrink-0 whitespace-nowrap">{id}</bdi>
  </>;
}

/** A finger's press just under the pill still lands, as on the tools beside it. */
const TOUCH_BELOW = "relative pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:top-0 pointer-coarse:before:-bottom-2 pointer-coarse:before:content-['']";
/**
 * The one way into the folded conversation: always over the input's left end while the conversation is folded,
 * the input up or down to its one line (`style` places it), saying what the conversation says last with its mark: a
 * blue dot pulsing while it thinks, the conversation's mark with its not-yet-read point on an answer not read yet
 * (UnreadMark), the same mark without the point beside an answer read; with nothing said yet, where it opens. A press
 * opens the conversation.
 */
export function LastWordsPill({ style }: { style: CSSProperties }) {
  const { t } = useTranslation("ui");
  const { running, said, unread, saying, waiting } = useLastWords();
  const soon = useSoon();
  const arrival = useChatArrival();
  const task = useTask(arrival?.id);
  const root = useConversation(state => state.root);
  const mine = latestOutgoing(useShownConversation().local);
  useDeliverySurface(root, useToolsHere(true), mine && !outgoingFinished(mine) ? mine.id : undefined, mine?.last === 'withdraw' ? 'withdrawal-unknown' : 'delivery');
  // Within the grace it says that the message goes soon, as the open conversation's line does, and only the word
  // beside it takes the message back: the rest of the pill, the space before that word included, opens the conversation
  // as at any other time. Short of room, its words give way and the word that takes it back stays whole; nothing that
  // only waits stands beside it (useSoon).
  if (soon) return <div data-coordinator-pill data-coordinator-pill-split="" data-coordinator-pill-state="waiting" style={style}
    className={cn(ROW_GIVES_WAY, "pointer-events-auto relative flex h-9 max-w-full items-center rounded-full border border-lit-line bg-raised text-sm shadow-float")}>
    <button type="button" data-coordinator-expand title={t('coordinatorCard.expand')} onClick={() => useConversation.getState().setExpanded(true)}
      className={cn(TOUCH_BELOW, "flex h-full min-w-0 items-center gap-2 rounded-l-full px-3 text-muted hover:bg-hover")}>
      <SoonRing until={soon.due} /><span role="status" className="min-w-0 cap-truncate">{t('coordinatorCard.soon')}</span></button>
    <CancelUnsent turn={soon} className={cn(LINE_ACTION, TOUCH_BELOW, 'ml-0 flex h-full flex-none items-center rounded-r-full pl-2.5 pr-3.5 hover:bg-hover')}><span className="cap-box">{i18n.t('undo.toast.undo')}</span></CancelUnsent>
  </div>;
  const state = arrival && task ? "arrival" : running ? "running" : waiting ? "waiting" : unread ? "unread" : said ? "read" : "none";
  return <button type="button" data-coordinator-pill data-coordinator-expand data-coordinator-pill-state={state}
    // Its name is what it says (the work, the answer and its dot's "new answer"); what a press does is its title.
    onClick={() => useConversation.getState().setExpanded(true)} title={t("coordinatorCard.expand")}
    style={style} className={cn(ROW_GIVES_WAY, "pointer-events-auto relative hover:bg-hover", COORDINATOR_PILL_FRAME, TOUCH_BELOW)}>
    {arrival && task ? <ArrivalVoice arrival={arrival} task={task} /> : <>
      {running ? <i aria-hidden="true" className="size-2 flex-none rounded-full bg-working motion-safe:animate-pulse" />
        : waiting ? <i aria-hidden="true" className="size-2 flex-none rounded-full border border-muted" />
        : unread ? <UnreadMark data-coordinator-unseen label={t("coordinatorCard.newAnswer")} className="size-4 flex-none" />
        : <Icon name="chat" className="size-4 flex-none text-muted" />}
      {/* At work only its dot pulses: the words stay as legible as the rest. */}
      <span className={cn("min-w-0 flex-1 cap-truncate", running ? "text-muted tabular-nums" : unread ? "font-medium text-ink" : "text-muted")}>
        {running ? saying : said ?? t("coordinatorCard.expand")}</span>
    </>}
  </button>;
}

function ArrivalVoice({ arrival, task }: {
  arrival: NonNullable<ReturnType<typeof useChatArrival>>;
  task: { title: string; id: string };
}) {
  return <span role="status" data-arrival-leaving={arrival.stage === "leaving" || undefined}
    className="flex min-w-0 items-center whitespace-nowrap">
    <Icon name="chat" className="me-2 size-4 flex-none text-muted" />
    <TitledLine line={arrival.phase === "running" ? "started" : "created"} title={task.title} id={task.id} />
  </span>;
}

export function ThreadArrival() {
  const arrival = useChatArrival();
  const task = useTask(arrival?.id);
  return arrival && task ? <div className="flex min-w-0 shrink-0 px-3 py-2 text-sm text-muted">
    <ArrivalVoice arrival={arrival} task={task} />
  </div> : null;
}
