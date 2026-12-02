import { useContext } from "react";
import { FeedTask } from "../WaitingReportActions";
import type { TurnFollow, TurnVerdict } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { notUsed, sentBack } from "@/domain/history-turns";
import { EndWord, Said, SENT_BACK_INK, useTurnWords, verdictIcon, verdictTone } from "./turn-words";

/** Who decided: whoever a question was put to, or else the one the caller names. */
function useJudge(verdict: TurnVerdict, by: string | null, taskId: string) {
  const { t } = useTurnWords();
  const parent = useContext(FeedTask)?.parent;
  const asked = verdict.question?.askedTo;
  return !verdict.question ? by : asked === null ? t("reportFeed.row.party.you") : asked === taskId ? t("reportFeed.row.party.self")
    : asked === parent ? t("reportFeed.row.party.parent") : asked!;
}
const ink = (verdict: TurnVerdict) => sentBack(verdict) ? SENT_BACK_INK : verdictTone(verdict);
const whyOf = (verdict: TurnVerdict, reason: ReturnType<typeof useTurnWords>["reason"]) => notUsed(verdict)
  ? reason(verdict.cause ? [[verdict.cause, 1]] : [], verdict.aspects.map(aspect => [aspect, 1] as const), verdict.note ? [verdict.note] : []) : "";

/**
 * Who took a job's report, and how, as a row of its own beside whoever decided it: never on the line of the one whose
 * result it was. A result not used says why, and what became of it. `mark`: its mark in the words, where no line carries it.
 */
export function Verdict({ verdict, by, taskId, jump, mark }: { verdict: TurnVerdict; by: string | null; taskId: string; jump?: () => void; mark: boolean }) {
  const { t, clock, reason, spaced } = useTurnWords();
  const { question, next } = verdict;
  const tone = verdictTone(verdict), back = notUsed(verdict);
  const what = question?.title ? t("turns.judge.question", { title: question.title }) : t(back ? "turns.judge.report" : "turns.judge.contents"), took = t(`turns.took.${verdict.code}`);
  const judge = useJudge(verdict, by, taskId);
  const who = judge ? spaced(judge) : "", at = verdict.at ? clock(verdict.at) : "";
  const says = <span className="min-w-0 text-ink [word-break:auto-phrase]">{mark && <span className="mr-1 inline-block align-[-0.15em]" style={{ color: ink(verdict) }}><Icon name={verdictIcon(verdict)} className="size-3.5" /></span>}
    <Said k={`turns.judge.${who ? at ? "byAt" : "by" : at ? "at" : "none"}`} values={{ who, at, what, took }} tone={ink(verdict)} /></span>;
  if (!back) return <span data-verdict={verdict.code}>{says}</span>;
  const why = whyOf(verdict, reason);
  return <span data-verdict={verdict.code} className="flex min-w-0 flex-col gap-0.5 rounded-sm px-2 py-1" style={{ background: `color-mix(in oklab, ${tone} 13%, transparent)` }}>{says}
    {why && <span className="text-ink [word-break:auto-phrase]"><span className="text-soft">{t("turns.reason")} </span>{why}</span>}
    {sentBack(verdict) && (next ? <span className="flex flex-wrap items-center gap-x-1.5 text-soft"><span>{t("turns.after.label")}</span><After next={next} jump={jump} of="report" /></span>
      : <span className="text-soft">{t("turns.noMore")}</span>)}</span>;
}

/**
 * How a turn's result was answered, right under that result and apart from the work below it: the verdict leads its
 * row, and its reason and what came of it follow, their words starting in one column with every other verdict's.
 * What the result's own line already says (who answered its question, and when) is not said again.
 */
export function TurnVerdicts({ verdicts, byOf, result, taskId }: { verdicts: readonly TurnVerdict[]; byOf: (verdict: TurnVerdict) => string | null; /** The address of what its turn ended on, shown right above. */ result?: string; taskId: string }) {
  return <div data-turn-verdicts className="mt-2 mb-4 ml-(--gutter) grid grid-cols-[max-content_1fr] gap-x-3 gap-y-2.5 text-xs">
    {verdicts.map((verdict, i) => <TurnVerdictRows key={i} verdict={verdict} by={byOf(verdict)} result={result} taskId={taskId} />)}</div>;
}

function TurnVerdictRows({ verdict, by, result, taskId }: { verdict: TurnVerdict; by: string | null; result?: string; taskId: string }) {
  const { t, clock, reason } = useTurnWords();
  const { question, next } = verdict;
  const judge = useJudge(verdict, by, taskId);
  // Another question's: quieter than the turn's own, and named first. The turn's own question says who answered it and when.
  const own = !!question && !!result?.endsWith(`:${question.id}`), other = !!question && !own;
  const about = [other && question.title ? t("turns.verdict.question", { title: question.title }) : null, own ? null : judge, own || !verdict.at ? null : clock(verdict.at)].filter(Boolean).join(" · ");
  const why = whyOf(verdict, reason);
  return <div data-verdict={verdict.code} className="col-span-2 grid grid-cols-subgrid items-baseline gap-y-1">
    {/* On a phone the verdict's line spans both columns, so the names' column is only as wide as the names. */}
    <span className="contents narrow:col-span-2 narrow:flex narrow:flex-wrap narrow:items-baseline narrow:gap-x-3">
      <span className={`whitespace-nowrap ${other ? "text-soft" : "font-semibold"}`} style={other ? undefined : { color: ink(verdict) }}>
        <span className="mr-1 inline-block align-[-0.15em]" style={{ color: ink(verdict) }}><Icon name={verdictIcon(verdict)} className="size-3.5" /></span>{t(`turns.took.${verdict.code}`)}</span>
      <span className="min-w-0 tabular-nums text-soft [word-break:auto-phrase]">{about}</span></span>
    {why && <><span className="text-soft">{t("turns.reason")}</span><span className="min-w-0 text-ink [word-break:auto-phrase]">{why}</span></>}
    {sentBack(verdict) && next && <><span className="text-soft">{t("turns.after.label")}</span><span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-row-words"><After next={next} of="turn" quiet /></span></>}</div>;
}

/** What came of a result sent back: the one put right, and how that was taken. `quiet`: beside the turn's own verdict, which it must not outweigh. */
function After({ next, jump, of, quiet }: { next: TurnFollow; jump?: () => void; of: "report" | "turn"; quiet?: boolean }) {
  const { t, clock } = useTurnWords();
  // Its time is when it ended so: a report's own only where nobody has taken it yet.
  const at = next.at && next.end !== "working" ? clock(next.at) : null;
  const words = !at ? t("turns.after.asked") : next.end !== "reported" ? next.later ? t("turns.after.later", { at }) : at
    : t(of === "turn" ? "turns.after.result" : next.later ? "turns.after.laterReport" : "turns.after.report", { at });
  return <>{jump ? <button type="button" data-turn-jump onClick={jump} className="-mx-1 min-h-6 rounded-sm px-1 text-left tabular-nums underline decoration-muted underline-offset-4 hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ink narrow:relative narrow:after:absolute narrow:after:inset-x-0 narrow:after:-inset-y-2.5 narrow:after:content-['']">{words}</button>
    : <span className="tabular-nums">{words}</span>}<EndWord end={next.end} quiet={quiet} /></>;
}
