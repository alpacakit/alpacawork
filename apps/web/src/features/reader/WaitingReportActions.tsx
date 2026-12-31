import { createContext, useContext, useMemo, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { TaskDetail } from "@/data/types";
import { decideOf, isOther, isStop, offeredChoices, picksIn, readAnswerTo, type Choice, type Question } from "@/domain/questions";
import type { RowAnswer } from "@/domain/history-rows";
import { cn } from "@/lib/utils";
import { Icon } from "@/components/ui/icon";
import { Tag } from "@/components/ui/tag";
import { TextMark } from "@/components/ui/text-mark";
import { answerInDraft, currentInputDraftDocument, focusCoordinator, useInputDraftKey, useInputDraftLocked, useInputDraftSelector } from '@/features/coordinator/editor/draft';
import { answersIn, toggleAnswer, choiceAnswer, sameAnswer, sameQuestion } from '@/features/coordinator/editor/document';
import { useWriteDisabled } from '@/data/queries';
import { MarkdownBody, type MarkdownTask, type ReadGallery } from "./MarkdownBody";
import { questionChoiceKey, questionNoteKey } from "./markdown-gallery";
import { useCueAnswer } from "./answer-cue";
import { useAskedChoice } from "./swipe-refusal";
import { useReaderChoiceHeld } from './next-question';
import { useSteadyControl } from '@/lib/steady-control';
import { useShallow } from 'zustand/react/shallow';
import { useWorkspaceInfo } from '@/data/queries';
import { useDraftStore } from '@/features/forms/draft-store';
import { outgoing } from '@/features/coordinator/editor/outbox';
import { localFlag } from '@/features/coordinator/sent-mark';
import { useConversation } from '@/features/coordinator/coordinator';
import { writesOf } from '@/features/coordinator/handoff';
import { useUnknownAnswer } from '@/features/coordinator/shown';
import { LocalOutcome } from '@/features/coordinator/LocalOutcome';

/** An open question asked of the user: its ID, which an answer names, and what it asks as fixed when it was asked. */
type Asked = { id: string; questions: Question[] };

/**
 * The question the choices answer: `id`, the record drawn, while it is open and asked of the user, read from what
 * its record fixed when it was asked. Null for any other record, one asked of the parent and one closed.
 */
function useAsked(task: Pick<TaskDetail, "questions">, id: string | null): Asked | null {
  const question = id === null ? undefined : task.questions.find(each => each.id === id && each.destination.kind === "user");
  const questionId = question?.id, items = question?.decide;
  // Draft edits redraw the choices, but what was asked needs reading only when it changes.
  return useMemo(() => questionId === undefined || items === undefined ? null : { id: questionId, questions: decideOf(items) }, [questionId, items]);
}

/**
 * Choices toggle badges in the coordinator's draft (answerInDraft); after them each question offers Other (none of
 * them), chosen the same way, with the input brought up to say what instead. Sending happens only in its editor.
 */
function useWaitingAnswer(task: TaskDetail, question: string | null) {
  const { t } = useTranslation("reader");
  // Readable questions remain visible during refresh or offline restoration.
  // The shared write guard below owns whether their answers can be changed.
  const asked = useAsked(task, question);
  const draftKey = useInputDraftKey();
  const locked = useInputDraftLocked(draftKey);
  const selected = useInputDraftSelector(draftKey, (_, doc) => new Map(asked
    ? answersIn(doc(), task.id).filter(each => each.question === asked.id).map(each => [each.n, each.answer])
    : []));
  // Sent, an answer leaves the input before the question closes: until then the card says which one was given. This
  // device's request says it until its result comes; from then the result's answer to this question does, as the Task
  // may be read later than the conversation. A result that did not answer it leaves the question waiting again.
  const root = useWorkspaceInfo(info => info.root);
  const sent = useDraftStore(useShallow(state => new Map(asked
    ? outgoing(state.entries, root).filter(item => localFlag(item) === 'on').flatMap(item => answersIn(item.doc, task.id))
      .filter(each => each.question === asked.id).map(each => [each.n, each.answer])
    : [])));
  const recorded = useConversation(view => asked ? view.conversation?.turns.flatMap(writesOf)
    .find(write => write.kind === 'answered' && write.question === asked.id)?.parts : undefined);
  const given = useMemo(() => asked && recorded ? picksIn(asked.questions, recorded) : sent, [asked, recorded, sent]);
  // A choice only puts an answer in the input: it waits for the last message only once that can no longer be taken back.
  const unadmitted = useReaderChoiceHeld(task.id);
  // Those waits are short in ordinary use, so the choices dim only when one lasts; a press in one toggles once it ends,
  // while the same question is still asked (useSteadyControl).
  const steady = useSteadyControl(useWriteDisabled(task.id) || locked || unadmitted, () => asked?.id);
  const disabled = steady.disabled;
  const cueAnswer = useCueAnswer(disabled);
  const answer = (question: Question, choice: Choice) => steady.press((event: MouseEvent<HTMLElement>) => {
    if (!asked) return;
    const badge = choiceAnswer(task, asked.id, question, choice);
    const button = event.currentTarget;
    const picked = answersIn(currentInputDraftDocument(draftKey), task.id)
      .some(each => sameQuestion(each, { question: asked.id, n: question.n }) && each.answer === choice.answer);
    // Other put in asks for the words that say what instead.
    const write = isOther(question, choice) && !picked ? { task: task.id, question: asked.id, n: question.n } : null;
    answerInDraft(draftKey, doc => {
      const next = toggleAnswer(doc, task, badge);
      cueAnswer({ button, task: task.id, question: asked.id, n: question.n, answer: choice.answer, adds: answersIn(next, task.id).some(each => sameQuestion(each, { question: asked.id, n: question.n })) });
      return next;
    }, write);
  });
  // A press leaves focus where it is (the person's, in the input, or none): on a phone the input losing it puts the
  // keyboard down under the press, as gaining it raises it. Keys and a computer's opened input are as before.
  const keepFocus = (event: MouseEvent) => event.preventDefault();
  const renderChoice = (question: Question, choice: Choice, onFollow: (id: string) => void, gallery?: ReadGallery, galleryReportKey?: string) => {
    // An answer put back in the input after one was sent waits again.
    const shownAnswer = selected.has(question.n) ? undefined : given.get(question.n);
    return <ChoiceItem key={choice.answer} task={task} onFollow={onFollow}
      question={question} choice={choice} selected={selected.get(question.n) === choice.answer} className={cn(CHOICE_BOX, "h-auto bg-surface")}
      sent={shownAnswer === choice.answer} answered={shownAnswer !== undefined}
      gallery={gallery} galleryReportKey={galleryReportKey}
      recommendedWord={t("brief.recommended")} stopMarkWord={t("answer.stopMark")} chosenWord={t("answer.chosen")}
      press={{ disabled, onMouseDown: keepFocus, onClick: answer(question, choice) }} />;
  };
  return { asked, renderChoice };
}

/** A choice's box, the same while it waits (a button) and once closed (a record of it). */
const CHOICE_BOX = "min-h-control-sm narrow:min-h-11 px-3 py-1 text-left text-sm whitespace-normal";
/** The choice that was given as the answer: sent and on its way, or the one that closed the question. */
const GIVEN = "border-party-you bg-you-ground";

/**
 * One choice of a question as both its waiting and its closed form draw it: its name, the recommended mark, what
 * choosing it means and what the asker said about it. `press` makes it the waiting question's button; without it the
 * choice is a record of what was offered, in a box of the same shape and place as that button, and `selected` adds the
 * check that says it was picked. Recommended stands inside the box right after the name either way, so which choice was
 * recommended reads from the names alone. `sent` marks a waiting question's button as that record does, once it was sent.
 * While the question waits on you, the mark and its reason take the orange of that; on a record, and from the moment
 * an answer is sent (`answered`, the same for every choice of the question), both are quiet, so the given box's colour
 * is the only one.
 */
function ChoiceItem({ task, onFollow, question, choice, selected, sent = false, answered = false, className, gallery, galleryReportKey, recommendedWord, stopMarkWord, chosenWord, press }: {
  task: MarkdownTask; onFollow: (id: string) => void; question: Question; choice: Choice; selected: boolean; sent?: boolean; answered?: boolean;
  /** The waiting question's choice classes; a closed choice keeps its own quiet face. */ className?: string;
  gallery?: ReadGallery; galleryReportKey?: string;
  recommendedWord: string; stopMarkWord: string; chosenWord?: string;
  press?: { disabled: boolean; onMouseDown: (event: MouseEvent<HTMLElement>) => void; onClick: (event: MouseEvent<HTMLElement>) => void };
}) {
  const other = isOther(question, choice), recommended = choice.recommended !== null;
  const given = press ? sent : selected, quiet = !press || answered;
  const choiceGalleryKey = galleryReportKey ? questionChoiceKey(galleryReportKey, question.n, choice.answer) : undefined;
  const face = <>
    {other && <Icon name="edit" strokeWidth={1.75} className="size-3.5 flex-none text-muted" />}
    <span className={!press && !selected ? "text-soft" : undefined}>{choice.name}</span>
    {recommended && <Tag data-recommended tone={quiet ? undefined : "recommended"}>{recommendedWord}</Tag>}
    {isStop(question, choice) && <Icon name="close" aria-label={stopMarkWord} className="size-3.5 flex-none text-muted" />}
    {given && <><Icon name="check" className="size-3.5 flex-none text-party-you" /><span className="sr-only">{chosenWord}</span></>}
  </>;
  return <div className={cn("min-w-0", choice.text && "w-full")}>
    {press ? <Button variant="outline" aria-pressed={selected} className={cn(className,
      other && !selected && !given && "border-dashed bg-transparent text-muted hover:text-ink", selected && "border-turn bg-picked hover:bg-picked-hover", given && GIVEN)}
      disabled={press.disabled} onMouseDown={press.onMouseDown} onClick={press.onClick}>{face}</Button>
      : <div data-answer-choice={selected || undefined} className={cn("inline-flex items-center justify-center gap-1.5 rounded-control border border-solid", CHOICE_BOX,
        given ? GIVEN : "border-line")}>{face}</div>}
    {choice.text ? <div className="mt-type-close pl-3"><MarkdownBody text={choice.text} task={task} onFollow={onFollow} report gallery={gallery} galleryReportKey={choiceGalleryKey} /></div> : null}
    {choice.recommended ? <p data-recommended-why className={cn("m-0 mt-type-close pl-3 text-sm", quiet ? "text-muted" : "text-turn")}>{choice.recommended}</p> : null}
  </div>;
}

/**
 * The quiet panel a question takes in History: each question with its number among them, what it says, its choices,
 * something under them, then its note. The waiting question and a closed one read the same surface; only what their
 * choices are (pressable, or a record with what was picked) and what stands under them differ.
 */
function QuestionPanel({ mode, framed = false, questions, task, onFollow, gallery, galleryReportKey, renderChoice, under, after }: {
  /** Waiting questions and closed ones share the surface; `closed` says its own place in the record. */
  mode: "waiting" | "closed";
  /** Inside a framed History turn card: separate with a top hairline instead of nesting another boxed surface. */
  framed?: boolean;
  questions: readonly Question[]; task: MarkdownTask; onFollow: (id: string) => void;
  gallery?: ReadGallery; galleryReportKey?: string;
  renderChoice: (question: Question, choice: Choice) => ReactNode; under?: (question: Question) => ReactNode; after?: ReactNode;
}) {
  const { t } = useTranslation("reader");
  const count = questions.length;
  // Keep every offered item in the record so later questions and notes stay in place.
  const choices = (question: Question) => offeredChoices(question,
    { stop: t("answer.stop"), other: t(question.choices.length ? "answer.other" : "answer.write") });
  return <div data-waiting-report-actions={mode === "waiting" || undefined} data-closed-question={mode === "closed" || undefined}
    className={cn("scroll-my-20 mt-type-close", framed ? "border-t border-line pt-2" : "rounded-box bg-well px-4 py-3 narrow:px-3")}>
    {questions.map((question, at) => <section key={question.n} data-question={question.n} data-written={question.choices.length ? undefined : ""}
      className={cn("scroll-my-20 py-2", at > 0 && "mt-1 border-t border-line pt-3")}>
      <p data-question-number className="m-0 text-xs text-muted tabular-nums">{t("answer.question", { total: count, n: at + 1 })}</p>
      <h3 className="m-0 mt-type-close text-md font-semibold">{question.ask}</h3>
      <div role="group" aria-label={question.ask} className={cn("mt-type-close flex flex-wrap gap-1.5",
        // Choices that carry their own words stand one under another: a line between them keeps each choice's words with it.
        question.choices.some(choice => choice.text) && "gap-y-type-section")}>
        {choices(question).map(choice => renderChoice(question, choice))}
      </div>
      {under?.(question)}
      {question.note && <div className="mt-type-block"><MarkdownBody text={question.note} task={task} onFollow={onFollow} gallery={gallery} galleryReportKey={galleryReportKey ? questionNoteKey(galleryReportKey, question.n) : undefined} /></div>}
    </section>)}
    {after}
  </div>;
}

/** The open Task as the feed holds it now, whole: its rows hold only what they draw of it (ReportFeed), and answering
 * needs all of it, current (its hash, its questions). */
export const FeedTask = createContext<TaskDetail | null>(null);

export function FeedWaitingActions({ question, framed, gallery, galleryReportKey, onFollow }: { question: string; framed?: boolean; gallery?: ReadGallery; galleryReportKey?: string; onFollow: (id: string) => void }) {
  const task = useContext(FeedTask);
  if (!task) throw new Error("FeedWaitingActions stands inside a feed");
  return <WaitingReportActions task={task} question={question} framed={framed} gallery={gallery} galleryReportKey={galleryReportKey} onFollow={onFollow} />;
}

/**
 * The open question `question` asked of the user in the column, under its report, on a quiet panel: each question with
 * its number among them, what it says, and its choices to press (as small as the column's other controls on a wide screen).
 */
export function WaitingReportActions({ task, question, framed = false, gallery, galleryReportKey, onFollow }: { task: TaskDetail; question: string; framed?: boolean; gallery?: ReadGallery; galleryReportKey?: string; onFollow: (id: string) => void }) {
  const { t } = useTranslation("reader");
  const { asked, renderChoice } = useWaitingAnswer(task, question);
  const refused = useAskedChoice(state => state.asked);
  const unknown = useUnknownAnswer(task.id, asked?.id);
  if (!asked) return null;
  const { questions } = asked;
  return <QuestionPanel mode="waiting" framed={framed} questions={questions} task={task} onFollow={onFollow} gallery={gallery} galleryReportKey={galleryReportKey}
    after={unknown && <div className="mt-2 text-sm"><LocalOutcome turn={unknown} /></div>}
    renderChoice={(question, choice) => renderChoice(question, choice, onFollow, gallery, galleryReportKey)}
    under={question => <p data-ask-hint role="status" className="m-0 text-sm text-turn not-empty:mt-2">
      {!!refused && sameAnswer(refused, { task: task.id, question: asked.id, n: question.n }) && (refused.words
        ? <Button variant="ref" className="text-turn decoration-turn pointer-coarse:min-h-11" onClick={() => focusCoordinator({ task: task.id, question: asked.id, n: question.n })}>{t(refused.said ? "swipe.writeAfterOther" : "swipe.otherWords")}</Button>
        : !refused.said && t(question.choices.length ? "swipe.choose" : "swipe.write"))}</p>} />;
}

/**
 * A closed question asked of the user, as its row reads when opened: the question as it was asked (what it says, its
 * choices and note) on the same quiet panel as one still waiting, with the choice it was answered with marked and the
 * words written with it said under them. The choices are a record, never buttons; a question put to another AI never
 * comes here (ReportFeed asks for the user's own).
 */
export function ClosedQuestion({ task, asked, answer, framed = false, gallery, galleryReportKey, onFollow }: {
  task: MarkdownTask;
  /** The question as the Task's projection fixed it when it was asked. */
  asked: TaskDetail["questions"][number];
  /** The answer that closed it, when it was answered: the choices it named and the words it was written with. */
  answer?: RowAnswer;
  framed?: boolean;
  gallery?: ReadGallery;
  galleryReportKey?: string;
  onFollow: (id: string) => void;
}) {
  const { t } = useTranslation("reader");
  const questions = useMemo(() => decideOf(asked.decide), [asked.decide]);
  const said = useMemo(() => readAnswerTo(questions, answer ?? {}, asked.taskId), [questions, answer, asked.taskId]);
  const written = said.words;
  return <QuestionPanel mode="closed" framed={framed} questions={questions} task={task} onFollow={onFollow} gallery={gallery} galleryReportKey={galleryReportKey}
    renderChoice={(question, choice) => <ChoiceItem key={choice.answer} task={task} onFollow={onFollow}
      question={question} choice={choice} selected={said.picks.get(question.n) === choice.answer}
      gallery={gallery} galleryReportKey={galleryReportKey}
      recommendedWord={t("brief.recommended")} stopMarkWord={t("answer.stopMark")} chosenWord={t("answer.chosen")} />}
    after={written && <div data-question-answer className="mt-3 flex flex-col gap-1 rounded-control border border-solid border-party-you/30 bg-you-ground px-4 py-2 narrow:px-3">
      <p className="m-0 flex items-center gap-1.5 text-xs text-soft"><TextMark><Icon name="human" className="size-3.5 text-party-you" /></TextMark>{t("answer.yourAnswer")}</p>
      <p className="m-0 whitespace-pre-wrap text-base" dir="auto">{written}</p></div>} />;
}
