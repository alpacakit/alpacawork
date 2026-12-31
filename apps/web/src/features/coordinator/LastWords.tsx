import { useDeliverySurface } from './delivery-notice';
import { shortcutLabel } from "@/features/chrome/shortcut-label";
import { tipKey } from "@/features/inbox/ui/tooltip";
import { ROW_GIVES_WAY, useToolsHere } from './task-action-slot';
import { CancelUnsent } from './LocalOutcome';
import { LINE_ACTION } from './delivery-presentation';
import { i18n } from '@alpacawork/i18n';
import { SoonRing } from './SoonRing';
import { isOutgoingIn, latestOutgoing, outgoingFinished, useOutbox } from './editor/outbox';
import { localDeliveryText } from './delivery-copy';
import { deliveryLine, deliveryLineWords, deliveryOf, type DeliveryFacts, type DeliveryLine } from './delivery-line';
import { useChatArrival } from "@/state/chat-arrival";
import { answerOnItsWay } from "@/domain/handed-over";
import { taskIndex, useTask } from "@/data/queries";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { useDraftStore } from '@/features/forms/draft-store';
import { useShallow } from 'zustand/react/shallow';
import { useRef, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Swap } from "@/components/ui/swap";
import { PassingLight } from "@/components/ui/passing-light";
import { cn } from "@/lib/utils";
import { useOneAtATime, useWidthMove } from "@/lib/motion";
import { useConversation } from "./coordinator";
import { useShownConversation, type SentTurn, type Shown } from "./shown";
import { firstSentence } from "./foot";
import { coordinatorErrorReason, useWorkingWords, WorkSeconds } from "./parts";
import { COORDINATOR_PILL_FRAME } from "@/components/ui/coordinator-frame";

/**
 * What the conversation says last while it is folded: what the open conversation says under its latest message at work
 * or on its way, from the same decision (deliveryLine), or its last turn's own words (its answer's first sentence, or that
 * it failed or was stopped), unread until its end has been on screen (`read`: read-boundary).
 * Said by the one way into the folded conversation over the input (LastWordsPill).
 */
/**
 * `saying`: what it says while running: the work, how the message goes, or the word on the row of the task it answers.
 * `since`: when the message was sent, once at work on it (not while it is sent or taken back). `atWork`: it says the
 * work itself; how the message goes and the row's word are the app's own progress.
 */
type LastWords = { running: true; said: null; unread: false; saying: string; since?: string; atWork?: boolean; waiting?: never }
  | { running: false; said: string | null; unread: boolean; waiting?: boolean; saying?: never; since?: never; atWork?: never };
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
function lastWords(shown: Shown, now: Speaking | undefined, requesting: string | undefined, read: boolean, working: string, t: TFunction<'ui'>): LastWords {
  const mine = latestOutgoing(shown.local);
  const last = shown.thread.at(-1);
  // The last turn's own words: its answer's first sentence, or that it failed or was stopped (not an older answer).
  const answer = !last ? null : last.status === "succeeded" ? last.answer ? firstSentence(last.answer) : null
    : last.status === "failed" ? t("coordinatorCard.failed", { reason: coordinatorErrorReason(last) }) : null;
  const unread = !read && !!answer;
  if (now) {
    const words = deliveryLineWords(now.line, t) ?? '';
    // A message on its way or at work whose answer is yet to be taken says what the answered task's row says, over its own words.
    if (now.line.kind === 'working') return { running: true, said: null, unread: false, saying: requesting ?? working, since: now.turn.at, atWork: !requesting };
    // An answer not read yet stays the notice over a message that only waits.
    if (waits(now.line)) return unread ? { running: false, said: answer, unread } : { running: false, said: words, unread: false, waiting: true };
    if (now.line.kind === 'outcome' && now.line.turn.stage !== 'sending') return { running: false, said: words, unread: true };
    const withdrawing = now.line.kind === 'moving' && now.line.key === 'coordinatorCard.withdrawing';
    return { running: true, said: null, unread: false, saying: withdrawing ? words : requesting ?? words };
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
  const answering = useWorkspaceSelector(data => !!now && answerOnItsWay(now.turn, taskIndex(data.tasks).byId));
  const read = useConversation(state => state.read);
  return lastWords(shown, now, answering ? t('tree:status.requesting') : undefined, read, working, t);
}
/**
 * "“Title” was created T12": the title in its quotes gives way first, down to a few words of it (`basis-24`); where even
 * those have no room beside the rest of the sentence, the rest goes to a second line, which is not seen, and the title
 * takes what room there is. The sentence is never wider than its place. Every language puts the title first: words
 * before it would take its room.
 */
function TitledLine({ line, title, id }: { line: "created" | "started"; title: string; id: string }) {
  const { t } = useTranslation("tree");
  const slot = "￼";
  const [before = "", rest = ""] = t(`home.${line}`, { title: slot }).split(slot);
  // The quote closes right after the title, also where the title is cut or stands alone.
  const close = /^[\p{Pe}\p{Pf}]?/u.exec(rest)![0];
  return <span className="flex h-lh min-w-0 flex-wrap overflow-clip">
    <span className="flex min-w-0 max-w-max grow basis-24">
      <span className="min-w-0 truncate">{before}<bdi>{title}</bdi></span>
      <span className="flex-none">{close}</span>
    </span>
    <span className="flex-none whitespace-pre">{rest.slice(close.length)}<bdi className="ms-1">{id}</bdi></span>
  </span>;
}

/**
 * The pill is a row's tool of the folded row: its height and corner, quiet on a computer and framed on a phone. Its
 * ground and hairline are the shared frame's (COORDINATOR_PILL_FRAME); the loading skeleton draws the same one.
 */
const PILL = "h-(--control) px-0";
const PILL_QUIET = "border-0 bg-transparent text-muted narrow:border narrow:bg-raised narrow:text-ink";
/** Each of the pill's presses (the way in, and the word that takes a message back in the grace before it goes). */
const PILL_PART = "flex h-full items-center rounded-control hover:bg-hover hover:text-ink touch-target-y";
/** One room for every mark, so the words beside it start at the same place whichever it is. */
const MARK = "size-3 flex-none justify-center";
/** The line's one mark: a point whose colour and fill say how the conversation stands. */
const POINT = "size-2 flex-none rounded-full";

/** What the line says now: its state, its mark by name, and its words, by a name that changes only when they do. */
type Said = { state: string; mark: string; drawn: ReactNode; words: string; since?: string; children: ReactNode; soon?: ReturnType<typeof useSoon> };
/** A task just created or started is said for a moment in place of the words alone: how the conversation stands is still its mark's to say. */
function useSaid(): Said {
  const standing = useStanding(), soon = useSoon();
  const arrival = useChatArrival();
  const task = useTask(arrival?.id);
  if (!arrival || !task || soon) return standing;
  return { ...standing, state: "arrival", words: `${arrival.phase} ${task.id} ${task.title}`,
    children: <span role="status" className="flex min-w-0 items-center text-muted"><TitledLine line={arrival.phase === "running" ? "started" : "created"} title={task.title} id={task.id} /></span> };
}
function useStanding(): Said {
  const { t } = useTranslation("ui");
  const { running, said, unread, saying, since, atWork, waiting } = useLastWords();
  const soon = useSoon();
  const plain = (words: string, className = "text-muted") => ({ words, children: <span className={cn("min-w-0 cap-truncate", className)}>{words}</span> });
  if (soon) return { soon, state: "waiting", mark: `soon ${soon.id}`, drawn: <SoonRing until={soon.due} className="size-3" />,
    words: t("coordinatorCard.soon"), children: <span role="status" className="min-w-0 cap-truncate text-muted">{t("coordinatorCard.soon")}</span> };
  if (running) return { state: "running", mark: "working", drawn: <i aria-hidden="true" className={cn(POINT, atWork ? "bg-working" : "bg-accent", "motion-safe:animate-pulse")} />, words: saying, since,
    children: <span className="flex min-w-0 items-center gap-1 text-muted">
      {since ? <PassingLight><span className="min-w-0 cap-truncate">{saying}</span></PassingLight> : <span className="min-w-0 cap-truncate">{saying}</span>}
      {since && " "}{/* The seconds begin while the words may stay the same: they come into their place as words do. */}
      <Swap name={since ?? ""} className="flex-none">{since && <WorkSeconds at={since} />}</Swap></span> };
  const words = said ?? t("coordinatorCard.expand");
  if (waiting) return { state: "waiting", mark: "waiting", drawn: <i aria-hidden="true" className={cn(POINT, "border-[1.5px] border-muted")} />, ...plain(words) };
  if (unread) return { state: "unread", mark: "unread", drawn: <i role="img" aria-label={t("coordinatorCard.newAnswer")} data-coordinator-unseen className={cn(POINT, "bg-new")} />,
    ...plain(words, "font-medium text-ink") };
  return { state: said ? "read" : "none", mark: "read", drawn: <i aria-hidden="true" className={cn(POINT, "bg-lit-line")} />, ...plain(words) };
}

/**
 * The one way into the folded conversation: always over the input's left end while the conversation is folded,
 * the input up or down to its one line (`style` places it), saying what the conversation says last with its mark, one
 * point in one place: pulsing while it runs (in the working colour while it says the work, else in the accent: a message
 * on its way, or an answered task being requested; a light passes over its words once at work, PassingLight), a ring
 * while it waits, violet on an answer not read yet, and faint on one read or, with nothing said yet, where it opens. A press opens the conversation.
 * Within the grace before a message goes it says so, as the open conversation's line does, and only the word beside it
 * takes the message back: the rest of the pill, the space before that word included, opens the conversation as at any
 * other time. Short of room, its words give way and the word that takes it back stays whole; nothing that only waits
 * stands beside it (useSoon).
 * It is one line whatever it says: its mark, its words and that word each change in place, all in the one way
 * (Swap) and at one time, and the line turns to one thing before the next (useOneAtATime).
 */
export function LastWordsPill({ style }: { style: CSSProperties }) {
  const { t } = useTranslation("ui");
  const said = useSaid();
  const { state, mark, drawn, words, since, children, soon } = useOneAtATime(said, `${said.mark} ${said.words}`);
  const pill = useRef<HTMLDivElement>(null);
  const root = useConversation(state => state.root);
  const mine = latestOutgoing(useShownConversation().local);
  useDeliverySurface(root, useToolsHere(true), mine && !outgoingFinished(mine) ? mine.id : undefined, mine?.last === 'withdraw' ? 'withdrawal-unknown' : 'delivery');
  useWidthMove(pill, `${since ?? ""} ${words}`);
  return <div ref={pill} data-coordinator-pill data-coordinator-pill-split={soon && ""} data-coordinator-pill-state={state} style={style}
    className={cn(ROW_GIVES_WAY, "pointer-events-auto", COORDINATOR_PILL_FRAME, "gap-0", PILL, PILL_QUIET)}>
    {/* Its name is what it says (the work, the answer and its dot's "new answer"); what a press does is its title. */}
    <button type="button" data-coordinator-expand title={t("coordinatorCard.expand")} {...tipKey(shortcutLabel("J"))} onClick={() => useConversation.getState().setExpanded(true)}
      className={cn(PILL_PART, "min-w-0 gap-1.5 ps-4 pe-3 narrow:ps-3")}>
      <Swap name={mark} className={MARK}>{drawn}</Swap>
      <Swap name={words} className="min-w-0">{children}</Swap>
    </button>
    <Swap control name={soon?.id ?? ""} className="h-full flex-none">{soon && <CancelUnsent turn={soon} className={cn(LINE_ACTION, PILL_PART, 'ml-0 flex-none px-2 narrow:pe-3')}>
      <span className="cap-box">{i18n.t('undo.toast.undo')}</span></CancelUnsent>}</Swap>
  </div>;
}
