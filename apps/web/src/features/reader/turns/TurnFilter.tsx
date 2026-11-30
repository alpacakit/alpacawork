import { memo, useMemo, useState } from "react";
import { Icon } from "@/components/ui/icon";
import type { FeedTurn } from "@/domain/history-turns";
import { useFeedWords } from "../feed-context";

const FAMILIES = ["taken", "placed", "trigger"] as const;
const SENT_BACK = "@back";
const NOT_USED = /^taken:/;
export type TurnFilterView = ReturnType<typeof useTurnFilter>;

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
  return <li data-turn-filter className="flex items-center justify-end gap-1 pt-2 pl-(--gutter) text-xs">
    <select aria-label={t("turns.narrow.label")} value={picked ?? ""} onChange={event => pick(event.target.value || null)} className={`h-8 w-52 max-w-full rounded border bg-transparent px-2 narrow:h-11 ${picked ? "border-ink font-semibold text-ink" : "border-line text-row-words"}`}>
      <option value="">{t("turns.narrow.all")}</option>
      {reasons.some(reason => NOT_USED.test(reason)) && <option value={SENT_BACK}>{t("turns.narrow.back")}</option>}
      {groups.map(({ family, of }) => (family !== "taken" || of.length > 1) && <optgroup key={family} label={t(`turns.narrow.${family}`)}>{of.map(reason => <option key={reason} value={reason}>{word(reason)}</option>)}</optgroup>)}</select>
    {picked && <button type="button" aria-label={t("turns.narrow.clear")} onClick={() => pick(null)} className="inline-flex size-8 items-center justify-center rounded text-soft hover:text-ink narrow:size-11"><Icon name="close" className="size-4" /></button>}</li>;
});
