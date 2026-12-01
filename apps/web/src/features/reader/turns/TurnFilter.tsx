import { memo, useMemo, useState } from "react";
import type { FeedTurn } from "@/domain/history-turns";
import { useFeedWords } from "../feed-context";
import { Narrowing } from "./Narrowing";

const FAMILIES = ["taken", "placed", "trigger"] as const;
const SENT_BACK = "@back";
const NOT_USED = /^taken:/;
type TurnFilterView = ReturnType<typeof useTurnFilter>;

/** The turns narrowed to those with a recorded reason; the choices are those of the turns held. */
export function useTurnFilter(every: FeedTurn[]) {
  const [picked, pick] = useState<string | null>(null);
  const reasons = useMemo(() => {
    const counts = new Map<string, number>();
    for (const turn of every) for (const reason of turn.head?.reasons ?? []) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([reason]) => reason);
  }, [every]);
  const turns = useMemo(() => !picked ? every : every.filter(turn => turn.head?.reasons.some(reason => picked === SENT_BACK ? NOT_USED.test(reason) : reason === picked)), [every, picked]);
  return { picked, pick, reasons, turns };
}

/** The choice of which turns are shown, at the head of the turns. Nothing recorded to choose by, it is not there. */
export const TurnFilter = memo(function TurnFilter({ filter }: { filter: TurnFilterView }) {
  const { reader: t } = useFeedWords();
  const { picked, pick, reasons } = filter;
  if (!reasons.length) return null;
  const word = (reason: string) => { const [family, code] = reason.split(":") as [typeof FAMILIES[number], string]; return family === "taken" ? t(`analysis:cause.${code as "other"}`) : t(`turns.${family}.${code as "lighter"}`); };
  const groups = FAMILIES.map(family => ({ family, of: reasons.filter(reason => reason.startsWith(`${family}:`)) })).filter(group => group.of.length);
  return <li data-turn-filter className="-mt-2 flex pb-1.5 pl-[calc(var(--gutter)-0.5rem)] text-xs">
    <Narrowing aria-label={t("turns.narrow.label")} value={picked ?? ""} onChange={event => pick(event.target.value || null)} clear={() => pick(null)} clearLabel={t("turns.narrow.clear")}>
      <option value="">{t("turns.narrow.all")}</option>
      {reasons.some(reason => NOT_USED.test(reason)) && <option value={SENT_BACK}>{t("turns.narrow.back")}</option>}
      {groups.map(({ family, of }) => (family !== "taken" || of.length > 1) && <optgroup key={family} label={t(`turns.narrow.${family}`)}>{of.map(reason => <option key={reason} value={reason}>{word(reason)}</option>)}</optgroup>)}</Narrowing></li>;
});
