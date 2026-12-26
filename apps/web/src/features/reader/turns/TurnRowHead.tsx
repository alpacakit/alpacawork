import { useFeedClock, useFeedWords } from "../feed-context";
import { cn } from "@/lib/utils";
import { TurnTag } from "./TurnTag";

export const TURN_SUMMARY_ROW = "flex w-full min-w-0 flex-col gap-1 rounded-control px-2 py-2 text-left";

/**
 * The heading shared by turn rows in lists and version history: the turn's tag, the live mark, the time the turn began, and the
 * report's title. Checks and deliverables both start their turn rows with it, so a turn reads the same in each.
 */
export function TurnRowHead({ number, live, at, title, quiet = false, lines = 2, stackTime = false, beside = false }: {
  /** The turn's tag, or the words that stand in its place for what belongs to no numbered turn yet. */
  number: number | string;
  live: boolean;
  at: string | null;
  title: string;
  /** The title stands in for a missing report. */
  quiet?: boolean;
  lines?: 1 | 2;
  stackTime?: boolean;
  /** Leaves the first line's end to a button that stands over it. */
  beside?: boolean;
}) {
  const { reader: t } = useFeedWords();
  const clock = useFeedClock(true);
  return (
    <>
      <span data-turn-summary-meta className={cn("w-full min-w-0 items-center gap-x-2 gap-y-0.5 text-xs",
        stackTime ? "grid grid-cols-[auto_minmax(0,1fr)] justify-items-start" : "flex flex-wrap", beside && "pe-8")}>
        {typeof number === "number" ? <TurnTag n={number} /> : (
          <span data-turn-head-words className="font-medium text-soft" title={stackTime ? number : undefined}>{number}</span>
        )}
        {live && (
          <span className="inline-flex items-center gap-1 font-medium text-working">
            <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-working" />
            <span className={stackTime ? "truncate" : undefined}>{t("turns.checklist.turnView.currentTurn")}</span>
          </span>
        )}
        {at && <time dateTime={at} className={cn("whitespace-nowrap text-soft tabular-nums", stackTime ? "col-span-full" : "ms-auto")}>{clock(at)}</time>}
      </span>
      {title && (
        <span className={`${lines === 1 ? "line-clamp-1" : "line-clamp-2"} w-full break-words text-sm ${quiet ? "text-soft" : "font-medium text-ink"}`}>{title}</span>
      )}
    </>
  );
}
