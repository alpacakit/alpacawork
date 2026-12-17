import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { dayHeading } from "@/domain/day-clock";
import { sameCalendarDay } from "@/domain/time";

/**
 * Horizontal inset shared by timeline rows and `.day-words` in `reader.css` (from `--history-inset` in `tokens.css`)
 * so day headings, row text, and row disclosures align on one vertical line while row grounds keep breathing room.
 */
export const HISTORY_INSET = "px-(--history-inset)";

/**
 * Bleeds a timeline list out to the scroller's edges so `DayHead` and `HISTORY_INSET` rows align with the title and
 * tabs above them while hover and selected row grounds span edge to edge.
 */
export const HISTORY_BLEED = "-mx-(--history-inset)";

/** Shared relative day name + calendar date words used by both sticky timeline `DayHead` and directory run lists. */
export function DayWords({ at, today, children }: { at: number; today: number; children?: ReactNode }) {
  const { t, i18n } = useTranslation("people");
  const { name: relative, date } = dayHeading(at, today, t, i18n.language);
  const name = sameCalendarDay(at, today) ? t("day.today") : relative;
  return <>{name && <><span className="font-semibold text-ink">{name}</span>{" "}</>}
    <span className={name ? "text-muted" : "font-semibold text-ink"}>{date}</span>{children}</>;
}

export function DayHead({ at, today, motionKey, rail, children }: { at: number; today: number; motionKey?: string; rail?: ReactNode; children?: ReactNode }) {
  return <>
    <span data-sticky-sentinel="day" aria-hidden="true" className="sticky-sentinel" />
    <h3 data-day-head data-motion-key={motionKey} data-motion-sticky={motionKey ? "" : undefined} className="day-head m-0">
      <span data-day-words className="day-words flex items-center gap-1.5 text-xs tabular-nums">
        <DayWords at={at} today={today}>{children}</DayWords>
      </span>
      {rail}
    </h3>
  </>;
}
