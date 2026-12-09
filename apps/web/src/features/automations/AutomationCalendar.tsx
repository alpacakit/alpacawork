import { useEffect, useMemo, useRef, useState } from "react";
import { createCalendar, DayGrid, destroyCalendar, TimeGrid, type Calendar } from "@event-calendar/core";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure, useWaited } from "@/components/ui/loadable";
import { TAB, TAB_ROW, TabLabel, TabMarker } from "@/components/ui/tabs";
import { useNarrow } from "@/state/view-store";
import { triggerCategory } from "@/domain/automations";
import { useAutomationCalendar, useAutomationsInView } from "./data";
import { openAutomation } from "./open";
import { outcomeWord } from "./words";
import "@event-calendar/core/index.css";
import "./automation-calendar.css";

const STATES = ["scheduled", "done", "failed"] as const;
const CLOCK: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
const HEIGHT = "clamp(26rem, calc(100dvh - 12rem), 39rem)";

export default function AutomationCalendar() {
  const { t, i18n } = useTranslation("automations");
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const narrow = useNarrow();
  const [month, setMonth] = useState(false);
  const [range, setRange] = useState<Calendar.DatesSetInfo>();
  const host = useRef<HTMLDivElement>(null);
  const calendar = useRef<Calendar>(null);
  const view = month ? "dayGridMonth" : narrow ? "timeGridDay" : "timeGridWeek";
  const read = useAutomationCalendar(range?.start.toISOString(), range?.end.toISOString());
  const { automations } = useAutomationsInView();
  const scheduled = useMemo(() => (automations ?? []).filter(item => triggerCategory((item.live ?? item.latest).facts.when.event) === "schedule"), [automations]);
  const activeCount = scheduled.filter(item => item.enabled).length;
  const inactiveCount = scheduled.length - activeCount;
  const pending = useWaited(read.isPending);
  const events = useMemo(() => read.data?.entries.map((entry, index): Calendar.EventInput => {
    const start = new Date(entry.at);
    return {
      id: `${entry.automationId}:${entry.at}:${index}`,
      start, end: month ? start : timeGridMarkerEnd(start),
      title: entry.name,
      classNames: [`calendar-${entry.state}`],
      extendedProps: { automationId: entry.automationId, state: entry.state },
    };
  }) ?? [], [read.data, month]);
  const labels = useMemo(() => ({
    scheduled: t("calendar.scheduled"), done: outcomeWord(t, { state: "done" }), failed: outcomeWord(t, { state: "failed" }),
  }), [t]);

  useEffect(() => {
    if (!host.current) return;
    const instance = createCalendar(host.current, [DayGrid, TimeGrid], {
      datesSet: setRange,
      headerToolbar: { start: "", center: "", end: "" },
      dayMaxEvents: true,
      height: HEIGHT,
      allDaySlot: false,
      firstDay: 1,
      nowIndicator: true,
      scrollTime: "07:00",
      slotDuration: "01:00",
      slotHeight: 42,
      slotEventOverlap: false,
      slotLabelFormat: CLOCK,
      eventTimeFormat: CLOCK,
      displayEventEnd: false,
      eventClick: ({ event }) => {
        const id = event.extendedProps.automationId;
        if (typeof id === "string") openAutomation(id);
      },
    });
    calendar.current = instance;
    return () => {
      calendar.current = null;
      void destroyCalendar(instance);
    };
  }, []);

  useEffect(() => {
    calendar.current?.setOptions({
      locale, view,
      moreLinkContent: ({ num }) => t("calendar.more", { count: num }),
      eventDidMount: ({ el, event, timeText }) => {
        const state = event.extendedProps.state as typeof STATES[number];
        const name = `${timeText} ${event.title} · ${labels[state]}`;
        el.title = name;
        el.setAttribute("aria-label", name);
      },
    });
  }, [labels, locale, t, view]);

  useEffect(() => { calendar.current?.setOption("events", events); }, [events]);

  const period = range && calendarPeriod(range.view, locale);
  return <div className="automation-calendar min-w-0 pb-8" aria-busy={read.isFetching || undefined}>
    {automations && <p data-calendar-scope className="m-0 mb-1 text-xs text-muted">
      {inactiveCount > 0 ? t("calendar.scopeWithInactive", { active: activeCount, inactive: inactiveCount })
        : t("calendar.scope", { active: activeCount })}
    </p>}
    <div className="calendar-toolbar">
      <div className="calendar-move flex items-center gap-1">
        <Button type="button" variant="outline" onClick={() => calendar.current?.gotoDate()}>{t("calendar.today")}</Button>
        <Button type="button" variant="ghost" size="icon" aria-label={t("calendar.previous")} onClick={() => calendar.current?.prev()}>
          <Icon name="left" />
        </Button>
        <Button type="button" variant="ghost" size="icon" aria-label={t("calendar.next")} onClick={() => calendar.current?.next()}>
          <Icon name="right" />
        </Button>
      </div>
      <h2 aria-live="polite" className="calendar-period m-0 text-base font-semibold tabular-nums">{period}</h2>
      <div role="group" aria-label={t("calendar.period")} className={TAB_ROW}>
        <TabMarker current='[aria-current="page"]' />
        <button type="button" className={TAB} aria-current={!month ? "page" : undefined} onClick={() => setMonth(false)}>
          <TabLabel>{narrow ? t("calendar.day") : t("calendar.week")}</TabLabel>
        </button>
        <button type="button" className={TAB} aria-current={month ? "page" : undefined} onClick={() => setMonth(true)}>
          <TabLabel>{t("calendar.month")}</TabLabel>
        </button>
      </div>
    </div>
    <div ref={host} />
    {read.error && <ReadFailure what={t("calendar.failed")} error={read.error} retry={() => read.refetch()} />}
    <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs text-muted">
      <div className="flex flex-wrap gap-x-3">
        {STATES.map(state => <span key={state} className={`calendar-key calendar-${state}`}>{labels[state]}</span>)}
      </div>
      <p role="status" className="m-0">{pending ? t("calendar.loading") : read.data?.truncated ? t("calendar.truncated")
        : read.data?.entries.length === 0 ? t("calendar.empty") : null}</p>
    </div>
  </div>;
}

/** Give nearby markers room to sit side by side, without drawing one on the next day. */
function timeGridMarkerEnd(start: Date) {
  const midnight = new Date(start);
  midnight.setHours(24, 0, 0, 0);
  return new Date(Math.min(start.getTime() + 60 * 60_000, midnight.getTime()));
}

function calendarPeriod(view: Calendar.View, locale: string) {
  const month = view.type === "dayGridMonth";
  const format = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", ...(month ? {} : { day: "numeric" }) });
  return month ? format.format(view.currentStart) : format.formatRange(view.currentStart, new Date(view.currentEnd.getTime() - 1));
}
