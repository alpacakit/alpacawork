import type { HistoryEvent } from "@/domain/history";
import { useContext } from "react";
import { useViewStore } from "@/state/view-store";
import { FeedTask } from "../WaitingReportActions";
import type { TurnFollow, TurnVerdict } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { continued, notUsed, sentBack } from "@/domain/history-turns";
import { choiceWord, logKey } from "@alpacawork/contract";
import { EndWord, meantEnding, Said, SENT_BACK_INK, useEndingWords, useRowWords, useTurnWords, verdictIcon, verdictTone, type Ends } from "./turn-words";

/** Who decided: whoever a question was put to, or else the one the caller names. */
function useJudge(verdict: TurnVerdict, by: string | null, taskId: string) {
  const { t } = useTurnWords();
  const parent = useContext(FeedTask)?.parent;
  const seat = verdict.actorTask ?? verdict.question?.askedTo;
  if (verdict.by === "user") return t("turns.you");
  if (verdict.by === "coordinator") return by ?? t("reportFeed.row.party.coordinator");
  if (seat === taskId) return t("reportFeed.row.party.self");
  if (seat || verdict.by === "asker") return seat || parent
    ? t("turns.parentOf", { task: seat ?? parent }) : t("reportFeed.row.party.parent");
  return by;
}
const ink = (verdict: TurnVerdict) => sentBack(verdict) ? SENT_BACK_INK : verdictTone(verdict);
const whyOf = (verdict: TurnVerdict, reason: ReturnType<typeof useTurnWords>["reason"]) => notUsed(verdict)
  ? reason(verdict.cause ? [[verdict.cause, 1]] : [], verdict.aspects.map(aspect => [aspect, 1] as const), verdict.note ? [verdict.note] : []) : "";

/** Who took whose result, and how: the verdict in its colour and mark, as the turn's verdicts have it. `at`: its time, where its row does not say it. */
export function VerdictHead({ verdict, ends, at }: { verdict: TurnVerdict; ends: Ends | null; at?: string }) {
  const { t, clock } = useTurnWords();
  // A result's own word when it was judged; else what was asked of it, said apart (to go on, or held).
  const said = useRowWords()(continued(verdict) ? "onward" : "verdict", ends, { took: t(`turns.took.${verdict.code}`) }, `turns.took.${verdict.code}`);
  // The mark stays at the head of its words, which wrap beside it; what follows them (when, and a way to the record) wraps
  // whole, never one mark of it alone on a line. Only the verdict word is bold, wherever it is shown.
  return <span data-verdict={verdict.code} className="inline-flex min-w-0 items-baseline gap-1"><span className="flex-none self-start pt-[0.2em]" style={{ color: ink(verdict) }}><Icon name={verdictIcon(verdict)} className="size-3.5" /></span>
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2"><span className="min-w-0 [word-break:auto-phrase]"><Said k={said.k} values={said.values} tone={ink(verdict)} /></span>
      <VerdictCompletion verdict={verdict} />
      {at && <span className="whitespace-nowrap tabular-nums text-soft">{clock(at)}</span>}</span></span>;
}
export function VerdictCompletion({ verdict }: { verdict: TurnVerdict }) {
  const { t } = useTurnWords();
  const { origin, source, actorTask } = verdict;
  if (origin !== "own_done" || !source || !actorTask) return null;
  return <button type="button" className="whitespace-nowrap rounded-sm text-xs text-soft underline decoration-muted underline-offset-4 hover:text-ink"
    onClick={event => useViewStore.getState().openTask(actorTask, {
      reader: true, pane: "task", event: logKey(actorTask, source), returnTo: event.currentTarget,
    })}>{t("turns.verdict.onCompletion")}</button>;
}

/** The short reason and any later result drawn beneath a verdict. */
export function useVerdictDetails(verdict: TurnVerdict | null, jump?: (id: string) => void) {
  const { t, reason } = useTurnWords();
  const next = verdict && sentBack(verdict) ? verdict.next : null;
  return {
    ink: verdict ? ink(verdict) : undefined,
    reason: verdict ? whyOf(verdict, reason) : "",
    after: next ? <span className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
      <span>{t("turns.after.label")}</span><After next={next} jump={jump && next.job ? () => jump(next.job!) : undefined} quiet compact />
    </span> : null,
  };
}

/** The choices an answer named, after its words: each choice's own word first, and whether it was the one recommended. */
export function AnswerPicks({ picks }: { picks: NonNullable<HistoryEvent["picks"]> }) {
  const { t } = useTurnWords();
  const many = picks.length > 1;
  return <>{picks.map(pick => { const word = choiceWord(pick.choice), rest = pick.choice.trim().slice(word.length).trim();
    return <span key={pick.n} className="contents">{pick.n > picks[0]!.n && <span aria-hidden className="text-soft">·</span>}
      <span className="whitespace-nowrap font-semibold text-ink"><span className="mr-1 inline-block align-[-0.15em]"><Icon name="dot" className="size-3.5" /></span>{many ? `${pick.n} ${word}` : word}</span>
      {rest && <span className="text-ink [word-break:auto-phrase]">{rest}</span>}
      {pick.recommended !== null && <><span aria-hidden className="text-soft">·</span><span className={pick.recommended ? "text-soft" : "text-ink"}>{t(pick.recommended ? "turns.pick.recommended" : "turns.pick.other")}</span></>}</span>; })}</>;
}

/**
 * How a turn's result was answered, right under that result and apart from the work below it: the verdict leads its
 * row, and its reason and what came of it follow, their words starting in one column with every other verdict's.
 * What the result's own line already says (who answered its question, and when) is not said again.
 */
export function TurnVerdicts({ verdicts, byOf, result, taskId }: { verdicts: readonly TurnVerdict[]; byOf: (verdict: TurnVerdict) => string | null; /** The address of what its turn ended on, shown right above. */ result?: string; taskId: string }) {
  return <div data-turn-verdicts className="mb-(--ground-room) ml-(--gutter) grid grid-cols-[max-content_1fr] gap-x-3 gap-y-2.5 text-xs">
    {verdicts.map((verdict, i) => <TurnVerdictRows key={i} verdict={verdict} by={byOf(verdict)} result={result} taskId={taskId} />)}</div>;
}

function TurnVerdictRows({ verdict, by, result, taskId }: { verdict: TurnVerdict; by: string | null; result?: string; taskId: string }) {
  const { t, clock, reason } = useTurnWords();
  const { question, next } = verdict;
  const judge = useJudge(verdict, by, taskId);
  // Another question's: quieter than the turn's own, and named first. The turn's own question says who answered it and when.
  const own = !!question && !!result?.endsWith(`:${question.id}`), other = !!question && !own;
  const about = [other && question.title ? t("turns.verdict.question", { title: question.title }) : null, own || !verdict.at ? null : clock(verdict.at)].filter(Boolean).join(" · ");
  const why = whyOf(verdict, reason);
  // Told from this Task's side as the work is: whoever judged its result, and how.
  const ends: Ends | null = judge ? { side: "in", who: judge, from: "" } : null;
  return <div data-verdict={verdict.code} className="col-span-2 grid grid-cols-subgrid items-baseline gap-y-1">
    <span className={`col-span-2 flex min-w-0 flex-wrap items-baseline gap-x-3 ${other ? "opacity-75" : ""}`}><VerdictHead verdict={verdict} ends={ends} />
      {about && <span className="min-w-0 tabular-nums text-soft [word-break:auto-phrase]">{about}</span>}</span>
    {why && <><span className="text-soft">{t("turns.reason")}</span><span className="min-w-0 text-ink [word-break:auto-phrase]">{why}</span></>}
    {sentBack(verdict) && next && <><span className="text-soft">{t("turns.after.label")}</span><span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-row-words"><After next={next} quiet /></span></>}</div>;
}

/** What came of a result sent back: the one put right, and how that was taken. `quiet`: beside the turn's own verdict, which it must not outweigh. */
function After({ next, jump, quiet, compact }: { next: TurnFollow; jump?: () => void; quiet?: boolean; compact?: boolean }) {
  const { t, clock } = useTurnWords();
  // Its time is when it ended so: a report's own only where nobody has taken it yet.
  const at = next.at && next.end !== "working" ? clock(next.at) : null;
  const words = !at ? t("turns.after.asked") : next.end !== "reported" ? next.later ? t("turns.after.later", { at }) : at
    : t("turns.after.result", { at });
  const endingWords = useEndingWords();
  // The fix stopped or went wrong before its result: said as its Run's end is said, never as set aside.
  const ended = next.end === "interrupted" && next.interruption ? <span className={meantEnding(next.interruption) ? "text-soft" : "text-error"}>{endingWords(next.interruption)}</span> : null;
  return <>{jump ? <button type="button" data-turn-jump onClick={jump} className={`rounded-sm text-left tabular-nums underline decoration-muted underline-offset-4 hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ink ${compact ? "min-w-0 truncate" : "-mx-1 min-h-6 px-1 narrow:relative narrow:after:absolute narrow:after:inset-x-0 narrow:after:-inset-y-2.5 narrow:after:content-['']"}`}>{words}</button>
    : <span className="tabular-nums">{words}</span>}{ended ?? <EndWord end={next.end} quiet={quiet} />}</>;
}
