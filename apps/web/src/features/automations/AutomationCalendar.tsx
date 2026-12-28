import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { PendingRegion, ReadFailure, useDimmed } from "@/components/ui/loadable";
import { Seg } from "@/components/ui/tabs";
import { formatClock, formatWeekday } from "@/domain/time";
import { useWidthBucket } from "@/lib/element-width";
import { heldAs } from "@/lib/held-press";
import { navigate } from "@/lib/history";
import { cn } from "@/lib/utils";
import { useNow, useToday } from "@/state/clock";
import { AutomationScopeTile } from "./AutomationMark";
import { dayOf, daysOf, inMonth, isFailing, isOpened, laidOut, monthWeek, only, slotsOf, startOf, stepped, unresolved, viewOf, type Bar, type Calendar, type Count, type DayRow, type Entry, type MonthWeek, type OftenRow, type Opened, type Stands } from "./calendar";
import { useAutomationCalendar } from "./data";
import type { AutomationFacts } from "./filters";
import type { CalendarMove } from "./open";
import { automationResults, type AutomationsPlace, type AutomationView, type CalendarPeriod } from "./place";
import { planBox, PlanRow, type PlanGround } from "./PlanRow";
import { dayTime, localDay } from "./results";
import { ResultMark, saysState, useRecovered, useResultLook, type ResultLook } from "./RunResults";
import { scopeChoices, ScopeFilter } from "./ScopeFilter";

/** When it is stands at the left of every view of the calendar: a time, or a date. */
const GUTTER = "grid grid-cols-[3rem_minmax(0,1fr)] gap-2";
/** Below this the month has no room for names: it shows marks, and the day chosen under it. */
const isCompact = (width: number) => width < 520;
/** An automation on a day has one name in the month, by its names or by the day under it: pressed in one, it is held in the other. */
const heldOn = (id: string, day: string) => heldAs(`${id}:${day}`);
/** What the entries need of the calendar they stand in. */
type Within = {
  facts: ReadonlyMap<string, AutomationFacts>; /** Automations of several projects stand together. */ mixed: boolean; compact: boolean;
  open: Opened; /** `on`: the day it was pressed on, where the month shows it by its days: the calendar then stands at that day. */ onOpen: (id: string, view: AutomationView, on?: string) => void; onDay: (day: string) => void;
  /** The days something was left out of by what the calendar is narrowed by, and how that is let go. */ narrowed: ReadonlySet<string>; onClear: () => void;
};
/** The automations in view and those among them the calendar is of, as far as they are read. */
type Listed = { automations: readonly unknown[] | undefined; failed: unknown; retry: () => unknown; facts: readonly AutomationFacts[]; shown: readonly AutomationFacts[] };
/** What is drawn: the stretch of days, the day it stands at, the month shown (YYYY-MM), and today. */
type Frame = { period: CalendarPeriod; day: string; month: string; today: string; days: string[] };

/** The runs ahead and what the past ones came to, a day, a week or a month at a time. `onOpen` opens an automation, or one of its runs, where this stands; `open` is what is open there.
 *  `onClear` lets go of what the automations are narrowed by.
 *  `views` leads elsewhere from here: it stays with the days, which so never move under a finger going from one to the next.
 *  `notice` holds for all of it and scrolls with the times. */
export function AutomationCalendar({ place, onMove, onClear, listed: { automations, failed, retry, facts: all, shown }, open, onOpen, views, notice }: {
  place: AutomationsPlace; onMove: (move: CalendarMove) => void; onClear: () => void; listed: Listed; open: Opened; onOpen: (id: string, view: AutomationView) => void; views?: ReactNode; notice?: ReactNode;
}) {
  const { t, i18n } = useTranslation("automations");
  const root = useRef<HTMLDivElement>(null), compact = useWidthBucket(root, isCompact, { initialWidth: 960, ignoreZero: true });
  const today = localDay(useToday()), day = place.day ?? today, period: CalendarPeriod = place.period ?? "day", month = place.month ?? day.slice(0, 7);
  const wanted = useMemo<Frame>(() => ({ period, day, month, today, days: daysOf(period, period === "month" ? month : day, today, i18n.language) }), [period, day, month, today, i18n.language]);
  const { days } = wanted, read = useAutomationCalendar(startOf(days[0]!), startOf(stepped("day", days.at(-1)!, 1)));
  const dim = useDimmed(read.isPlaceholderData);
  // The days last read stay as they were laid out until those asked for are here, so that what is shown changes once.
  const [frame, setFrame] = useState(wanted);
  if (frame !== wanted && !read.isPlaceholderData) setFrame(wanted);
  const facts = useMemo(() => new Map(shown.map(each => [each.automation.id, each])), [shown]);
  // Which automations these are of is not known before the list is read: nothing is said to be missing until then.
  const data = useMemo<Calendar | undefined>(() => automations && read.data && {
    entries: read.data.entries.filter(({ automationId }) => facts.has(automationId)), busyDays: read.data.busyDays.filter(({ automationId }) => facts.has(automationId)),
  }, [automations, read.data, facts]);
  const narrowed = useMemo(() => {
    const out = new Set(all.map(each => each.automation.id).filter(id => !facts.has(id)));
    return new Set([...read.data?.entries.filter(entry => out.has(entry.automationId)).map(dayOf) ?? [], ...read.data?.busyDays.filter(row => out.has(row.automationId)).map(row => row.day) ?? []]);
  }, [read.data, all, facts]);
  const failing = useMemo(() => new Set([...data?.entries.filter(unresolved).map(dayOf) ?? [], ...data?.busyDays.filter(row => row.unresolved).map(row => row.day) ?? []]), [data]);
  const go = (to: string, as = period, of?: string) => onMove({ day: to === today ? undefined : to, period: as === "day" ? undefined : as, month: of });
  const step = (icon: "left" | "right", by: 1 | -1, label: string) => <Button variant="quiet" size="icon" aria-label={label} title={label}
    data-calendar-step={icon} onClick={() => go(stepped(period, period === "month" ? month + day.slice(7) : day, by))}><Icon name={icon} className="size-4" /></Button>;
  const [before, after] = {
    day: [t("calendar.previousDay"), t("calendar.nextDay")], week: [t("calendar.previous"), t("calendar.next")], month: [t("calendar.previousMonth"), t("calendar.nextMonth")],
  }[period] as [string, string];
  const within: Within = { facts, mixed: !place.scope && scopeChoices(all).length > 1, compact, open, onDay: to => go(to, "day"), narrowed, onClear,
    // What opens may leave the month no room for names: the day under it is the one the calendar stands at,
    // in the month shown though it be of the one beside it. Both are one step of the history.
    onOpen: (id, view, on = day) => navigate(() => { if (on !== day) go(on, period, inMonth(on, month) ? undefined : month); onOpen(id, view); }) };
  return <div ref={root} data-automation-calendar={period} className="@container">
    <div className="sticky top-0 z-2 -mx-2 mb-2 border-b border-line bg-surface px-2">
      {views}
      {/* What the heading says never moves a button: it has its own room, and where that is short the choices have a line to themselves. */}
      <div className="flex flex-wrap items-center gap-x-1 gap-y-2 py-2 pointer-coarse:gap-y-3 @2xl:flex-nowrap">
        <Button variant="outline" data-calendar-today onClick={() => go(today)}>{t("calendar.today")}</Button>
        {step("left", -1, before)}{step("right", 1, after)}
        <h2 aria-live="polite" data-calendar-heading className="m-0 ms-1 flex min-h-10 min-w-0 flex-1 items-center text-sm font-semibold tabular-nums @2xl:min-w-44">{headingOf(t, wanted, i18n.language)}</h2>
        <div className="flex min-w-0 basis-full items-center gap-2 @2xl:basis-auto">
          <Seg track label={t("calendar.period")} value={period} onChange={next => go(day, next)}
            items={[["day", t("calendar.day")], ["week", t("calendar.week")], ["month", t("calendar.month")]]} />
          <ScopeFilter of={all} current={place.scope} onChange={scope => onMove({ scope })} />
        </div>
      </div>
      {period === "day" && <div role="group" aria-label={t("calendar.days")} className="mb-2 grid grid-cols-7 gap-1">
        {days.map(each => <DayButton key={each} day={each} today={each === today} shown={each === day} failing={failing.has(each)} onPick={() => go(each)} />)}
      </div>}
    </div>
    {notice}
    {failed && !automations ? <ReadFailure what={t("list.failed")} error={failed} retry={retry} />
      : !data ? read.error ? <ReadFailure what={t("calendar.failed")} error={read.error} retry={() => read.refetch()} /> : <PendingRegion pending shape="rows" />
      : <div className={dim}>{frame.period === "day" ? <Day key={frame.day} data={data} day={frame.day} today={frame.today} seeks within={within} />
        : <Stretch frame={frame} data={data} failing={failing} within={within} onPick={to => go(to)} />}</div>}
  </div>;
}

/** The stretch of days shown, by its date, its two ends or its month. */
function headingOf(t: TFunction<"automations">, { period, day, month, days }: Frame, locale: string): string {
  if (period === "month") return new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" }).format(dayTime(`${month}-01`));
  const date = { year: "numeric", month: "short", day: "numeric" } as const;
  if (period === "week") {
    // One year is said once, at the end of the two dates where the language puts it.
    const [from, to] = [days[0]!, days.at(-1)!].map(dayTime) as [number, number], full = new Intl.DateTimeFormat(locale, date), bare = new Intl.DateTimeFormat(locale, { ...date, year: undefined });
    const one = days[0]!.slice(0, 4) === days.at(-1)!.slice(0, 4), first = full.formatToParts(from)[0]!.type === "year";
    return t("runs.range", { from: (one && !first ? bare : full).format(from), to: (one && first ? bare : full).format(to) });
  }
  return new Intl.DateTimeFormat(locale, { ...date, weekday: "short" }).format(dayTime(day));
}
const longDate = (day: string, locale: string) => new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", weekday: "long" }).format(dayTime(day));

/** A week or a month: what runs too often to stand on its days, then the days. */
function Stretch({ frame, data, failing, within, onPick }: {
  frame: Frame; data: Calendar; failing: ReadonlySet<string>; within: Within; onPick: (day: string) => void;
}) {
  const { t, i18n } = useTranslation("automations"), { period, day, month, days, today } = frame;
  // The days of the months beside it fill up the weeks of a month, and are not counted in it.
  const { byDay, often } = useMemo(() => laidOut(data, period === "month" ? days.filter(each => inMonth(each, month)) : days), [data, period, days, month]);
  if (!often.length && !days.some(each => byDay.has(each))) return <Nothing days={days} within={within}>{t("calendar.emptyPeriod")}</Nothing>;
  return <>
    <OftenRows rows={often} within={within} />
    {period === "week" ? <div data-calendar-week>{days.map(each => <WeekDay key={each} day={each} today={each === today} rows={byDay.get(each) ?? []} within={within} />)}</div>
      : <Month frame={frame} byDay={byDay} failing={failing} within={within} onPick={onPick} />}
    {period === "month" && within.compact && <section data-calendar-picked className="mt-2 border-t border-line pt-3">
      <h3 className="m-0 mb-1 text-sm font-semibold">{longDate(day, i18n.language)}</h3><Day key={day} data={data} day={day} today={today} seeks={false} within={within} />
    </section>}
  </>;
}

/** One day: what runs too often to stand at its times, then the rest at theirs. */
function Day({ data, day, today, seeks, within }: { data: Calendar; day: string; today: string; /** Opens where it is now. */ seeks: boolean; within: Within }) {
  const { t } = useTranslation("automations"), entries = data.entries.filter(entry => dayOf(entry) === day), { often } = useMemo(() => laidOut(data, [day]), [data, day]);
  if (!often.length && !entries.length) return <Nothing days={[day]} within={within}>{t(day < today ? "calendar.emptyPast" : "calendar.empty")}</Nothing>;
  return <><OftenRows rows={often} day={day} within={within} />{entries.length > 0 && <DayPlan entries={entries} today={day === today} seeks={seeks} within={within} />}</>;
}

/** Said where nothing stands on `days`: that there is nothing, or that what there is was narrowed out. */
function Nothing({ days, within, children }: { days: readonly string[]; within: Within; children: ReactNode }) {
  const { t } = useTranslation("automations");
  return days.some(day => within.narrowed.has(day))
    ? <Message data-calendar-empty="narrowed" tone="empty" size="region" title={t("calendar.emptyFiltered")} secondary={{ label: t("list.clearFilters"), run: within.onClear }} />
    : <p data-calendar-empty className="m-0 py-8 text-center text-sm text-muted">{children}</p>;
}

function DayButton({ day, today, shown, failing, onPick }: { day: string; today: boolean; shown: boolean; failing: boolean; onPick: () => void }) {
  const { t, i18n } = useTranslation("automations");
  const at = dayTime(day), date = longDate(day, i18n.language);
  return <button type="button" data-calendar-day={day} aria-pressed={shown} aria-current={today ? "date" : undefined} onClick={onPick}
    aria-label={failing ? `${date}${t("join")}${t("calendar.failing")}` : date}
    className={cn("relative flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-control text-xs tabular-nums text-muted hover:bg-hover active:bg-press aria-pressed:bg-tint narrow:h-13 narrow:flex-col narrow:gap-0", today && "text-working")}>
    <span>{formatWeekday(at, i18n.language)}</span>
    <span className={cn("text-sm font-medium", !today && "text-ink", shown && "font-semibold")}>{new Date(at).getDate()}</span>
    {failing && <span aria-hidden="true" className="absolute bottom-1 size-1 rounded-full bg-error" />}
  </button>;
}

/** What the look of a run is asked with where there is none. */
const NO_RUN: Parameters<typeof useResultLook>[0] = { outcome: "quiet", followed: [], run: { state: "done", tasks: [], recoveredAt: null } };

/** How what stands looks: by the run it is read by, by how many there were where only that is known, or as ahead. */
function useLook(lead: Entry | null, count: Count | null): { look: ResultLook; ground: PlanGround } {
  const { t } = useTranslation("automations"), { outcome, followed = [], run } = lead ?? {};
  const own = useResultLook(run && outcome && outcome !== "scheduled" ? { outcome, followed, run } : NO_RUN);
  if (lead && run) return { look: own, ground: unresolved(lead) ? "failed" : own.working ? "working" : "ran" };
  const plain = { working: false, said: false };
  if (count?.unresolved) return { look: { ...plain, icon: "error", tone: "error", word: t("runs.dayFailed", { count: count.failed }) }, ground: "failed" };
  if (count?.count) return { look: { ...plain, icon: "done", tone: "quiet", word: t("list.runs", { count: count.count }) }, ground: "ran" };
  return { look: { ...plain, icon: "todo", tone: "quiet", word: t("calendar.scheduled") }, ground: "ahead" };
}
const Mark = ({ look }: { look: ResultLook }) => <ResultMark look={look} className="h-5 items-center" />;

const Tile = ({ id, within }: { id: string; within: Within }) => within.mixed && <AutomationScopeTile project={within.facts.get(id)!.automation.project} />;

/** The automations that run too many times a day to stand at their times: a row each, over the days. */
function OftenRows({ rows, day, within }: { rows: readonly OftenRow[]; /** The one day they are of. */ day?: string; within: Within }) {
  const { t } = useTranslation("automations");
  if (!rows.length) return null;
  return <section data-calendar-often aria-label={t("calendar.often")} className={cn(GUTTER, "mb-1 border-b border-line pb-2")}>
    <h3 title={t("calendar.often")} className="m-0 pt-2 text-end text-xs font-normal wrap-anywhere text-muted">{t("calendar.oftenShort")}</h3>
    <div className="grid gap-1">{rows.map(row => <OftenRowLine key={row.id} row={row} day={day} within={within} />)}</div>
  </section>;
}

function OftenRowLine({ row: { id, name, count, failed, unresolved: open }, day, within }: { row: OftenRow; day?: string; within: Within }) {
  const { t } = useTranslation("automations");
  const { look, ground } = useLook(null, { count, failed, unresolved: open });
  // It stands for the automation over all the days, whichever of its runs is open.
  return <PlanRow data-calendar-often-row={id} {...day && heldOn(id, day)} ground={ground} open={within.open?.id === id} mark={<Mark look={look} />} name={name} quiet={!count} wraps={within.compact}
    onOpen={() => within.onOpen(id, count ? automationResults : { pane: "about" })}
    end={<>{count > 0 && <span>{t("list.runs", { count })}</span>}<Tile id={id} within={within} /></>}
    second={<>
      <span className="flex-none">{id}</span>
      {failed > 0 && <span className={cn("flex-none", open > 0 && "font-medium text-error")}>{t("runs.dayFailed", { count: failed })}</span>}
      <span className="min-w-0 truncate">{within.facts.get(id)!.label}</span>
    </>} />;
}

function DayPlan({ entries, today, seeks, within }: { entries: readonly Entry[]; today: boolean; seeks: boolean; within: Within }) {
  const now = useNow(), line = useRef<HTMLDivElement>(null);
  // Unless that is on screen already.
  useEffect(() => { const at = line.current; if (seeks && at && at.getBoundingClientRect().bottom > window.innerHeight - 40) at.scrollIntoView({ block: "center" }); }, [seeks]);
  const slots = slotsOf(entries), next = slots.findIndex(slot => slot.at > now);
  const nowLine: ReactNode = today && <div key="now" ref={line} data-calendar-now className={cn(GUTTER, "my-1 items-center text-end text-xs font-semibold tabular-nums text-working")}>
    <time dateTime={new Date(now).toISOString()}>{formatClock(new Date(now).toISOString())}</time><span aria-hidden="true" className="h-px bg-working" />
  </div>;
  return <div data-calendar-times>
    {slots.map((slot, index) => <div key={slot.at} className="contents">
      {index === next && nowLine}
      <div className={cn(GUTTER, "py-1")}>
        <time dateTime={slot.entries[0]!.at} className="pt-2 text-end text-xs text-muted tabular-nums">{slot.clock}</time>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(14.5rem,100%),1fr))] gap-1">
          {slot.entries.map(entry => <EntryRow key={`${entry.automationId}:${entry.run?.number ?? "next"}`} entry={entry} within={within} />)}
        </div>
      </div>
    </div>)}
    {next < 0 && nowLine}
  </div>;
}

/** One run at its time, or runs that failed the same way from then on. */
function EntryRow({ entry, within }: { entry: Entry; within: Within }) {
  const { t } = useTranslation("automations");
  const { automationId: id, name, outcome, until, count, run, received } = entry;
  const { look, ground } = useLook(entry, null), recovered = useRecovered(run, entry.at), state = run && saysState(look, { run, received });
  const text = run?.state === "waiting" && received !== null ? t("runs.pending", { count: received }) : entry.text;
  return <PlanRow data-calendar-entry={outcome} data-automation={id} {...heldOn(id, dayOf(entry))} ground={ground} open={isOpened(id, [entry], within.open)} mark={<Mark look={look} />} name={name} quiet={!run} wraps={within.compact}
    onOpen={() => within.onOpen(id, viewOf(only(entry)))} end={<Tile id={id} within={within} />}
    second={<>
      <span className="flex-none">{id}</span>
      {state && <span className={cn("flex-none", ground === "failed" && "font-medium text-error")}>{look.word}</span>}
      {recovered && <span className="flex-none">{recovered}</span>}
      {until !== null && <span className="flex-none">{t("calendar.until", { time: formatClock(until), runs: t("list.runs", { count }) })}</span>}
      {text && <span dir="auto" className="min-w-0 truncate">{text}</span>}
    </>} />;
}

function WeekDay({ day, today, rows, within }: { day: string; today: boolean; rows: readonly DayRow[]; within: Within }) {
  const { i18n } = useTranslation(), at = dayTime(day), date = longDate(day, i18n.language);
  return <section data-calendar-week-day={day} aria-label={date} className={cn(GUTTER, "border-t border-line py-1 first:border-t-0")}>
    <button type="button" data-calendar-to-day={day} title={date} aria-label={date} aria-current={today ? "date" : undefined} onClick={() => within.onDay(day)}
      className={cn("touch-target-y flex h-8 cursor-pointer items-center justify-end gap-1 rounded-control pe-1 text-xs tabular-nums text-muted hover:bg-hover active:bg-press", today && "font-semibold text-working")}>
      <span className="min-w-0 truncate">{formatWeekday(at, i18n.language)}</span><span className={cn("min-w-4 text-end text-sm font-medium", today ? "font-semibold" : "text-ink")}>{new Date(at).getDate()}</span>
    </button>
    <div className="grid min-h-8 gap-1">{rows.map(row => <WeekRow key={row.id} row={row} within={within} />)}</div>
  </section>;
}

/** One automation on one day of the week, with each time of it, or how many there were. */
function WeekRow({ row, within }: { row: DayRow; within: Within }) {
  const { id, name, entries, busy, lead, ran } = row;
  const { t } = useTranslation("automations"), { look, ground } = useLook(lead, busy), below = !busy && within.compact && entries.length > 1;
  const times = busy ? <span>{busy.count ? t("list.runs", { count: busy.count }) : t("calendar.oftenShort")}</span> : <span className="flex flex-wrap gap-x-2">{entries.map(entry =>
    <time key={entry.at} dateTime={entry.at} className={cn("flex items-center gap-0.5", unresolved(entry) && "font-semibold text-error")}>
      {ran && !entry.run && <Icon name="todo" aria-hidden="true" className="size-3" />}{formatClock(entry.at)}
    </time>)}</span>;
  return <PlanRow data-calendar-entry={lead?.outcome ?? "counted"} data-automation={id} ground={ground} open={isOpened(id, entries, within.open)} mark={<Mark look={look} />} name={name} quiet={!ran} wraps={within.compact}
    onOpen={() => within.onOpen(id, viewOf(row))} end={<>{!below && times}<Tile id={id} within={within} /></>}
    second={(below || ground === "failed") && <span className="flex min-w-0 flex-1 flex-col">
      {below && times}
      {ground === "failed" && <span className="truncate"><span className="me-2 font-medium text-error">{look.word}</span><span dir="auto">{lead?.text}</span></span>}
    </span>} />;
}

function Month({ frame: { days, day, month, today }, byDay, failing, within, onPick }: {
  frame: Frame; byDay: ReadonlyMap<string, DayRow[]>; failing: ReadonlySet<string>; within: Within; onPick: (day: string) => void;
}) {
  const { i18n } = useTranslation();
  const weeks = useMemo(() => Array.from({ length: days.length / 7 }, (_, index) => monthWeek(days.slice(index * 7, index * 7 + 7), byDay)), [days, byDay]);
  return <div data-calendar-month>
    <div aria-hidden="true" className="grid grid-cols-7 pb-1 text-center text-xs text-muted">{days.slice(0, 7).map(each => <span key={each}>{formatWeekday(dayTime(each), i18n.language)}</span>)}</div>
    {weeks.map(week => within.compact
      ? <div key={week.days[0]} className="grid grid-cols-7 gap-x-1 border-t border-line py-1">{week.days.map(each =>
        <DayMarks key={each} day={each} today={each === today} shown={each === day} outside={!inMonth(each, month)} rows={byDay.get(each) ?? []} failing={failing.has(each)} onPick={() => onPick(each)} />)}</div>
      : <MonthWeekRow key={week.days[0]} week={week} month={month} today={today} within={within} />)}
  </div>;
}

/** One day of the month where names have no room: its date over a mark an automation, what failed first. */
function DayMarks({ day, today, shown, outside, rows, failing, onPick }: { day: string; today: boolean; shown: boolean; outside: boolean; rows: readonly DayRow[]; failing: boolean; onPick: () => void }) {
  const { t, i18n } = useTranslation("automations"), date = longDate(day, i18n.language);
  const ran = rows.filter(row => row.ran && !isFailing(row)).length, marks = [...failing ? ["failed"] : [], ...Array<string>(ran).fill("ran"), ...Array<string>(rows.filter(row => !row.ran).length).fill("ahead")].slice(0, 3);
  return <button type="button" data-calendar-pick={day} aria-pressed={shown} aria-current={today ? "date" : undefined} onClick={onPick}
    aria-label={[date, rows.length > 0 && t("filter.count", { count: rows.length }), failing && t("calendar.failing")].filter(Boolean).join(t("join"))}
    className={cn("flex h-11 cursor-pointer flex-col items-center justify-center gap-1 rounded-control text-sm tabular-nums hover:bg-hover active:bg-press aria-pressed:bg-tint aria-pressed:font-semibold", today ? "font-semibold text-working" : outside && "text-soft")}>
    {new Date(dayTime(day)).getDate()}
    <span aria-hidden="true" className="flex h-2 items-center gap-0.5">{marks.map((mark, index) => mark === "failed" ? <Icon key={index} name="error" className="size-2.5 text-error" />
      : <span key={index} className={cn("size-1.5 rounded-full", mark === "ran" ? "bg-muted" : "border border-muted")} />)}</span>
  </button>;
}

function MonthWeekRow({ week: { days, bars, lanes, cells }, month, today, within }: { week: MonthWeek; month: string; today: string; within: Within }) {
  const { t, i18n } = useTranslation("automations");
  return <div className="grid min-h-24 auto-rows-min grid-cols-7 content-start gap-y-0.5 border-t border-line pt-1 pb-2">
    {days.map((day, column) => {
      const date = longDate(day, i18n.language);
      return <button key={day} type="button" data-calendar-to-day={day} title={date} aria-label={date} aria-current={day === today ? "date" : undefined} onClick={() => within.onDay(day)} style={{ gridArea: `1 / ${column + 1}` }}
        className={cn("mx-0.5 h-7 cursor-pointer rounded-control text-center text-sm tabular-nums hover:bg-hover active:bg-press", day === today ? "font-semibold text-working" : !inMonth(day, month) && "text-soft")}>
        <span className={cn("rounded-control px-2 py-1", day === today && "bg-tint")}>{new Date(dayTime(day)).getDate()}</span>
      </button>;
    })}
    {bars.map(bar => <MonthBar key={`${bar.rows[0]!.id}:${bar.from}`} bar={bar} within={within} />)}
    {cells.map(({ rows, more }, column) => (rows.length > 0 || more.length > 0) && <div key={days[column]} style={{ gridArea: `${lanes + 2} / ${column + 1}` }} className="grid min-w-0 content-start gap-0.5 px-0.5">
      {rows.map(row => <MonthEntry key={row.id} row={row} within={within} />)}
      {more.length > 0 && <button type="button" data-calendar-more={days[column]} onClick={() => within.onDay(days[column]!)}
        className={cn("min-h-6 cursor-pointer rounded-inner px-1.5 text-start text-xs text-muted hover:bg-hover active:bg-press", more.some(row => isFailing(row)) && "font-medium text-error")}>{t("calendar.more", { count: more.length })}</button>}
    </div>)}
  </div>;
}

/** What runs on days in a row, filled as far as it ran. */
function MonthBar({ bar: { rows, from, to, ran, lane }, within }: { bar: Bar; within: Within }) {
  const { t, i18n } = useTranslation("automations"), { id, name } = rows[0]!, length = to - from + 1, { day } = rows[Math.max(ran - 1, 0)]!;
  const stands: Stands = { entries: rows.flatMap(row => row.entries), busy: rows.find(row => row.busy?.count)?.busy ?? null }, open = isOpened(id, stands.entries, within.open);
  const date = new Intl.DateTimeFormat(i18n.language, { month: "long", day: "numeric" }), dates = t("runs.range", { from: date.format(dayTime(rows[0]!.day)), to: date.format(dayTime(rows.at(-1)!.day)) });
  return <button type="button" data-calendar-bar={id} {...heldOn(id, day)} title={name} aria-label={[name, dates].join(t("join"))} aria-current={open ? "true" : undefined}
    onClick={() => within.onOpen(id, viewOf(stands), day)} style={{ gridArea: `${lane + 2} / ${from + 1} / auto / ${to + 2}` }}
    className={cn(planBox(ran === length ? "ran" : "ahead", open), "relative mx-0.5 flex h-6 items-center gap-1.5 overflow-hidden rounded-inner px-1.5 text-xs")}>
    {!open && ran > 0 && ran < length && <span aria-hidden="true" className="absolute inset-y-0 start-0 bg-well" style={{ width: `${ran / length * 100}%` }} />}
    <span dir="auto" className={cn("relative min-w-0 truncate", !ran && "text-muted")}>{name}</span>
    <span className="relative ms-auto flex"><Tile id={id} within={within} /></span>
  </button>;
}

/** What stands on one day alone. */
function MonthEntry({ row, within }: { row: DayRow; within: Within }) {
  const { id, name, day, entries, busy, lead, ran } = row;
  const { t, i18n } = useTranslation("automations"), { look, ground } = useLook(lead, busy), open = isOpened(id, entries, within.open);
  return <button type="button" data-calendar-entry={lead?.outcome ?? "counted"} data-automation={id} {...heldOn(id, day)} title={name} aria-label={[name, longDate(day, i18n.language), look.word].join(t("join"))} aria-current={open ? "true" : undefined}
    onClick={() => within.onOpen(id, viewOf(row), day)} className={cn(planBox(ground, open), "min-h-6 rounded-inner px-1.5 py-0.5 text-xs")}>
    <span className="flex gap-1">
      {(ground === "failed" || look.working) && <Icon name={look.icon} aria-hidden="true" className={cn("mt-0.5 size-3.5 flex-none", ground === "failed" ? "text-error" : "text-working")} />}
      <span dir="auto" className={cn("line-clamp-3 min-w-0 wrap-anywhere [word-break:auto-phrase]", !ran && "text-muted")}>{name}</span>
    </span>
  </button>;
}
