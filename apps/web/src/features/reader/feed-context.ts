import { createContext, useContext } from "react";
import type { TFunction } from "i18next";
import { stateWord } from "@/components/ui/tone";
import type { TaskState } from "@/data/types";
import { modelLabel, runAgentLabel, type ModelName } from "@/domain/agent-label";
import { dayClock, dayClockLabel } from "@/domain/day-clock";
import type { ReportEvent } from "@/domain/report-events";
import { firstReportLine } from "@/domain/report-labels";
import { causeReason, limitName } from "@/domain/run-labels";

/**
 * The feed's words, read once by the feed for every row under it: a row's own `useTranslation` made a copy of the i18n
 * instance each time a row was first drawn, hundreds for a page of History.
 */
type FeedWordsValue = { reader: TFunction<"reader">; ui: TFunction<"ui">; people: TFunction<"people">; locale: string };
export const FeedWords = createContext<FeedWordsValue | null>(null);
export function useFeedWords(): FeedWordsValue {
  const words = useContext(FeedWords);
  if (!words) throw new Error("A feed row is drawn outside its feed");
  return words;
}
export function historyRecordHeading({ changed, title, body, kind }: {
  changed?: TaskState; title: () => string; body: string | null; kind: string;
}, t: TFunction<"reader">, ui: TFunction<"ui">): string {
  if (changed) return t("reportFeed.row.changedTo", { state: stateWord(changed, ui) });
  return title() || firstReportLine(body ?? "") || kind;
}

/** The AI a stop was carried on to, and what stopped the one before it. */
export const carriedOnAgent = (agent: NonNullable<ReportEvent["recipient"]>) =>
  runAgentLabel({ agent: agent.profileKey, modelId: agent.modelId ?? null, effort: agent.effort ?? null });
export const carriedOnReason = (errorCause: ReportEvent["errorCause"], t: TFunction<"reader">, ui: TFunction<"ui">) =>
  errorCause ? limitName(errorCause.cause, ui) : t("reportFeed.row.carriedOn.error");
/** What a record of a failed or interrupted Run says, wherever History draws it: its title is only the reason's code. Null for any other record. */
export function failureWords(report: ReportEvent, names: readonly ModelName[], t: TFunction<"reader">, ui: TFunction<"ui">): string | null {
  if (report.carriedOn) {
    const reason = carriedOnReason(report.errorCause, t, ui), next = report.recipient;
    return next ? t("reportFeed.row.carriedOn.to", { reason, next: `${next.profileKey} ${modelLabel(carriedOnAgent(next), names).short}` })
      : t("reportFeed.row.carriedOn.next", { reason });
  }
  if (report.errorCause) return causeReason(report.errorCause, ui);
  return report.kind === "error" || report.kind === "run_end" ? t(`history.reasons.${report.text}`, { defaultValue: t("history.reasons.unknown") }) : null;
}

/** Model identities for the agents named in this History feed. */
export const AgentNames = createContext<readonly ModelName[]>([]);

/** Today's start, read once by the timeline (useToday), so its times are drawn again only when the day turns. */
export const Today = createContext(0);
/** The day the times in a part of the timeline stand under: their day's; above every divider, today. */
export const DayBase = createContext<number | null>(null);

/** A time in the timeline, said as every timeline says one: the clock alone on the day it stands under, else with its day. */
export function useFeedClock(alone = false) {
  const { people: t, locale } = useFeedWords();
  const today = useContext(Today);
  const base = useContext(DayBase);
  // Alone in a row it is a label ("Yesterday 16:51"); inside a sentence its day word stays lowercase.
  return (at: string) => (alone ? dayClockLabel : dayClock)(Date.parse(at), today, t, locale, base ?? today);
}
