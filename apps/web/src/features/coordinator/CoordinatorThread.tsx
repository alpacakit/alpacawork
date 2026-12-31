import { PassMarks } from "@/features/automations/PassMarks";
import { replaceEqualDeep } from "@tanstack/react-query";
import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useState, useRef, type ReactNode, type Ref, type RefObject } from "react";
import { COORDINATOR_HISTORY_LIMIT } from "@/data/coordinator-history";
import { useSteadySend } from "@/data/send-wait";
import { useShallow } from "zustand/react/shallow";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/ui/copy-button";
import { closeRoomOver, makeRoomForWords, wordsFade } from "@/lib/motion";
import { textClip } from "@/lib/clipboard";
import { DisclosureBody, DisclosureChevron, InlineDisclosureMark, onArrival, SwapBody, type SwapBodyHandle } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { HelpTip } from "@/components/ui/tip";
import { ON_DISC, ON_RAIL, TimelineMark } from "@/components/ui/timeline-mark";
import { useWorkspaceWritable, useWriteDisabled } from "@/data/queries";
import type { CoordinatorReset, CoordinatorTurn } from "@/data/coordinator";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { useImageViewer } from "@/features/reader/ImageSlider";
import { followTask } from "./follow-task";
import { cn } from "@/lib/utils";
import { useConversation } from "./coordinator";
import { opening } from "./read-boundary";
import { firstSentence } from "./foot";
import { answerBodyFiles, MessageFiles, type OpenMessageImages } from "./MessageFiles";
import { SentMessage, useMessageCopy, useMessageParts } from "./SentMessage";
import { Attempts, coordinatorErrorReason, Thinking, TurnWork, useWorkOf } from "./parts";
import { partitionTurns, useShownConversation, type LocalTurn, type SentTurn } from "./shown";
import { ReplyLabel } from './ReplyLabel';
import { messageTime } from './message-time';
import { replyInDraft } from './editor/draft';
import { useReplyNavigationOwner } from './reply-navigation';
import { backToSaid, newThreadWords, keepThreadPosition } from './thread-position';
import { Button } from '@/components/ui/button';
import { MessageDelivery } from "./MessageDelivery";
import { LINE_ACTION } from "./delivery-presentation";
import { useActionFocus } from "./use-action-focus";
import { ConversationStart } from "./ConversationStart";
import { ResetLine } from "./ResetLine";
import { useEarlierHistory } from "./earlier-history";
import { handoffs, type Handoff } from "./handoff";
import { HandoffLines } from "./HandoffLines";

/**
 * A message's head line: who and when, and what it was sent with. `mark` is its turn's mark on the rail: drawn here and
 * centred on this line (its first, when the line wraps), so every kind of mark sits level with "you" and the time
 * whatever the text size. `more`: what follows on the line (a folded exchange's counts, its open or fold control).
 */
function MessageHead({ turn, mark, more }: { turn: SentTurn; mark?: ReactNode; more?: ReactNode }) {
  const { t, i18n } = useTranslation("ui");
  return <div data-message-head className="relative mb-type-close flex flex-wrap items-baseline gap-x-1.5 text-xs text-muted">
    {/* The mark hangs on the rail from "you", boxed to its capitals, and centres on them. */}
    <span className="relative font-medium text-ink cap-box">
      {mark && <span data-coordinator-mark className={`${ON_RAIL} -ml-(--gutter) inset-y-0 flex items-center`}>{mark}</span>}{t("coordinatorCard.you")}</span>
    <time dateTime={turn.at} className="tabular-nums">{messageTime(turn.at, i18n.language)}</time>
    {turn.status === "joined" && <span>· {t("coordinatorCard.sentDuringWork")}</span>}
    {more}
  </div>;
}

/** One message sent, in full. `brief`: over a reply come to be read, its first three lines, and a press for the rest. */
function Message({ turn, open, skills, mark, fold, brief }: { turn: SentTurn; open: OpenMessageImages; skills: readonly { name: string }[]; mark?: ReactNode; fold?: ReactNode; brief: boolean }) {
  const { t } = useTranslation("ui");
  const parts = useMessageParts(turn.ask, skills, turn);
  const copy = useMessageCopy(parts);
  // Unset until pressed: only the person's own close goes back to where the message starts.
  const [whole, setWhole] = useState<boolean>(), short = brief && !whole;
  // As the working row's words are (LeadNote): one copy, clipped to its first lines, whose "…" comes back once it has folded.
  const [shut, setShut] = useState(short), [lines, setLines] = useState<{ least: number; cut: boolean }>();
  if (!short && shut) setShut(false);
  const box = useRef<HTMLDivElement>(null);
  const measure = useCallback(() => {
    const words = box.current?.firstElementChild;
    return words ? Math.min(words.scrollHeight, 3 * parseFloat(getComputedStyle(words).lineHeight)) : 0;
  }, []);
  useEffect(() => {
    if (short && !shut) return onArrival(box.current?.closest("[data-disclosure-body]"), () => setShut(true));
  }, [short, shut]);
  useLayoutEffect(() => {
    const words = box.current?.firstElementChild;
    if (!brief || !words) return;
    const read = () => {
      if (!words.isConnected) return;
      const least = measure(), cut = words.scrollHeight > least + 1;
      setLines(was => was?.least === least && was.cut === cut ? was : { least, cut });
    };
    read();
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    sizes?.observe(words);
    return () => sizes?.disconnect();
  }, [brief, measure, parts]);
  return <div data-coordinator-said className="mt-type-block first:mt-0">
    <MessageHead turn={turn} mark={mark} more={fold} />
    {/* Your words stand on the app's ground. */}
    <div data-coordinator-origin={turn.id} data-fold-surface="" data-held={copy.held || undefined} className={cn("w-fit max-w-full rounded-control bg-well px-3 py-2", HELD)}>
      {(turn.ask || turn.replyTo) && <DisclosureBody open={!short} least={lines?.least ?? measure} scrollBack={whole === false ? backToSaid : undefined}><div ref={box}>
        <p {...copy.props} data-sent-message className={cn("m-0 whitespace-pre-wrap", shut && "line-clamp-3")}>{turn.replyTo && <ReplyLabel reply={turn.replyTo} origin={{ id: turn.id, at: turn.at }} />}<SentMessage parts={parts} /></p>
      </div></DisclosureBody>}
      {brief && lines?.cut && <Button variant="ref" size="note" data-message-whole aria-expanded={!!whole} className="touch-target-y [--touch-room-y:--spacing(3)]"
        onClick={() => setWhole(!whole)}>{t(whole ? "coordinatorCard.messageShort" : "coordinatorCard.messageWhole")}</Button>}
      {!!turn.attachments.length && <div className={turn.ask ? "mt-1.5" : undefined}><MessageFiles turn={turn} open={open} /></div>}
    </div>
    <PassMarks passes={turn.passes?.filter(({ kind }) => kind !== "reply")} className="mt-1.5" />
  </div>;
}
// One body for the words at work and the answer they become, so what is read stays drawn as the answer comes. Its document
// is unchanged by opening or folding the conversation, or by unrelated turn metadata updates.
const ReplyBody = memo(function ReplyBody({ id, text, answered, answerFiles, filesExpired }: Pick<CoordinatorTurn, "id" | "answerFiles" | "filesExpired"> & { text: string; answered: boolean }) {
  const files = useMemo(
    () => answerBodyFiles({ id, answerFiles, filesExpired }),
    [id, answerFiles, filesExpired],
  );
  // Scrolled to, it stops clear of the head (--pane-head, CoordinatorCard) and the 16px its edge fades over, 48px from
  // the top at least.
  return <div data-ask-answer={answered ? "" : undefined} data-working-words={answered ? undefined : ""} dir="auto"
    className="scroll-mt-[max(3rem,calc(var(--pane-head,1.25rem)+1rem))]"><MarkdownBody text={text} task={null} variant="note" onFollow={followTask} files={files} /></div>;
});
/**
 * One message open: its words, the messages joined to it, and the one reply place under them. A press's own row and serve's
 * turn that takes its place both draw it under the same key, so admission keeps every element and only what they say
 * changes: from the press until the answer, the reply place says where the message is (MessageDelivery), then answers.
 */
const EXCHANGE = "exchange", NONE: readonly SentTurn[] = [], NONE_SHORT: readonly string[] = [];
function Exchange({ turn, open, skills, joined, mark, fold, reply, short = NONE_SHORT }: { turn: SentTurn; open: OpenMessageImages; skills: readonly { name: string }[];
  joined: readonly SentTurn[]; mark: ReactNode; fold?: ReactNode; reply: ReactNode; short?: readonly string[] }) {
  return <>
    <Message turn={turn} open={open} skills={skills} mark={mark} fold={fold} brief={short.includes(turn.id)} />
    {joined.map(item => <Message key={item.id} turn={item} open={open} skills={skills} brief={short.includes(item.id)} />)}
    <div data-coordinator-reply className="mt-type-block">{reply}</div>
  </>;
}
/**
 * The room over a reply's foot. Under the answer's words it is a head's room, as "you" keeps over a message. Under
 * the reply's slips (HandoffLines) it is the room between blocks, the room the slips keep from the words: a slip's box
 * has no leading of its own to stand it off, so a head's room would set the foot against it.
 */
const REPLY_FOOT = { words: "mt-type-close", slips: "mt-type-block" };
/** On its way or at work: said on the message's one delivery line, not an answer yet. */
const delivering = (turn: CoordinatorTurn) => turn.status === "queued" || turn.status === "sending" || turn.status === "running";
/**
 * The reply place of a message serve has taken: its work, its words (the latest at work, then the answer's), the Tasks its
 * words went to, and at its foot how it stands (on its way, at work, answered, failed). Each keeps its place here
 * throughout: the work's line never moves, the last words at work stand on as the answer, and the slips of what a message
 * sent while at work are the same elements under its answer, with what was unfolded in them.
 */
function Reply({ turn, retry, handoff }: { turn: CoordinatorTurn; retry: (turn: CoordinatorTurn) => void; handoff: Handoff }) {
  const answered = turn.status === "succeeded" && turn.answer !== null, work = useWorkOf(turn);
  const said = answered ? turn.answer! : turn.status === "running" ? work?.words ?? null : null;
  const words = useRef<HTMLDivElement>(null), slips = useRef<HTMLDivElement>(null), foot = useRef<HTMLDivElement>(null);
  useWordsArrive(said, answered, words, slips, foot);
  return <>
    <TurnWork turn={turn} work={work} />
    {said !== null && <div ref={words} data-coordinator-reply-words><ReplyBody id={turn.id} text={said} answered={answered} answerFiles={turn.answerFiles} filesExpired={turn.filesExpired} /></div>}
    {handoff && <HandoffLines ref={slips} handoff={handoff} live={delivering(turn)} apart={said !== null} />}
    {delivering(turn) ? <MessageDelivery turn={turn} /> : answered ? <AnswerFoot ref={foot} turn={turn} under={handoff ? "slips" : "words"} /> : <Failure ref={foot} turn={turn} retry={retry} begun={!!handoff} className={handoff ? REPLY_FOOT.slips : undefined} />}
    <PassMarks passes={turn.passes?.filter(({ kind }) => kind === "reply")} className="mt-1.5" />
    <Attempts turn={turn} />
  </>;
}
/** Whether `said` goes on from the words drawn: those at work are the answer's start, trimmed and cut at a length (serve's RUN_NOTE_LIMIT). */
const goesOn = (drawn: string | null, said: string | null) => drawn !== null && said !== null && said.replace(/\r\n?/g, "\n").trimStart().startsWith(drawn);
/** New words (`said`) fade in, and the slips under them go from where they stood to their place, as they do when the words
 * go (a reply that failed). Words that go on from those drawn, as the answer does from the last at work, are not new: what
 * is read stands as it is and the rest comes under it. Where the work's line over them leaves with the work (it took no
 * steps), its room closes over them. */
function useWordsArrive(said: string | null, answered: boolean, words: RefObject<HTMLDivElement | null>, slips: RefObject<HTMLDivElement | null>, foot: RefObject<HTMLDivElement | null>) {
  // Where the slips and the words stood is read as the change is drawn, before the thread is laid out for it.
  const drawn = useRef({ said, answered }), stood = useRef<{ slips?: number; words?: number } | null>(null);
  if (drawn.current.said !== said || drawn.current.answered !== answered) stood.current ??= { slips: slips.current?.offsetTop, words: words.current?.offsetTop };
  useLayoutEffect(() => {
    const from = stood.current, before = drawn.current.said;
    drawn.current = { said, answered }; stood.current = null;
    // First, as it is laid out: the slips are then moved only by what the words themselves take.
    if (from?.words !== undefined && words.current) closeRoomOver(words.current.parentElement, from.words - words.current.offsetTop);
    if (from?.slips !== undefined && slips.current) makeRoomForWords(words.current, [slips.current, foot.current], from.slips - slips.current.offsetTop);
    // Each time but the first: words the conversation opens with stand there.
    if (before !== said && !goesOn(before, said)) { wordsFade(words.current); if (words.current) newThreadWords(words.current); }
  }, [said, answered]);
}
/** Who answered, when, and what can be done with the answer. */
function AnswerFoot({ turn, under, ref }: { turn: CoordinatorTurn; under: keyof typeof REPLY_FOOT; ref: Ref<HTMLDivElement> }) {
  const { t, i18n } = useTranslation("ui");
  const writable = useWorkspaceWritable();
  const seconds = Math.max(0, Math.round((Date.parse(turn.answeredAt ?? turn.at) - Date.parse(turn.at)) / 1000));
  return <div ref={ref} data-coordinator-answer-meta className={cn(REPLY_FOOT[under], "flex flex-wrap items-center gap-x-1.5 text-xs text-muted")}>
    {/* A line high on its own, so a line it keeps when the presses wrap under it. */}
    <span className="flex min-h-lh items-center gap-x-1.5"><span className="cap-box font-medium text-ink">{t("coordinatorCard.title")}</span>
    {turn.answeredAt && <><time dateTime={turn.answeredAt} className="cap-box tabular-nums">{messageTime(turn.answeredAt, i18n.language)}</time>
      <span className="cap-box">· {seconds < 60 ? t("coordinatorCard.seconds", { count: seconds }) : t("coordinatorCard.minutes", { count: Math.round(seconds / 60) })}</span></>}</span>
    <span className="inline-flex gap-0">
      <CopyButton clip={() => textClip(turn.answer!)} label={t("coordinatorCard.copyAnswer")} className="-my-1 h-8 w-7 narrow:-my-2 narrow:h-10 narrow:w-9" />
      <Button type="button" variant="quiet" size="icon" disabled={!writable} data-reply-answer={turn.id}
        aria-label={t('coordinatorCard.replyAnswer')} title={t('coordinatorCard.replyAnswer')}
        className="-my-1 h-8 w-7 text-muted hover:text-ink narrow:-my-2 narrow:h-10 narrow:w-9"
        onClick={() => replyInDraft({ id: turn.id, answeredAt: turn.answeredAt ?? turn.at })}><Icon name="reply" className="size-3.5" /></Button>
    </span>
  </div>;
}
/** `begun`: it left Tasks behind, which sending it again goes on from (serve tells the agent of them). */
function Failure({ turn, retry, begun, className, ref }: { turn: CoordinatorTurn; retry: (turn: CoordinatorTurn) => void; begun: boolean; className?: string; ref: Ref<HTMLDivElement> }) {
  const { t } = useTranslation("ui");
  const steady = useSteadySend(useWriteDisabled());
  const [open, setOpen] = useState(false), detail = useId();
  const again = turn.status === "failed" && !turn.attachments.length && !turn.sentAgain;
  // With a known cause the Run's own words are the provider's to the person, and carry details such as when a limit
  // resets. Without one they are a program's, kept behind a press; so are those on a missing sign-in, which the line
  // above says how to put right and they may say otherwise.
  const words = turn.failure && <span data-coordinator-failure-message className="mt-type-close block whitespace-pre-wrap text-xs [overflow-wrap:anywhere]">{turn.failure.message}</span>;
  return <div ref={ref} role="alert" data-coordinator-reply-words className={cn(className, "text-error")}>{t("coordinatorCard.failed", { reason: coordinatorErrorReason(turn) })}
    {again && <button type="button" disabled={steady.disabled} className={LINE_ACTION}
      onClick={steady.press(() => retry(turn))}>{t("coordinatorCard.retry")}</button>}
    {again && begun && <p data-coordinator-failure-begun className="mt-type-close mb-0 text-ink">{t("coordinatorCard.begun")}</p>}
    {turn.errorCause && turn.errorCause.cause !== "signed_out" ? words : words && <div className="mt-type-close text-muted">
      <button type="button" aria-expanded={open} aria-controls={detail} className="inline-flex items-center gap-1 text-xs hover:text-ink narrow:min-h-11" onClick={() => setOpen(!open)}>
        <DisclosureChevron open={open} />{t("coordinatorCard.failureDetail")}</button>
      <DisclosureBody id={detail} open={open}>{words}</DisclosureBody>
    </div>}</div>;
}

/**
 * A message held long is copied (`useMessageCopy`). On a touch screen its words are not selected by holding them (the
 * hold is the copy), and while held long enough it is drawn pressed in, to be let go.
 */
const HELD = "pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none] transition-colors data-held:bg-hover";
/** A folded exchange's message: its first two lines, held long to copy it whole as the open one is. */
function FoldedMessage({ turn, skills }: { turn: SentTurn; skills: readonly { name: string }[] }) {
  const parts = useMessageParts(turn.ask, skills, turn);
  const copy = useMessageCopy(parts);
  return <p {...copy.props} data-sent-message className={cn("m-0 line-clamp-2 rounded-control text-ink **:focus-inset", HELD)}>{turn.replyTo && <ReplyLabel reply={turn.replyTo} origin={{ id: turn.id, at: turn.at }} />}<SentMessage parts={parts} /></p>;
}

/** A folded exchange sent with files and no words: their names stand where the words would, so its answer is not read as yours. */
function FoldedFiles({ names }: { names: readonly string[] }) {
  return <p data-sent-files className="m-0 flex min-h-lh min-w-0 items-center gap-1.5 text-ink">
    <Icon name="file" className="size-3.5 flex-none text-muted" /><span className="min-w-0 cap-truncate">{names.join(", ")}</span></p>;
}

/**
 * What one exchange came to, for its folded line: its answer's first sentence, or that it is at work, failed or stopped.
 * The answer stands a step behind the message, smaller and muted, so the folded rows read as your words; a failure keeps
 * its error colour.
 */
function Outcome({ turn }: { turn: CoordinatorTurn }) {
  const { t } = useTranslation("ui");
  if (turn.status === "queued") return <span role="status" className="cap-box text-muted motion-safe:animate-pulse">{t("coordinatorCard.posting")}</span>;
  if (turn.status === "running") return <Thinking turn={turn} />;
  const [text, tone] = turn.status === "succeeded" ? [turn.answer ? firstSentence(turn.answer) : "", "text-muted"]
    : [t("coordinatorCard.failed", { reason: coordinatorErrorReason(turn) }), "text-error"];
  return <span className={cn("min-w-0 flex-1 cap-truncate", tone)}>{text}</span>;
}

/* Hallmark · component: one exchange of the conversation (a message, what joined it, and its answer) · states: open (all of
 * it) · folded (the message's first two lines and the answer's first sentence; a press opens it) */
/**
 * Where the history stops, behind a small mark beside where it says so: the card opens on a press, phones
 * included, and says that only the latest COORDINATOR_HISTORY_LIMIT messages are kept and earlier ones cannot be seen.
 */
function HistoryLimitHelp() {
  const { t } = useTranslation("ui");
  return <HelpTip label={t("coordinatorCard.earlierLimitHelp")} trigger={{ "data-earlier-help": true }} align="start" collisionPadding={16}>
    <p data-earlier-note className="m-0">{t("coordinatorCard.earlierLimitNote", { limit: COORDINATOR_HISTORY_LIMIT })}</p>
  </HelpTip>;
}
/**
 * The history's entrance, just above the opening's latest exchange, counted in the messages it opens (`beyond`: older
 * ones are past what the screen keeps, and its help says so). A press anywhere on it but the help opens the history and
 * the entrance leaves: what it stood for comes in where it was, the latest exchange staying where it is, so the end of
 * the history shows in its place. The history folds again with the next opening of the conversation.
 */
function EarlierRow({ count, beyond, reveal }: { count: number; beyond: boolean; reveal: () => void }) {
  const { t } = useTranslation("ui");
  const focus = useActionFocus();
  const label = useId(), open = useId();
  return <li {...focus} data-earlier="folded" className="group relative scroll-mt-14 pl-(--gutter)">
    <div className="flex min-h-11 w-full items-center gap-1.5 py-2 text-xs text-muted narrow:min-h-12">
      <span id={label} className="relative font-medium text-ink cap-box">
        <span className={`${ON_RAIL} -ml-(--gutter) inset-y-0 flex items-center`}><Icon name="unfold" className={cn("size-3.5 text-muted", ON_DISC)} /></span>{t("coordinatorCard.earlierCount", { count })}</span>
      {beyond && <HistoryLimitHelp />}
      {/* The whole row is its press (before:inset-0), under the help. */}
      <button type="button" data-earlier-open aria-expanded={false} aria-labelledby={`${label} ${open}`} onClick={reveal}
        className="ml-auto rounded-control px-2 cap-box underline decoration-line underline-offset-3 before:absolute before:inset-0 before:content-[''] group-hover:text-ink group-hover:decoration-ink">
        <span id={open}>{t("coordinatorCard.exchangeOpen")}</span></button>
    </div>
  </li>;
}
/**
 * How close to the top of what is read the reader comes before the next page is read: once the message this many from
 * the top is in sight (or passed), the next page is asked for. A page brings more than this, so each page read leaves
 * the next one waiting for the reader to come near it again, rather than several being read at once on a tall screen.
 * It is far enough ahead that a reader flinging on to the top usually gets there after the page; one who gets there
 * first finds the thread still reading above (data-reading-above), which a phone's sheet does not take for its top to
 * pull down from.
 */
const READ_AHEAD = 40;
/**
 * At the top of the opened history, while older turns are still to be read: a press reads the next page of them, and
 * so does the reader coming within READ_AHEAD messages of it. It says it is reading meanwhile, and that it could not,
 * with the same press to try again. Once the history holds as many as the screen keeps, it says nothing further back
 * is read.
 */
function ReadOlder({ held, full, reading, failed, read }: { held: number; full: boolean; reading: boolean; failed: boolean; read: () => void }) {
  const { t } = useTranslation("ui");
  const place = useRef<HTMLLIElement>(null);
  const latest = useRef(read);
  latest.current = read;
  const waiting = !full && !reading && !failed;
  // Watched once per wait: a wait ends with the read it starts, and the next begins with what that read brought
  // (`held`), so the message watched is READ_AHEAD from the top of what is read now.
  useEffect(() => {
    const row = place.current, messages = row?.closest("[data-coordinator-thread]")?.querySelectorAll("[data-coordinator-message]");
    const mark = messages?.[Math.min(READ_AHEAD, messages.length) - 1];
    if (!waiting || !row || !mark || typeof IntersectionObserver === "undefined") return;
    let asked = false;
    // In sight or below it: the reader has come that far.
    const sight = new IntersectionObserver(entries => {
      if (asked || !entries.some(entry => entry.isIntersecting)) return;
      asked = true; latest.current();
    }, { root: row.closest("[data-card-scroll]"), rootMargin: "0px 0px 1000000px 0px" });
    sight.observe(mark);
    return () => sight.disconnect();
  }, [waiting, held]);
  if (full) return <li ref={place} data-earlier-more="full" className="relative flex min-h-11 items-center gap-1.5 py-2 pl-(--gutter) text-xs text-muted narrow:min-h-12">
    <p role="status" className="m-0 cap-box">{t("coordinatorCard.earlierLimit", { limit: COORDINATOR_HISTORY_LIMIT })}</p>
    <HistoryLimitHelp />
  </li>;
  // Pressed while it reads, it does nothing, and keeps the focus of whoever pressed it.
  return <li ref={place} data-earlier-more={reading ? "reading" : failed ? "failed" : ""} className="relative pl-(--gutter)">
    <button type="button" aria-disabled={reading || undefined} onClick={() => { if (!reading) read(); }}
      className="group flex min-h-11 w-full items-center gap-1.5 py-2 text-left text-xs text-muted aria-disabled:cursor-default narrow:min-h-12">
      <span className="relative cap-box">
        <span className={`${ON_RAIL} -ml-(--gutter) inset-y-0 flex items-center`}><Icon name="up" className={cn("size-3.5 text-muted", ON_DISC)} /></span>
        <span role={reading || failed ? "status" : undefined} className={cn(failed && "text-error", reading && "motion-safe:animate-pulse")}>
          {reading ? t("coordinatorCard.earlierReading") : failed ? t("coordinatorCard.earlierFailed") : null}</span></span>
      <span className="ml-auto rounded-control px-2 cap-box underline decoration-line underline-offset-3 group-hover:text-ink group-hover:decoration-ink group-aria-disabled:no-underline">
        {t("coordinatorCard.earlierMore")}</span>
    </button>
  </li>;
}
/** Everything a row holds but its message's head line. */
function underHead(row: HTMLElement | null) {
  const parts: HTMLElement[] = [];
  for (let at = row?.querySelector<HTMLElement>("[data-message-head]"); at && at !== row; at = at.parentElement)
    parts.push(...[...at.parentElement!.children].filter((each): each is HTMLElement => each !== at && each instanceof HTMLElement));
  return parts;
}
/**
 * A row turned over by a press: its other form takes its place at once, as what is dismissed goes, and fades in under
 * the head while the row's height moves to it (`turned`, the SwapBody's `turn`), so the two are never seen at once.
 * The head stays as it is. A row that changes for any other reason changes as it is drawn.
 */
function useTurnOver() {
  const row = useRef<HTMLDivElement>(null), body = useRef<SwapBodyHandle>(null);
  const [turned, setTurned] = useState(0);
  const turnOver = (change: () => void) => {
    // Held at its height until the move starts from it: measured at its new one first, a thread read at its end would
    // be cut back by the browser and then take that for the reader's own scroll.
    body.current?.hold();
    change(); setTurned(count => count + 1);
  };
  useLayoutEffect(() => { if (turned) underHead(row.current).forEach(wordsFade); }, [turned]);
  return { row, body, turned, turnOver };
}
/**
 * One message of the thread, open or folded, sent from here or serve's: drawn again only when what it shows changes
 * (its turn, whether it is open or waits, what joined it, the day it is read on), not when another row or the
 * conversation's usage does. One component for both, so a message sent from here keeps its row when serve takes it.
 */
const NONE_TURNS: readonly CoordinatorTurn[] = [], NO_SKILLS: readonly { name: string }[] = [], NO_RESETS: readonly CoordinatorReset[] = [];
const ThreadRow = memo(function ThreadRow({ served, local, waiting, open, joined, skills, retry, toggle, viewer, handoff = null, short = NONE_SHORT, drawn }: {
  /** Serve's turn, or (`local`) a message sent from here that serve has not shown yet. */
  served?: CoordinatorTurn; local?: LocalTurn; waiting: boolean; open: boolean;
  /** Where its words went (handoff.ts). */
  handoff?: Handoff;
  /** The messages shown cut short over a reply come to be read, by their own ids (Opening.short). */
  short?: readonly string[];
  /** Whether the conversation had been drawn before this row: only a row new in it rises. */
  drawn: RefObject<boolean>;
  joined: readonly CoordinatorTurn[]; skills: readonly { name: string }[]; retry: (turn: CoordinatorTurn) => void;
  toggle: (id: string, open: boolean) => void; viewer: OpenMessageImages; clock?: string }) {
  const { t, i18n } = useTranslation("ui");
  const { row, body, turned, turnOver } = useTurnOver();
  const [rises] = useState(() => drawn.current);
  const place = cn("relative pl-(--gutter)", rises && "animate-rise");
  // Both forms of a row, and a press's own row and serve's that takes it, stand in the same box.
  const framed = (content: ReactNode) => <SwapBody ref={body} turn={turned}><div ref={row} className="py-3">{content}</div></SwapBody>;
  if (local) {
    const turn = local;
    // The same request key survives admission; recoverable refused words have their own identity.
      return <li data-action-focus-place tabIndex={-1} data-coordinator-local={turn.stage} data-coordinator-waiting={waiting ? turn.id : undefined} data-coordinator-message={turn.id} className={place}>
        {framed(<Exchange key={EXCHANGE} turn={turn} open={viewer} skills={skills} joined={NONE}
          mark={<TimelineMark kind={turn.stage === "refused" ? "error" : "request"} tone={turn.stage === "refused" ? "error" : "quiet"} />}
          reply={<MessageDelivery turn={turn} local={turn} />} />)}
      </li>;
  }
  const turn = served!;
    const press = (next: boolean) => turnOver(() => toggle(turn.id, next));
    const mark = <TimelineMark kind={turn.status === "running" ? "start" : turn.status === "failed" ? "error" : "request"}
      tone={turn.status === "running" ? "working" : turn.status === "failed" ? "error" : "quiet"} />;
    // Words with the shared fold mark after them (a bare ∨ on the conversation, at its bottom left, closes the whole of it).
    // As the thread's other underlined presses, it has no ground, and what a press reaches goes past the line unseen.
    // The focus ring lies against it: the message's box is just under the line, and nothing drawn here may meet it.
    const button = <button type="button" data-exchange-toggle aria-expanded={open}
      aria-label={t(open ? "coordinatorCard.foldExchange" : "coordinatorCard.openExchange", { time: messageTime(turn.at, i18n.language) })}
      onClick={() => press(!open)} className="touch-target ml-auto flex-none rounded-control px-2 text-xs text-muted underline decoration-line underline-offset-3 [--focus-offset:0px] [--touch-room-y:--spacing(3)] hover:text-ink hover:decoration-ink">
      <span>{t(open ? "coordinatorCard.exchangeFold" : "coordinatorCard.exchangeOpen")}<InlineDisclosureMark open={open} /></span></button>;
    return <li data-action-focus-place tabIndex={-1} data-coordinator-turn={turn.status} data-coordinator-waiting={turn.waiting ? turn.id : undefined} data-coordinator-message={turn.id} data-exchange={open ? "open" : "folded"}
      className={place}>
      {framed(open ? <Exchange key={EXCHANGE} turn={turn} open={viewer} skills={skills} joined={joined} mark={mark} short={short} fold={turn.waiting ? undefined : button}
        reply={<Reply turn={turn} retry={retry} handoff={handoff} />} />
      : <div className="cursor-pointer" onClick={event => {
        // A press opens it, on a slip that reached no Task too; a press on what it holds (a task's label, a handed slip and
        // its words), or a drag that selects its words, does not.
        if (!(event.target as Element).closest("button, a, [data-handoff=\"handed\"]") && (event.currentTarget.ownerDocument.defaultView?.getSelection()?.isCollapsed ?? true)) press(true);
      }}>
        <MessageHead turn={turn} mark={mark} more={<>
          {!!joined.length && <span>· {t("coordinatorCard.joinedCount", { count: joined.length })}</span>}
          {!!turn.attachments.length && <span>· {t("coordinatorCard.filesCount", { count: turn.attachments.length })}</span>}
          {button}
        </>} />
        {turn.ask ? <FoldedMessage turn={turn} skills={skills} /> : !!turn.attachments.length && <FoldedFiles names={turn.attachments} />}
        <div data-exchange-outcome className="mt-type-close flex min-h-lh min-w-0 items-center text-sm">
          <Outcome turn={turn} />
        </div>
        {handoff && <HandoffLines handoff={handoff} live={delivering(turn)} />}
      </div>)}
    </li>;
});
/** The hand's key for the earlier row (an exchange's is its ID). */
const EARLIER = "earlier";

/** Latest exchange and new arrivals stay shown; older history has one independent fold. */
export const CoordinatorThread = memo(function CoordinatorThread({ turns: recent, retry, skills = NO_SKILLS, clock, empty }: {
  // The Card's render remains an opportunity to notice a local day/zone change,
  // even when this memo's conversation inputs are otherwise unchanged.
  turns: CoordinatorTurn[]; retry: (turn: CoordinatorTurn) => void; skills?: readonly { name: string }[]; clock?: string; empty: boolean;
}) {
  const viewer = useImageViewer();
  // Each fact the thread draws from, by itself: the usage figure changes none of them.
  const served = useConversation(useShallow(state => ({ id: state.conversation?.id, earlier: state.conversation?.earlier, resets: state.conversation?.resets })));
  const root = useConversation(state => state.root);
  const taken = useConversation(state => state.opening);
  const scope = useConversation(state => state.conversation?.id);
  // What is opened or folded by hand belongs to one opening.
  const [hands, setHands] = useState<{ of?: number; map: ReadonlyMap<string, boolean> }>({ of: taken?.id, map: new Map() });
  if (hands.of !== taken?.id) setHands({ of: taken?.id, map: new Map() });
  const hand = hands.of === taken?.id ? hands.map : new Map<string, boolean>();
  const setHand = (next: (map: ReadonlyMap<string, boolean>) => ReadonlyMap<string, boolean>) => setHands(state => ({ of: state.of, map: next(state.map) }));
  const earlierOpen = hand.get(EARLIER) ?? false;
  // Turns older than the snapshot's, serve's window ending where the snapshot starts, read once the history is open.
  const earlier = useEarlierHistory(root, served.id ?? null, served.earlier ?? null, earlierOpen, recent, served.resets ?? NO_RESETS);
  const shown = useShownConversation(recent);
  // The window and the snapshot are joined by ID in serve's order (the window first), then grouped once: a message
  // sent into another across the snapshot's first turn stands under it.
  const turns = useMemo(() => {
    if (!earlier.turns.length) return recent;
    const here = new Set(recent.map(turn => turn.id));
    return [...earlier.turns.filter(turn => !here.has(turn.id)), ...recent];
  }, [earlier.turns, recent]);
  const grouped = useMemo(() => turns === recent ? null : partitionTurns(turns), [turns, recent]);
  const work = grouped?.thread ?? shown.thread;
  const rawJoinedTo = grouped?.joined ?? shown.joined;
  // Keep each turn's joined array reference while its items are unchanged so memoized ThreadRows skip re-rendering on arrivals.
  const keptJoined = useRef<ReadonlyMap<string, readonly CoordinatorTurn[]>>(new Map());
  const joinedTo = useMemo(() => {
    const next = new Map<string, readonly CoordinatorTurn[]>();
    for (const [id, list] of rawJoinedTo) {
      const before = keptJoined.current.get(id);
      const same = !!before && before.length === list.length && before.every((item, i) => item === list[i]);
      next.set(id, same ? before : list);
    }
    return next;
  }, [rawJoinedTo]);
  // Where each message's words went; one unchanged keeps its object, so its row is not drawn again for another's.
  const kept = useRef<ReadonlyMap<string, Handoff>>(new Map());
  const handed = useMemo(() => {
    const next = new Map(handoffs(turns, joinedTo));
    for (const [id, handoff] of next) {
      const before = kept.current.get(id);
      if (before !== undefined) next.set(id, replaceEqualDeep(before, handoff));
    }
    return next;
  }, [turns, joinedTo]);
  useLayoutEffect(() => {
    keptJoined.current = joinedTo;
    kept.current = handed;
  }, [joinedTo, handed]);
  // The store's opening (coordinator.ts owns when it is taken); drawn outside one, as an opening of what is here would be.
  const opened = taken ?? opening(work);
  // Read facts never change where the history folds, nor does its message leaving the thread (a failed one sent again):
  // it folds before the first row at or after that message in serve's order.
  const start = useMemo(() => {
    const from = turns.findIndex(turn => turn.id === opened.from);
    if (from < 0) return 0;
    const since = new Set(turns.slice(from).map(turn => turn.id)), first = work.findIndex(turn => since.has(turn.id));
    return first < 0 ? work.length : first;
  }, [turns, work, opened.from]);
  const thread = useRef<HTMLOListElement>(null);
  const drawn = useRef(false);
  useEffect(() => { if (empty || work.length || shown.tail.length) drawn.current = true; }, [empty, work.length, shown.tail.length]);
  // One function for every row's press, so a row is not drawn again for a new one.
  const toggle = useCallback((id: string, open: boolean) => {
    if (thread.current) keepThreadPosition(thread.current);
    setHands(state => ({ of: state.of, map: new Map(state.map).set(id, open) }));
  }, []);
  const asked = useConversation(state => state.asked);
  useReplyNavigationOwner(thread, scope, asked, id => {
    // Words sent from here that serve has not taken yet are drawn already, at the end.
    if (shown.tail.some(row => row.kind === 'local' && row.turn.id === id)) return 'here';
    // One not read yet is read first, a page at a time from the oldest here, until it is here or the first turn is.
    if (!work.some(turn => turn.id === id)) {
      if (earlier.reading) return 'later';
      if (!earlier.more || earlier.failed) return 'gone';
      // Opened, the history reads its first page; open, the next one.
      if (earlierOpen) void earlier.readMore(); else setHand(map => new Map(map).set(EARLIER, true));
      return 'later';
    }
    setHand(map => new Map(map).set(EARLIER, true).set(id, true));
    return 'here';
  });
  const readOlder = () => { if (thread.current) keepThreadPosition(thread.current); void earlier.readMore(); };
  // Where the coordinator started again: before the message it started with (null until there is one). A message
  // drawn as no row of its own (sent into another, or sent again in its place) leaves its line before the next row in
  // serve's order, so a line is never folded away with it.
  const resets = useMemo(() => {
    const at = new Map<string | null, CoordinatorReset[]>(), all = [...earlier.resets, ...served.resets ?? []];
    if (!all.length) return at;
    // One walk back through serve's order: for each message, the first row drawn at or after it.
    const drawn = new Set([...work.map(turn => turn.id), ...shown.tail.map(row => row.turn.id)]), rowAt = new Map<string, string | null>();
    let next: string | null = null;
    for (let index = turns.length - 1; index >= 0; index--) {
      const id = turns[index]!.id;
      if (drawn.has(id)) next = id;
      rowAt.set(id, next);
    }
    const ids = new Set<string>();
    for (const reset of all) {
      if (ids.has(reset.id)) continue;
      ids.add(reset.id);
      const key = reset.beforeRequestId === null ? null : rowAt.get(reset.beforeRequestId) ?? null;
      at.set(key, [...at.get(key) ?? [], reset]);
    }
    return at;
  }, [earlier.resets, served.resets, turns, work, shown.tail]);
  const resetLines = (id: string | null) => resets.get(id)?.map(reset => <ResetLine key={reset.id} reset={reset} />) ?? [];
  // Folded, the history is counted as it opens: the turns of the snapshot before the fold and those before
  // it that the screen keeps (earlier.reach).
  const before = start < work.length ? shown.thread.findIndex(turn => turn.id === work[start]!.id) : shown.thread.length;
  const count = Math.max(0, before) + earlier.reach;
  const entrance = count > 0 && !earlierOpen && <EarlierRow key="earlier" count={count} beyond={earlier.beyond} reveal={() => toggle(EARLIER, true)} />;
  // A reset with no message yet stands before the first one that has not started, where it stays once that one does:
  // one serve has taken and not started yet, or else what is still on its way, or the end.
  const unstarted = work.findIndex(turn => turn.status === 'queued');
  const nextAt = unstarted < 0 ? work.length : unstarted;
  const all = [...work.map(turn => ({ kind: 'server' as const, turn })), ...shown.tail];
  // One list, each line and message keyed by itself, so a line that another message comes to stand after is never
  // taken down and drawn again.
  const rows = all.flatMap((row, at) => [
    at === start && entrance,
    ...at === nextAt ? resetLines(null) : [],
    ...at >= start || earlierOpen ? resetLines(row.turn.id) : [],
    <Fragment key={row.kind === 'local' && row.turn.stage === "refused" ? `refused:${row.turn.id}` : row.turn.id}>{drawRow(row, at)}</Fragment>,
  ]);
  if (start === all.length) rows.push(entrance);
  if (nextAt === all.length) rows.push(...resetLines(null));
  function drawRow(row: { kind: 'server'; turn: CoordinatorTurn } | (typeof shown.tail)[number], at: number) {
    if (row.kind === 'local')
      return <ThreadRow drawn={drawn} local={row.turn} waiting={shown.localWaiting.includes(row.turn)} open joined={NONE_TURNS} skills={skills} retry={retry} toggle={toggle} viewer={viewer.open} clock={clock} />;
    // Hidden history has no row yet: build its labels and messages only when it is opened.
    if (at < start && !earlierOpen) return null;
    const turn = row.turn;
    return <ThreadRow drawn={drawn} short={opened.replies.includes(turn.id) ? opened.short : NONE_SHORT} served={turn} waiting={!!turn.waiting} open={turn.waiting || (hand.get(turn.id) ?? at >= start)} joined={joinedTo.get(turn.id) ?? NONE_TURNS}
      skills={skills} retry={retry} toggle={toggle} viewer={viewer.open} clock={clock} handoff={handed.get(turn.id) ?? null} />;
  }
  // The rail runs through each turn's gutter, its 1px line from 7px in (--rail, its left edge), so it stays on whole
  // pixels; a turn's mark stands on it from its head, a gutter further in. A word with no place to fold (a path, an
  // address, a file's name) folds at any letter where it would outrun the conversation, as in the reader.
  // Empty is no message at all: the first one sent stands in the greeting's place as any message does.
  // The line between two rows is the lower one's, so it stands with it while the upper makes room (thread-position.ts carry).
  // The sheet's lines count from the surface's outer edge, so a framed surface's edge (--surface-edge) comes out of
  // the list's own padding.
  return <>
    <ol ref={thread} data-action-focus-scope tabIndex={-1} data-coordinator-thread data-reading-above={earlierOpen && earlier.reading || undefined} className={cn("pane-sheet relative m-0 list-none [&>li+li]:border-t [&>li+li]:border-line px-(--words) pt-1 pb-2 [overflow-wrap:anywhere] [--words:calc(var(--pane-inset)-var(--surface-edge,0px))] [--gutter:--spacing(6)] [--rail:7px] [--rail-nudge:0.5px] before:absolute before:top-5 before:bottom-5 before:left-[calc(var(--words)+var(--rail))] before:w-px before:bg-line", empty && "before:hidden")}>
      {empty && <ConversationStart />}
      {earlierOpen && (earlier.more || earlier.full) && <ReadOlder held={earlier.turns.length} full={earlier.full} reading={earlier.reading} failed={earlier.failed} read={readOlder} />}
      {rows}
    </ol>
    {viewer.viewer}
  </>;
});
