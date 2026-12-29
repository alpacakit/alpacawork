import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { foldsRuns, listedLines, type ChangeHistoryDayGroup } from "./grouping";

/** From an opened change to those above and below it on its list. A change the list has not read has none. */
export function ChangeSteps({ dayGroups, narrowed, group, seq, onStep }: {
  dayGroups: readonly ChangeHistoryDayGroup[];
  narrowed: boolean;
  group?: number;
  seq: number;
  onStep: (seq: number) => void;
}) {
  const { t } = useTranslation("changes");
  const lines = useMemo(() => listedLines(dayGroups, foldsRuns(narrowed, group)), [dayGroups, narrowed, group]);
  const at = lines.findIndex(({ line }) => line.seqs.has(seq));
  if (at === -1 || lines.length === 1) return null;
  const step = (by: -1 | 1) => {
    const to = lines[at + by]?.line.entry.seq, label = t(by === -1 ? "list.above" : "list.below");
    return <Button type="button" variant="quiet" size="icon" data-change-step={by === -1 ? "above" : "below"} aria-label={label} title={label}
      disabled={to === undefined} onClick={() => onStep(to!)}><Icon name={by === -1 ? "up" : "down"} className="size-4" /></Button>;
  };
  return <>{step(-1)}{step(1)}</>;
}
