import { useTaskReport } from './use-task-report';
import { Fragment, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { useReaderPeople } from "@/data/queries";
import type { Task } from "@/data/types";
import type { ReasonedTurn } from "@/domain/lead";
import { causeReason, causeSentence, isUsageLimit, type ErrorCause } from "@/domain/run-labels";
import { problemReasonText } from "@/data/client";
import { intentAbout, sendIntent, useIntentReady } from "@/features/coordinator/reader-send";
import { focusCoordinator, intendInDraft, useInputDraftKey, useInputDraftLocked, useInputDraftSelector } from "@/features/coordinator/editor/draft";
import { hasReaderOperation } from "@/features/coordinator/editor/document";
import { Icon } from "@/components/ui/icon";
import { useReaderCard } from "./next-question";
import { useNow } from "@/state/clock";
import { useResumeLater } from "./ResumeLater";
import { resetWords } from "@/domain/limits";

/** A refused wake's code (wakeBlock's), as its words are named; another code is a refusal said in general. */
const blockKeys: Record<string, string> = {
  no_profile: "noProfile", too_deep: "depth", too_many_children: "children",
  responsible_missing: "responsibleUnavailable", not_resumable: "notResumable",
};

/** The name a turn's reason is said by: its sentence in the reader (ui:turn.reason) and its short word on a row (tree:status.turn). */
export const turnReasonKey = (turn: ReasonedTurn) => turn.reason === "blocked" ? blockKeys[turn.code ?? ""] ?? "refused" : turn.reason;

/**
 * A turn's reason in a sentence; only the limit says a count (how many wait behind it), a failure whose cause is
 * known (failureCause) says that cause's sentence (causeWords) instead, and a refused wake says the business reason serve kept with it.
 */
export const turnSentence = (turn: ReasonedTurn, t: TFunction<"ui">, causeWords?: string | null) => turn.reason === "limit"
  ? t("turn.reason.limit", { count: turn.count ?? 0 })
  // A refused wake whose business reason serve kept (selection_required and the rest) is said as any refusal's reason is.
  : turn.reason === "blocked" && turn.problemReason ? problemReasonText(turn.problemReason)
  : turn.reason === "failed" && causeWords ? causeWords : t(`turn.reason.${turnReasonKey(turn)}`);

/**
 * Why the user's turn came when it is not a review or a question (the ball's reason): automatic wakes stopped at their
 * limit (how many wait behind it), a delivery whose receipt is unknown, a refused wake (its code), a failure of what the
 * user asked. Where the turn is answered (the reader names its `task`), the limit offers Continue and a failure
 * Continue with the same AI, with another AI, or Stop: requests go to the coordinator, Stop reports directly. A failure's
 * known `cause` names what it was.
 */
export function TurnReason({ turn, task, cause, className }: { turn: ReasonedTurn; task?: Task; cause?: ErrorCause | null; className?: string }) {
  const { t, i18n } = useTranslation("ui");
  const now = useNow();
  // A failure on a usage limit, where it is answered, can also be continued later with the same AI.
  if (task && turn.reason === "failed" && cause && isUsageLimit(cause.cause))
    return <LimitTurnReason turn={turn} task={task} cause={cause} className={className} />;
  const words = turnSentence(turn, t, cause ? causeSentence(cause, t, now, i18n.language) : null);
  return <TurnBody turn={turn} task={task} cause={cause} className={className} words={words} />;
}

/** The buttons stand on their own row under the sentence, so the sentence keeps its line height to its last line. */
function TurnBody({ turn, task, cause, className, words, line, later, picker, confirmRetry }: {
  turn: ReasonedTurn; task?: Task; cause?: ErrorCause | null; className?: string; words: string;
  line?: string | null; later?: ReactNode; picker?: ReactNode; confirmRetry?: string | null;
}) {
  const actions = task ? turnActions(turn) : [];
  return <span data-turn-reason={turn.reason} data-turn-cause={turn.reason === "failed" && cause ? cause.cause : undefined} className={className}>
    {actions.length ? <><span className="block">{words}</span>{line && <span data-resume-line className="block">{line}</span>}
      <TurnActions actions={actions} task={task!} later={later} confirmRetry={confirmRetry} />{picker}</> : words}
  </span>;
}

/**
 * A stop on a usage limit: the cause and when it resets, then what continuing later is at (pending, skipped, or why it
 * cannot be), with Continue later beside Continue with the same AI. The choices themselves are left to the buttons.
 */
function LimitTurnReason({ turn, task, cause, className }: { turn: ReasonedTurn; task: Task; cause: ErrorCause; className?: string }) {
  const { t, i18n } = useTranslation("ui");
  const now = useNow();
  const later = useResumeLater(task);
  const reset = resetWords(cause.resetsAt ?? null, now, i18n.language, t as (key: string, options?: Record<string, unknown>) => string);
  const words = !later ? causeSentence(cause, t, now, i18n.language) : reset
    ? t("resume.stoppedUntil", { reason: causeReason(cause.cause, t), reset }) : t("resume.stopped", { reason: causeReason(cause.cause, t) });
  return <TurnBody turn={turn} task={task} cause={cause} className={className} words={words}
    line={later?.line} later={later?.button} picker={later?.picker} confirmRetry={later?.confirmNow} />;
}

type TurnAction = "continue" | "retry" | "switch" | "stop";
/** Continue on a limit; on a failure, continue with the same AI or another, or Stop; other turns are answered elsewhere. */
const turnActions = (turn: ReasonedTurn): readonly TurnAction[] => turn.reason === "limit" ? ["continue"] : turn.reason === "failed" ? ["retry", "switch", "stop"] : [];

/**
 * The turn's buttons: Continue and Continue with the same AI send their intent at once; Continue with another AI puts
 * its line in the input, as a send-back does, for the person to say which AI before sending; Stop reports directly
 * with the displayed Task versions.
 */
function TurnActions({ actions, task, later, confirmRetry }: { actions: readonly TurnAction[]; task: Task; later?: ReactNode; confirmRetry?: string | null }) {
  const { t } = useTranslation("ui");
  // Continue with the same AI gives up a pending reservation: it says so on a line of its own, and goes on from there.
  const [asking, setAsking] = useState(false);
  const people = useReaderPeople(task.id);
  const card = useReaderCard();
  const ready = useIntentReady(task);
  const draftKey = useInputDraftKey();
  const draftLocked = useInputDraftLocked(draftKey);
  const hasOp = useInputDraftSelector(draftKey, (_, doc) => hasReaderOperation(doc()));
  const report = useTaskReport(task, people, card);
  const words: Record<TurnAction, string> = { continue: t("turn.continue"), retry: t("turn.retry"), switch: t("turn.switch"), stop: t("turn.stop") };
  const press = (action: TurnAction) => {
    if (action === "stop") report.submit("stop");
    else if (action === "switch") { if (intendInDraft(draftKey, task, intentAbout(task, action, people), t("reader:intent.switch"))) focusCoordinator(); }
    else sendIntent(intentAbout(task, action, people), card);
  };
  const disabled = (action: TurnAction) => action === "stop" ? !report.ready
    : action === "switch" ? !ready || draftLocked || hasOp : !ready;
  const confirming = asking && !!confirmRetry;
  // Continue later stands beside Continue with the same AI: both go on with the same conversation.
  return <><span className="mt-2 flex flex-wrap gap-2">{actions.map((action) => <Fragment key={action}><Button variant="outline" data-turn-action={action} className="min-h-6 px-2 text-xs"
    disabled={disabled(action)} aria-expanded={action === "retry" && confirmRetry ? confirming : undefined}
    onClick={() => action === "retry" && confirmRetry ? setAsking(!confirming) : press(action)}>{action === "switch" && <Icon name="edit" className="size-3.5" />}{words[action]}</Button>
    {action === "retry" && later}</Fragment>)}</span>
    {confirming && <span data-resume-confirm className="mt-2 flex flex-wrap items-center gap-2">{confirmRetry}
      <Button variant="outline" data-turn-action="retry-confirm" className="min-h-6 px-2 text-xs" disabled={disabled("retry")}
        onClick={() => { setAsking(false); press("retry"); }}>{t("resume.confirmGo")}</Button></span>}</>;
}
