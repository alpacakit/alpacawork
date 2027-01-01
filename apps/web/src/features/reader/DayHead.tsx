import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { dayHeading } from "@/domain/day-clock";
import { sameCalendarDay } from "@/domain/time";

/** Shared relative day name + calendar date words used by both sticky timeline `DayHead` and directory run lists. */
export function DayWords({ at, today, children }: { at: number; today: number; children?: ReactNode }) {
  const { t, i18n } = useTranslation("people");
  const { name: relative, date } = dayHeading(at, today, t, i18n.language);
  const name = sameCalendarDay(at, today) ? t("day.today") : relative;
  return <>
    {/* One box, so that the name and the date stand on one baseline; each is marked, as a stuck day's words change colour (reader.css). */}
    <span className="inline-flex items-baseline gap-1.5">
      {name && <><span data-day-word className="font-semibold text-ink">{name}</span>{" "}</>}
      <span data-day-word className={name ? "font-normal text-muted" : "font-semibold text-ink"}>{date}</span>
    </span>
    {children}
  </>;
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
