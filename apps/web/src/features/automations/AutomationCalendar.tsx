import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { Button } from "@/components/ui/button";
import { FilterMenu } from "@/components/ui/filter-menu";
import { Icon } from "@/components/ui/icon";
import { PendingRegion, ReadFailure, useDimmed } from "@/components/ui/loadable";
import { formatClock, formatWeekday } from "@/domain/time";
import { cn } from "@/lib/utils";
import { useNow, useToday } from "@/state/clock";
import { LIST_ROW, ROW_COVER } from "./AutomationMark";
import { useAutomationCalendar, useAutomationsInView } from "./data";
import { describeAutomation } from "./filters";
import { automationResults, runsView, type AutomationView } from "./place";
import { dayTime, localDay } from "./results";
import { ResultMark, useResultLook, type ResultLook } from "./RunResults";
import type { Run } from "./shape";

type CalendarView = NonNullable<ReturnType<typeof useAutomationCalendar>["data"]>;
type Entry = CalendarView["entries"][number];
type BusyDay = CalendarView["busyDays"][number];

/** The day read, and whose: one calendar, found as it was left wherever it is opened. No day is today, also tomorrow. */
const usePlace = create<{ day: string | null; automation: string | null }>(() => ({ day: null, automation: null }));
const show = (patch: Partial<ReturnType<typeof usePlace.getState>>) => usePlace.setState(patch);

/** `day` moved by a number of days. */
const moved = (day: string, by: number) => {
  const at = new Date(dayTime(day));
  at.setDate(at.getDate() + by);
  return localDay(at.getTime());
};
const startOf = (day: string) => new Date(`${day}T00:00:00`).toISOString();
const unresolved = ({ outcome, run }: Entry) => outcome === "failed" && run?.recoveredAt === null;

/** What stands at one minute. */
function slotsOf(entries: readonly Entry[]) {
  const slots: { clock: string; at: number; entries: Entry[] }[] = [];
  for (const entry of entries) {
    const clock = formatClock(entry.at), last = slots.at(-1);
    if (last?.clock === clock) last.entries.push(entry);
    else slots.push({ clock, at: Date.parse(entry.at), entries: [entry] });
  }
  return slots;
}

/** The runs ahead and what the past ones came to, a day at a time. `onOpen` opens an automation, or one of its runs, where this stands.
 *  `views` leads elsewhere from here: it stays with the days, which so never move under a finger going from one to the next.
 *  `notice` holds for all of it and scrolls with the times. */
export function AutomationCalendar({ onOpen, views, notice }: { onOpen: (id: string, view: AutomationView) => void; views?: ReactNode; notice?: ReactNode }) {
  const { t, i18n } = useTranslation("automations");
  const place = usePlace(), { automations } = useAutomationsInView();
  const today = localDay(useToday()), day = place.day ?? today;
  const only = automations?.find(automation => automation.id === place.automation);
  // Weeks are counted from today, which stands in the middle of its own: what ran lately and what comes next.
  const away = Math.round((dayTime(day) - dayTime(today)) / 86_400_000), first = moved(today, Math.floor((away + 3) / 7) * 7 - 3);
  const days = Array.from({ length: 7 }, (_, index) => moved(first, index));
  const read = useAutomationCalendar(startOf(first), startOf(moved(first, 7)), only?.id ?? null);
  const { data } = read, dim = useDimmed(read.isPlaceholderData);
  const words = useMemo(() => new Map(automations?.map(automation => [automation.id, describeAutomation(t, automation).label])), [automations, t]);
  const failing = new Set([...data?.entries.filter(unresolved).map(entry => localDay(Date.parse(entry.at))) ?? [], ...data?.busyDays.filter(row => row.unresolved).map(row => row.day) ?? []]);
  const go = (to: string) => show({ day: to === today ? null : to });
  const step = (icon: "left" | "right", by: number, label: string) => <Button variant="quiet" size="icon" aria-label={label} title={label}
    data-calendar-step={icon} onClick={() => go(moved(day, by))}><Icon name={icon} className="size-4" /></Button>;
  return <div data-automation-calendar>
    <div className="sticky top-0 z-2 -mx-2 mb-2 border-b border-line bg-surface px-2">
      {views}
      <div className="flex flex-wrap items-center gap-1 pt-2">
        <Button variant="outline" data-calendar-today onClick={() => go(today)}>{t("calendar.today")}</Button>
        {step("left", -7, t("calendar.previous"))}{step("right", 7, t("calendar.next"))}
        <h2 aria-live="polite" className="m-0 ms-1 me-auto text-sm font-semibold tabular-nums">
          {new Intl.DateTimeFormat(i18n.language, { year: "numeric", month: "long" }).format(dayTime(day))}
        </h2>
        <FilterMenu name="calendar-automation" label={t("calendar.all")} title={t("calendar.scope")} current={only?.id ?? ""} active={!!only} className="flex-initial"
          choices={[{ value: "", name: t("calendar.all"), whole: true }, ...automations?.map(({ id, name }) => ({ value: id, name })) ?? []]}
          onChange={id => show({ automation: id || null })} />
      </div>
      <div role="group" aria-label={t("calendar.days")} className="my-2 grid grid-cols-7 gap-1">
        {days.map(each => <DayButton key={each} day={each} today={each === today} shown={each === day} failing={failing.has(each)} onPick={() => go(each)} />)}
      </div>
    </div>
    {notice}
    {!data ? read.error ? <ReadFailure what={t("calendar.failed")} error={read.error} retry={() => read.refetch()} /> : <PendingRegion pending shape="rows" />
      : <div className={dim}>
        <BusyRows rows={data.busyDays.filter(row => row.day === day)} words={words} onOpen={id => onOpen(id, automationResults)} />
        <DayPlan key={day} entries={data.entries.filter(entry => localDay(Date.parse(entry.at)) === day)} today={day === today} onOpen={onOpen}
          empty={t(only && !only.enabled && day >= today ? "calendar.emptyOff" : day < today ? "calendar.emptyPast" : "calendar.empty")}
          alone={!data.busyDays.some(row => row.day === day)} />
      </div>}
  </div>;
}

function DayButton({ day, today, shown, failing, onPick }: { day: string; today: boolean; shown: boolean; failing: boolean; onPick: () => void }) {
  const { t, i18n } = useTranslation("automations");
  const at = dayTime(day), date = new Intl.DateTimeFormat(i18n.language, { month: "long", day: "numeric", weekday: "long" }).format(at);
  return <button type="button" data-calendar-day={day} aria-pressed={shown} aria-current={today ? "date" : undefined} onClick={onPick}
    aria-label={failing ? `${date}${t("join")}${t("calendar.failing")}` : date}
    className={cn("relative flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-control text-xs tabular-nums text-muted hover:bg-hover aria-pressed:bg-tint narrow:h-13 narrow:flex-col narrow:gap-0", today && "text-working")}>
    <span>{formatWeekday(at, i18n.language)}</span>
    <span className={cn("text-sm font-medium", !today && "text-ink", shown && "font-semibold")}>{new Date(at).getDate()}</span>
    {failing && <span aria-hidden="true" className="absolute bottom-1 size-1 rounded-full bg-error" />}
  </button>;
}

/** The automations that ran, or will, too many times that day to stand at their times: a row each, over the day. */
function BusyRows({ rows, words, onOpen }: { rows: readonly BusyDay[]; words: ReadonlyMap<string, string>; onOpen: (id: string) => void }) {
  const { t } = useTranslation("automations");
  if (!rows.length) return null;
  return <section data-calendar-often className="mb-3 border-b border-line pb-2">
    <h3 className="m-0 text-xs font-semibold">{t("calendar.often")}</h3>
    <ul className="isolate m-0 list-none p-0">{rows.map(({ automationId: id, name, count, failed, unresolved }) =>
      <li key={id} data-calendar-often-row={id} className={cn(LIST_ROW, "relative py-2")}>
        <div className="grid grid-cols-[var(--lead)_minmax(0,1fr)_auto] gap-x-2 text-sm">
          <span className="flex h-[1lh] items-center"><Icon name="automation" className="size-4 text-muted" /></span>
          <button type="button" onClick={() => onOpen(id)} className={cn("min-w-0 cursor-pointer truncate text-start", ROW_COVER)}><span dir="auto">{name}</span></button>
          {count > 0 ? <span className="flex h-[1lh] items-center text-xs text-muted tabular-nums">{t("list.runs", { count })}</span> : <span />}
          <span className="col-span-2 col-start-2 flex min-w-0 gap-3 text-xs text-muted tabular-nums">
            <span className="flex-none">{id}</span>
            {words.get(id) && <span className="min-w-0 truncate">{words.get(id)}</span>}
            {failed > 0 && <span className={cn("flex-none", unresolved > 0 && "font-medium text-error")}>{t("runs.dayFailed", { count: failed })}</span>}
          </span>
        </div>
      </li>)}</ul>
  </section>;
}

function DayPlan({ entries, today, empty, alone, onOpen }: {
  entries: readonly Entry[]; today: boolean; empty: string; /** Nothing stands over the times. */ alone: boolean; onOpen: (id: string, view: AutomationView) => void;
}) {
  const now = useNow(), line = useRef<HTMLDivElement>(null);
  // The day opens where it is now, unless that is on screen already.
  useEffect(() => { const at = line.current; if (at && at.getBoundingClientRect().bottom > window.innerHeight - 40) at.scrollIntoView({ block: "center" }); }, []);
  const slots = slotsOf(entries), next = slots.findIndex(slot => slot.at > now);
  if (!slots.length) return alone ? <p data-calendar-empty className="m-0 py-8 text-center text-sm text-muted">{empty}</p> : null;
  const nowLine: ReactNode = today && <div key="now" ref={line} data-calendar-now className="my-1.5 grid grid-cols-[2.75rem_minmax(0,1fr)] items-center gap-2 text-end text-xs font-semibold tabular-nums text-working">
    <time dateTime={new Date(now).toISOString()}>{formatClock(new Date(now).toISOString())}</time><span aria-hidden="true" className="h-px bg-working" />
  </div>;
  return <div data-calendar-times>
    {slots.map((slot, index) => <div key={slot.at} className="contents">
      {index === next && nowLine}
      <div className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-2 py-0.5">
        <time dateTime={slot.entries[0]!.at} className="pt-2 text-end text-xs text-muted tabular-nums">{slot.clock}</time>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(14.5rem,100%),1fr))] gap-1.5">
          {slot.entries.map(entry => <Block key={`${entry.automationId}:${entry.run?.number ?? "next"}`} entry={entry} onOpen={onOpen} />)}
        </div>
      </div>
    </div>)}
    {next < 0 && nowLine}
  </div>;
}

const NOT_RUN: Pick<Run, "state" | "tasks" | "recoveredAt"> = { state: "done", tasks: [], recoveredAt: null };
const AHEAD: ResultLook = { icon: "todo", tone: "quiet", word: "", working: false, said: false };

/** One run at its time, or runs that failed the same way from then on. */
function Block({ entry, onOpen }: { entry: Entry; onOpen: (id: string, view: AutomationView) => void }) {
  const { t } = useTranslation("automations");
  const { automationId: id, name, outcome, until, count, run, followed, received } = entry;
  const own = useResultLook({ outcome: outcome === "scheduled" ? "active" : outcome, run: run ?? NOT_RUN, followed });
  const text = run?.state === "waiting" && received !== null ? t("runs.pending", { count: received }) : entry.text ?? (run && own.said ? own.word : null);
  const look = run ? own : { ...AHEAD, word: t("calendar.scheduled") };
  const view: AutomationView = run === null ? { pane: "about" } : runsView(run.number, count);
  return <button type="button" data-calendar-entry={outcome} data-automation={id} onClick={() => onOpen(id, view)}
    className={cn("grid min-w-0 cursor-pointer grid-cols-[1rem_minmax(0,1fr)] gap-x-2 rounded-control border border-transparent bg-well px-2 py-1.5 text-start hover:bg-hover",
      look.working && "bg-working/13 hover:bg-working/20", unresolved(entry) && "bg-error-wash hover:bg-error/15", outcome === "scheduled" && "border-line bg-transparent")}>
    <ResultMark look={look} className="h-[1lh] items-center text-sm" />
    <span dir="auto" className={cn("truncate text-sm", outcome === "scheduled" && "text-muted")}>{name}</span>
    <span className="col-start-2 flex min-w-0 gap-2 text-xs text-muted tabular-nums">
      <span className="flex-none">{id}</span>
      {until !== null && <span className="flex-none">{t("calendar.until", { time: formatClock(until), runs: t("list.runs", { count }) })}</span>}
      {text && <span dir="auto" className="min-w-0 truncate">{text}</span>}
    </span>
  </button>;
}
