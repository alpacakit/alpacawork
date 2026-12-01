import { useContext } from "react";
import { FeedTask } from "../WaitingReportActions";
import type { TurnFollow, TurnVerdict } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { notUsed, sentBack } from "@/domain/history-turns";
import { EndWord, Said, SENT_BACK_INK, useTurnWords, verdictIcon, verdictTone } from "./turn-words";

/**
 * Who took what came back, and how, as a row of its own beside whoever decided it: never on the line of the one whose
 * result it was. A result not used says why, and what became of it. `mark`: its mark in the words, where no line carries it.
 */
export function Verdict({ verdict, by, of, only = false, taskId, jump, mark }: { verdict: TurnVerdict; by: string | null; of: "report" | "turn"; /** It is the one its turn has, so its turn's result is what it was of. */ only?: boolean; taskId: string; jump?: () => void; mark: boolean }) {
  const { t, clock, reason, spaced } = useTurnWords();
  const { question, next } = verdict;
  const tone = verdictTone(verdict), ink = sentBack(verdict) ? SENT_BACK_INK : tone, back = notUsed(verdict);
  const parent = useContext(FeedTask)?.parent;
  const what = question?.title && !(only && question.askedTo === null) ? t("turns.judge.question", { title: question.title }) : t(of === "turn" ? "turns.judge.turn" : back ? "turns.judge.report" : "turns.judge.contents"), took = t(`turns.took.${verdict.code}`);
  const asked = question?.askedTo;
  const judge = !question ? by : asked === null ? t("reportFeed.row.party.you") : asked === taskId ? t("reportFeed.row.party.self") : asked === parent ? t("reportFeed.row.party.parent") : asked!;
  const who = judge ? spaced(judge) : "", at = verdict.at ? clock(verdict.at) : "";
  const says = <span className="min-w-0 text-ink [word-break:auto-phrase]">{mark && <span className="mr-1 inline-block align-[-0.15em]" style={{ color: ink }}><Icon name={verdictIcon(verdict)} className="size-3.5" /></span>}
    <Said k={`turns.judge.${who ? at ? "byAt" : "by" : at ? "at" : "none"}`} values={{ who, at, what, took }} tone={ink} /></span>;
  if (!back) return <span data-verdict={verdict.code}>{says}</span>;
  const why = reason(verdict.cause ? [[verdict.cause, 1]] : [], verdict.aspects.map(aspect => [aspect, 1] as const), verdict.note ? [verdict.note] : []);
  return <span data-verdict={verdict.code} className="flex min-w-0 flex-col gap-0.5 rounded-sm px-2 py-1" style={{ background: `color-mix(in oklab, ${tone} 13%, transparent)` }}>{says}
    {why && <span className="text-ink [word-break:auto-phrase]"><span className="text-soft">{t("turns.reason")} </span>{why}</span>}
    {sentBack(verdict) && (next ? <After next={next} jump={jump} of={of} /> : of === "report" && <span className="text-soft">{t("turns.noMore")}</span>)}</span>;
}

/** What came of a result sent back: the one put right, and how that was taken. */
function After({ next, jump, of }: { next: TurnFollow; jump?: () => void; of: "report" | "turn" }) {
  const { t, clock } = useTurnWords();
  // Its time is when it ended so: a report's own only where nobody has taken it yet.
  const at = next.at && next.end !== "working" ? clock(next.at) : null;
  const words = !at ? t("turns.after.asked") : next.end !== "reported" ? next.later ? t("turns.after.later", { at }) : at
    : t(of === "turn" ? "turns.after.result" : next.later ? "turns.after.laterReport" : "turns.after.report", { at });
  return <span className="flex flex-wrap items-center gap-x-1.5 text-soft"><span>{t("turns.after.label")}</span>
    {jump ? <button type="button" data-turn-jump onClick={jump} className="-mx-1 min-h-6 rounded-sm px-1 text-left tabular-nums underline decoration-muted underline-offset-4 hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ink narrow:relative narrow:after:absolute narrow:after:inset-x-0 narrow:after:-inset-y-2.5 narrow:after:content-['']">{words}</button> : <span className="tabular-nums">{words}</span>}
    <EndWord end={next.end} /></span>;
}
