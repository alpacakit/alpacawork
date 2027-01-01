import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Words } from "@/components/ui/words";
import { FilterMenu } from "@/components/ui/filter-menu";
import { Icon } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { PendingRegion, ReadFailure, useDimmed } from "@/components/ui/loadable";
import { Seg } from "@/components/ui/tabs";
import { Tag } from "@/components/ui/tag";
import { dayHeading } from "@/domain/day-clock";
import { formatCalendarDate, formatClock, formatWeekday } from "@/domain/time";
import { DayWords } from "@/features/reader/DayHead";
import { useWidthBucket } from "@/lib/element-width";
import { heldAs } from "@/lib/held-press";
import { navigate } from "@/lib/history";
import { bringToTop } from "@/lib/reading-scroll";
import { cn } from "@/lib/utils";
import { useNow, useToday } from "@/state/clock";
import { AutomationScopeTile, isCompact } from "./AutomationMark";
import { AutomationExamples } from "./AutomationsEmpty";
import { dayOf, daysOf, inMonth, isFailing, isOpened, laidOut, monthWeek, only, slotsOf, startOf, stepped, unresolved, viewOf, type Bar, type Calendar, type Count, type DayRow, type Entry, type MonthWeek, type OftenRow, type Opened, type Stands } from "./calendar";
import { useAutomationCalendar } from "./data";
import type { AutomationFacts } from "./filters";
import { answerCalendar, askCalendar, useCalendarAsked, type CalendarMove } from "./open";
import { automationResults, type AutomationsPlace, type AutomationView, type CalendarPeriod } from "./place";
import { planBox, planOff, PlanRow, type PlanGround } from "./PlanRow";
import { dayTime, localDay } from "./results";
import { ResultMark, saysState, useRecovered, useResultLook, type ResultLook } from "./RunResults";
import { scopeChoices, ScopeFilter } from "./ScopeFilter";

/** When it is stands at the left of every view of the calendar: a time, or a date. */
const GUTTER = "grid grid-cols-[3rem_minmax(0,1fr)] gap-2";
/** An automation on a day has one name in the month, by its names or by the day under it: pressed in one, it is held in the other. */
const heldOn = (id: string, day: string) => heldAs(`${id}:${day}`);
/** Whether the clock starts it: nothing else puts it on the days ahead. */
const byClock = ({ on }: AutomationFacts) => on.some(({ event }) => event === "schedule");
/** What the entries need of the calendar they stand in. */
type Within = {
  facts: ReadonlyMap<string, AutomationFacts>; /** Automations of several projects stand together. */ mixed: boolean; compact: boolean;
  /** The automations that are off, while the calendar also shows when they would run. */ off: ReadonlySet<string>;
  open: Opened; /** `on`: the day it was pressed on, where the month shows it by its days: the calendar then stands at that day. */ onOpen: (id: string, view: AutomationView, on?: string) => void; onDay: (day: string) => void;
  /** The days something was left out of by what the calendar is narrowed by, and how that is let go. */ narrowed: ReadonlySet<string>; onClear: () => void;
  /** The clock starts none of the automations, on or off: there is nothing here to show or to switch on. */ unplanned: boolean;
};
/** The automations in view and those among them the calendar is of, as far as they are read. */
type Listed = { automations: readonly unknown[] | undefined; failed: unknown; retry: () => unknown; facts: readonly AutomationFacts[]; shown: readonly AutomationFacts[] };
/** What is drawn: the stretch of days, the day it stands at, the month shown (YYYY-MM), and today. */
type Frame = { period: CalendarPeriod; day: string; month: string; today: string; days: string[]; /** Also when the automations that are off would run. */ off: boolean };

/** The runs ahead and what the past ones came to, a day, a week or a month at a time. `onOpen` opens an automation, or one of its runs, where this stands; `open` is what is open there.
 *  `onClear` lets go of what the automations are narrowed by.
 *  `views` leads elsewhere from here: it stays with the days, which so never move under a finger going from one to the next.
 *  `notice` holds for all of it and scrolls with the times. */
export function AutomationCalendar({ place, onMove, onClear, listed: { automations, failed, retry, facts: all, shown }, open, onOpen, views, notice }: {
  place: AutomationsPlace; onMove: (move: CalendarMove) => void; onClear: () => void; listed: Listed; open: Opened; onOpen: (id: string, view: AutomationView) => void; views?: ReactNode; notice?: ReactNode;
}) {
  const { t, i18n } = useTranslation("automations");
  // Below that the month has no room for names: it shows marks, and the day chosen under it.
  const root = useRef<HTMLDivElement>(null), width = useWidthBucket(root, width => width > 0 ? isCompact(width) : null, { ignoreZero: true }), compact = width ?? false;
  const today = localDay(useToday()), day = place.day ?? today, period: CalendarPeriod = place.period ?? "day", month = place.month ?? day.slice(0, 7);
  const withOff = !!place.off, wanted = useMemo<Frame>(() => ({ period, day, month, today, off: withOff, days: daysOf(period, period === "month" ? month : day, today, i18n.language) }), [period, day, month, today, withOff, i18n.language]);
  const { days } = wanted, read = useAutomationCalendar(startOf(days[0]!), startOf(stepped("day", days.at(-1)!, 1)), withOff);
  const dim = useDimmed(read.isPlaceholderData);
  // The days last read stay as they were laid out until those asked for are here, so that what is shown changes once.
  const [frame, setFrame] = useState(wanted);
  if (frame !== wanted && !read.isPlaceholderData) setFrame(wanted);
  const facts = useMemo(() => new Map(shown.map(each => [each.automation.id, each])), [shown]);
  // Which automations these are of is not known before the list is read: nothing is said to be missing until then.
  const data = useMemo<Calendar | undefined>(() => automations && read.data && {
    entries: read.data.entries.filter(({ automationId }) => facts.has(automationId)), busyDays: read.data.busyDays.filter(({ automationId }) => facts.has(automationId)),
  }, [automations, read.data, facts]);
  const off = useMemo(() => new Set(frame.off ? shown.filter(({ automation }) => !automation.enabled).map(({ automation }) => automation.id) : []), [frame.off, shown]);
  const narrowed = useMemo(() => {
    const out = new Set(all.map(each => each.automation.id).filter(id => !facts.has(id)));
    return new Set([...read.data?.entries.filter(entry => out.has(entry.automationId)).map(dayOf) ?? [], ...read.data?.busyDays.filter(row => out.has(row.automationId)).map(row => row.day) ?? []]);
  }, [read.data, all, facts]);
  const failing = useMemo(() => new Set([...data?.entries.filter(unresolved).map(dayOf) ?? [], ...data?.busyDays.filter(row => row.unresolved).map(row => row.day) ?? []]), [data]);
  const go = (to: string, as = period, of?: string) => onMove({ day: to === today ? undefined : to, period: as === "day" ? undefined : as, month: of });
  // Another stretch opens at its top, and so does this one when a day is asked for: or further down, at the run looked for, where now is, or else what is open.
  const stand = data && frame === wanted && width !== null ? `${period}:${period === "day" ? day : days[0]}` : null, asked = useCalendarAsked(), met = useRef<typeof asked | undefined>(undefined);
  useEffect(() => {
    const box = root.current;
    if (!box || !stand) return;
    const first = met.current === undefined, sought = asked === met.current ? null : asked;
    met.current = asked;
    // Come back to as it was left, it stays where it was read: its head stands still while the rest is scrolled up past it.
    if (first && !sought && box.firstElementChild!.getBoundingClientRect().top > box.getBoundingClientRect().top + 1) return;
    bringToTop(box);
    const content = box.lastElementChild!, find = (what: string) => content.querySelector<HTMLElement>(what);
    const at = sought?.id && find(`[data-calendar-entry="scheduled"][data-automation="${sought.id}"]`) || find("[data-calendar-now]") || find('[aria-current="true"]');
    if (!at) return;
    // The room it is to be seen in begins under the head.
    at.style.scrollMarginTop = `${box.firstElementChild!.getBoundingClientRect().height}px`;
    const { top } = box.getBoundingClientRect();
    // Where it is seen with what comes after it, the top stays.
    (at.nextElementSibling ?? at).scrollIntoView({ block: "nearest" });
    if (box.getBoundingClientRect().top === top) return;
    at.scrollIntoView({ block: "center" });
    at.scrollIntoView({ block: "nearest" });
  }, [stand, asked]);
  useEffect(() => answerCalendar, []);
  const step = (icon: "left" | "right", by: 1 | -1, label: string) => <Button variant="quiet" size="icon" aria-label={label} title={label}
    data-calendar-step={icon} onClick={() => go(stepped(period, period === "month" ? month + day.slice(7) : day, by))}><Icon name={icon} className="size-3.5" /></Button>;
  const [before, after] = {
    day: [t("calendar.previousDay"), t("calendar.nextDay")], week: [t("calendar.previous"), t("calendar.next")], month: [t("calendar.previousMonth"), t("calendar.nextMonth")],
  }[period] as [string, string];
  const within: Within = { facts, mixed: !place.scope && scopeChoices(all).length > 1, compact, off, open, onDay: to => go(to, "day"), narrowed, onClear,
    unplanned: !!automations && !all.some(byClock),
    // What opens may leave the month no room for names: the day under it is the one the calendar stands at,
    // in the month shown though it be of the one beside it. Both are one step of the history.
    onOpen: (id, view, on = day) => navigate(() => { if (on !== day) go(on, period, inMonth(on, month) ? undefined : month); onOpen(id, view); }) };
  return <div ref={root} data-automation-calendar={period} className="@container">
    <div data-panel-sticky="" className="stick-top in-data-phone-panel:static z-2 -mx-2 mb-2 border-b border-line bg-surface px-2">
      {views}
      {/* What the heading says never moves a button: it has its own room, and where that is short the choices have a line to themselves. */}
      <div className={cn("flex flex-wrap items-center gap-x-1 gap-y-2 pb-2 pointer-coarse:[--touch-shift:--spacing(-1)]", views ? "pt-1" : "pt-2")}>
        <Button variant="outline" data-calendar-today onClick={() => { go(today); askCalendar(); }}>{t("calendar.today")}</Button>
        {step("left", -1, before)}{step("right", 1, after)}
        <h2 aria-live="polite" data-calendar-heading className="m-0 ms-1 flex min-h-(--control) min-w-0 flex-1 items-center text-sm font-normal tabular-nums @2xl:min-w-44"><Heading frame={wanted} /></h2>
        <div className="flex min-w-0 basis-full flex-wrap items-center gap-2 @2xl:basis-auto">
          <Seg track height="control" label={t("calendar.period")} value={period} onChange={next => go(day, next)}
            items={[["day", t("calendar.day")], ["week", t("calendar.week")], ["month", t("calendar.month")]]} />
          <ScopeFilter of={all} current={place.scope} onChange={scope => onMove({ scope })} />
          <OffFilter of={all} current={place.off} onChange={off => onMove({ off })} />
        </div>
      </div>
      {period === "day" && <div role="group" aria-label={t("calendar.days")} className="mb-2 grid grid-cols-7 gap-1">
        {days.map(each => <DayButton key={each} day={each} today={each === today} shown={each === day} failing={failing.has(each)} onPick={() => go(each)} />)}
      </div>}
      {/* A month of names is longer than the screen. */}
      {period === "month" && !compact && <Weekdays days={days} />}
    </div>
    {notice}
    {failed && !automations ? <ReadFailure size="region" what={t("list.failed")} error={failed} retry={retry} />
      : !data ? read.error ? <ReadFailure size="region" what={t("calendar.failed")} error={read.error} retry={() => read.refetch()} /> : <PendingRegion pending shape="rows" />
      : <div className={dim}>{frame.period === "day" ? <Day data={data} day={frame.day} today={frame.today} within={within} />
        : <Stretch frame={frame} data={data} failing={failing} within={within} onPick={to => go(to)} />}</div>}
  </div>;
}

/** Whether the calendar also shows when the automations that are off would run. It is no choice while none of them runs by the clock. */
function OffFilter({ of, current, onChange }: { of: readonly AutomationFacts[]; current: AutomationsPlace["off"]; onChange: (off: AutomationsPlace["off"]) => void }) {
  const { t } = useTranslation("automations");
  if (!current && !of.some(each => !each.automation.enabled && byClock(each))) return null;
  return <FilterMenu<"shown" | ""> name="off" label={t("calendar.offFilter")} current={current ?? ""} active={!!current} className="flex-initial"
    choices={[{ value: "", name: t("calendar.onOnly"), hint: t("calendar.onOnlyHint") }, { value: "shown", name: t("calendar.withOff"), hint: t("calendar.withOffHint") }]}
    onChange={off => onChange(off || undefined)} />;
}

/** The stretch of days shown, by its day, its two ends or its month: said as days are said over every list of runs. */
function Heading({ frame: { period, day, month, days, today } }: { frame: Frame }) {
  const { t, i18n } = useTranslation("automations"), name = useDayName(), date = (each: string) => formatCalendarDate(dayTime(each), dayTime(today), i18n.language);
  if (period === "day") return <Words said={name(day)}><DayWords at={dayTime(day)} today={dayTime(today)} /></Words>;
  return <Words className="font-semibold">{period === "week" ? t("runs.range", { from: date(days[0]!), to: date(days.at(-1)!) })
    : new Intl.DateTimeFormat(i18n.language, { year: "numeric", month: "long" }).format(dayTime(`${month}-01`))}</Words>;
}
/** A day by its date and weekday. */
const useDayName = () => {
  const { t, i18n } = useTranslation("people"), today = useToday();
  return (day: string) => dayHeading(dayTime(day), today, t, i18n.language).date;
};
/** A week or a month: what runs too often to stand on its days, then the days. */
function Stretch({ frame, data, failing, within, onPick }: {
  frame: Frame; data: Calendar; failing: ReadonlySet<string>; within: Within; onPick: (day: string) => void;
}) {
  const { t } = useTranslation("automations"), { period, day, month, days, today } = frame;
  // The days of the months beside it fill up the weeks of a month, and are not counted in it.
  const { byDay, often } = useMemo(() => laidOut(data, period === "month" ? days.filter(each => inMonth(each, month)) : days), [data, period, days, month]);
  if (!often.length && !days.some(each => byDay.has(each))) return <Nothing days={days} within={within}>{t("calendar.emptyPeriod")}</Nothing>;
  return <>
    {/* Under a month of marks, the day chosen says it of itself. */}
    {!(period === "month" && within.compact) && <OftenRows rows={often} within={within} />}
    {period === "week" ? <div data-calendar-week>{days.map(each => <WeekDay key={each} day={each} today={each === today} rows={byDay.get(each) ?? []} within={within} />)}</div>
      : <Month frame={frame} byDay={byDay} failing={failing} within={within} onPick={onPick} />}
    {period === "month" && within.compact && <section data-calendar-picked className="mt-2 border-t border-line pt-3">
      <h3 className="m-0 mb-1 text-sm font-normal tabular-nums"><DayWords at={dayTime(day)} today={dayTime(today)} /></h3><Day key={day} data={data} day={day} today={today} within={within} />
    </section>}
  </>;
}

/** One day: what runs too often to stand at its times, then the rest at theirs. */
function Day({ data, day, today, within }: { data: Calendar; day: string; today: string; within: Within }) {
  const { t } = useTranslation("automations"), entries = data.entries.filter(entry => dayOf(entry) === day), { often } = useMemo(() => laidOut(data, [day]), [data, day]);
  if (!often.length && !entries.length) return <Nothing days={[day]} within={within}>{t(day < today ? "calendar.emptyPast" : "calendar.empty")}</Nothing>;
  return <><OftenRows rows={often} day={day} within={within} />{entries.length > 0 && <DayPlan entries={entries} today={day === today} within={within} />}</>;
}

/** Said where nothing stands on `days`: that there is nothing (and how to ask for something, where nothing is registered), or that what there is was narrowed out. */
function Nothing({ days, within, children }: { days: readonly string[]; within: Within; children: ReactNode }) {
  const { t } = useTranslation("automations");
  return days.some(day => within.narrowed.has(day))
    ? <Message data-calendar-empty="narrowed" tone="empty" icon="automation" size="region" title={t("calendar.emptyFiltered")} secondary={{ label: t("list.clearFilters"), run: within.onClear }} />
    : <>
      <p data-calendar-empty className="m-0 py-8 text-center text-sm text-muted">{children}</p>
      {within.unplanned && <AutomationExamples of="clock" />}
    </>;
}

function DayButton({ day, today, shown, failing, onPick }: { day: string; today: boolean; shown: boolean; failing: boolean; onPick: () => void }) {
  const { t, i18n } = useTranslation("automations");
  const at = dayTime(day), date = useDayName()(day);
  return <button type="button" data-calendar-day={day} aria-pressed={shown} aria-current={today ? "date" : undefined} onClick={onPick}
    aria-label={failing ? `${date}${t("join")}${t("calendar.failing")}` : date}
    className={cn("relative flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-control text-xs tabular-nums text-muted hover:bg-hover active:bg-press aria-pressed:bg-tint narrow:h-13 narrow:flex-col narrow:gap-0", today && "text-accent")}>
    <span>{formatWeekday(at, i18n.language)}</span>
    <span className={cn("text-sm font-medium", !today && "text-ink", shown && "font-semibold")}>{new Date(at).getDate()}</span>
    {failing && <Icon name="error" aria-hidden="true" className="absolute end-1 top-1 size-2.5 text-error" />}
  </button>;
}

/** Says that what stands here is of an automation that is off, whatever of it ran. Its outline takes no height: the line it is in stays as tall as the others. */
function OffTag({ id, within, className }: { id: string; within: Within; className?: string }) {
  const { t } = useTranslation("automations");
  return within.off.has(id) && <Tag className={cn("-my-px", className)}>{t("mark.off")}</Tag>;
}
/** What the look of a run is asked with where there is none. */
const NO_RUN: Parameters<typeof useResultLook>[0] = { outcome: "quiet", followed: [], run: { state: "done", tasks: [], recoveredAt: null, phase: null, passed: null } };

const aheadOf = (id: string, within: Within): PlanGround => within.off.has(id) ? "off" : "ahead";
/** How what stands looks: by the run it is read by, by how many there were where only that is known, or as ahead, once turned on where its automation is off. */
function useLook(id: string, within: Within, lead: Entry | null, count: Count | null): { look: ResultLook; ground: PlanGround } {
  const { t } = useTranslation("automations"), { outcome, followed = [], run } = lead ?? {};
  const own = useResultLook(run && outcome && outcome !== "scheduled" ? { outcome, followed, run } : NO_RUN);
  if (lead && run) return { look: own, ground: unresolved(lead) ? "failed" : own.working ? "working" : "ran" };
  const plain = { working: false, said: false };
  if (count?.unresolved) return { look: { ...plain, icon: "error", tone: "error", word: t("runs.dayFailed", { count: count.failed }) }, ground: "failed" };
  if (count?.count) return { look: { ...plain, icon: "done", tone: "quiet", word: t("list.runs", { count: count.count }) }, ground: "ran" };
  return { look: { ...plain, icon: "todo", tone: "quiet", word: t("calendar.scheduled") }, ground: aheadOf(id, within) };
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
  const { look, ground } = useLook(id, within, null, { count, failed, unresolved: open });
  // It stands for the automation over all the days, whichever of its runs is open.
  return <PlanRow data-calendar-often-row={id} {...day && heldOn(id, day)} ground={ground} open={within.open?.id === id} mark={<Mark look={look} />} name={name} quiet={!count} wraps={within.compact}
    onOpen={() => within.onOpen(id, count ? automationResults : { pane: "about" })}
    end={<>{count > 0 && <span>{t("list.runs", { count })}</span>}<Tile id={id} within={within} /></>}
    second={<>
      <span className="flex-none">{id}</span>
      <OffTag id={id} within={within} />
      {failed > 0 && <span className={cn("flex-none", open > 0 && "font-medium text-error")}>{t(open > 0 ? "runs.dayFailed" : "calendar.recovered", { count: failed })}</span>}
      <span className="min-w-0 truncate">{within.facts.get(id)!.label}</span>
    </>} />;
}

function DayPlan({ entries, today, within }: { entries: readonly Entry[]; today: boolean; within: Within }) {
  const now = useNow();
  const slots = slotsOf(entries), next = slots.findIndex(slot => slot.at > now);
  const nowLine: ReactNode = today && <div key="now" data-calendar-now className={cn(GUTTER, "my-1 items-center text-end text-xs font-semibold tabular-nums text-accent")}>
    <time dateTime={new Date(now).toISOString()}>{formatClock(new Date(now).toISOString())}</time><span aria-hidden="true" className="h-px bg-accent" />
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
  const { look, ground } = useLook(id, within, entry, null), recovered = useRecovered(run, entry.at), state = run && saysState(look, { run, received });
  const text = run?.state === "waiting" && received !== null ? t("runs.pending", { count: received }) : entry.text;
  return <PlanRow data-calendar-entry={outcome} data-automation={id} {...heldOn(id, dayOf(entry))} ground={ground} open={isOpened(id, [entry], within.open)} mark={<Mark look={look} />} name={name} quiet={!run} wraps={within.compact}
    onOpen={() => within.onOpen(id, viewOf(only(entry)))} end={<Tile id={id} within={within} />}
    second={<>
      <span className="flex-none">{id}</span>
      <OffTag id={id} within={within} />
      {state && <span className={cn("flex-none", ground === "failed" && "font-medium text-error")}>{look.word}</span>}
      {recovered && <span className="flex-none">{recovered}</span>}
      {until !== null && <span className="flex-none">{t("calendar.until", { time: formatClock(until), runs: t("list.runs", { count }) })}</span>}
      {text && <span dir="auto" title={text} className="min-w-0 truncate">{text}</span>}
    </>} />;
}

function WeekDay({ day, today, rows, within }: { day: string; today: boolean; rows: readonly DayRow[]; within: Within }) {
  const { i18n } = useTranslation(), at = dayTime(day), date = useDayName()(day);
  return <section data-calendar-week-day={day} aria-label={date} className={cn(GUTTER, "border-t border-line py-1 first:border-t-0")}>
    <button type="button" data-calendar-to-day={day} title={date} aria-label={date} aria-current={today ? "date" : undefined} onClick={() => within.onDay(day)}
      data-calendar-now={today ? "" : undefined} className={cn("touch-target-y flex h-8 cursor-pointer items-center justify-end gap-1 rounded-control pe-1 text-xs tabular-nums text-muted hover:bg-hover active:bg-press", today && "font-semibold text-accent")}>
      <span className="min-w-0 truncate">{formatWeekday(at, i18n.language)}</span><span className={cn("min-w-4 text-end text-sm font-medium", today ? "font-semibold" : "text-ink")}>{new Date(at).getDate()}</span>
    </button>
    <div className="grid min-h-8 gap-1">{rows.map(row => <WeekRow key={row.id} row={row} within={within} />)}</div>
  </section>;
}

/** One automation on one day of the week, with each time of it, or how many there were. */
function WeekRow({ row, within }: { row: DayRow; within: Within }) {
  const { id, name, entries, busy, lead, ran } = row;
  const { t } = useTranslation("automations"), { look, ground } = useLook(id, within, lead, busy), below = !busy && within.compact && entries.length > 1;
  const times = busy ? <span>{busy.count ? t("list.runs", { count: busy.count }) : t("calendar.oftenShort")}</span> : <span className="flex flex-wrap gap-x-2">{entries.map(entry =>
    <time key={entry.at} dateTime={entry.at} {...planOff(entry.run ? "ran" : aheadOf(id, within), false)} className={cn("flex items-center gap-0.5", unresolved(entry) ? "font-semibold text-error" : "text-muted")}>
      {ran && !entry.run && <Icon name="todo" aria-hidden="true" className="size-3" />}{formatClock(entry.at)}
    </time>)}</span>;
  return <PlanRow data-calendar-entry={lead?.outcome ?? "counted"} data-automation={id} ground={ground} open={isOpened(id, entries, within.open)} mark={<Mark look={look} />} name={name} quiet={!ran} wraps={within.compact}
    onOpen={() => within.onOpen(id, viewOf(row))} end={<><OffTag id={id} within={within} />{!below && times}<Tile id={id} within={within} /></>}
    second={(below || ground === "failed") && <span className="flex min-w-0 flex-1 flex-col">
      {below && times}
      {ground === "failed" && <span title={lead?.text ?? undefined} className="truncate"><span className="me-2 font-medium text-error">{look.word}</span><span dir="auto">{lead?.text}</span></span>}
    </span>} />;
}

/** The weekdays over the columns of a month. */
function Weekdays({ days }: { days: readonly string[] }) {
  const { i18n } = useTranslation();
  return <div aria-hidden="true" className="grid grid-cols-7 pb-1 text-center text-xs text-muted">{days.slice(0, 7).map(each => <span key={each}>{formatWeekday(dayTime(each), i18n.language)}</span>)}</div>;
}

function Month({ frame: { days, day, month, today }, byDay, failing, within, onPick }: {
  frame: Frame; byDay: ReadonlyMap<string, DayRow[]>; failing: ReadonlySet<string>; within: Within; onPick: (day: string) => void;
}) {
  const weeks = useMemo(() => Array.from({ length: days.length / 7 }, (_, index) => monthWeek(days.slice(index * 7, index * 7 + 7), byDay, within.off)), [days, byDay, within.off]);
  return <div data-calendar-month>
    {within.compact && <Weekdays days={days} />}
    {weeks.map(week => within.compact
      ? <div key={week.days[0]} className="grid grid-cols-7 gap-x-1 border-t border-line py-1">{week.days.map(each =>
        <DayMarks key={each} day={each} today={each === today} shown={each === day} outside={!inMonth(each, month)} rows={byDay.get(each) ?? []} failing={failing.has(each)} within={within} onPick={() => onPick(each)} />)}</div>
      : <MonthWeekRow key={week.days[0]} week={week} month={month} day={day} today={today} within={within} />)}
  </div>;
}

/** One day of the month where names have no room: its date over a mark an automation, what failed first. */
function DayMarks({ day, today, shown, outside, rows, failing, within, onPick }: { day: string; today: boolean; shown: boolean; outside: boolean; rows: readonly DayRow[]; failing: boolean; within: Within; onPick: () => void }) {
  const { t } = useTranslation("automations"), date = useDayName()(day), off = rows.filter(row => within.off.has(row.id)).length;
  const ran = rows.filter(row => row.ran && !isFailing(row)).length, marks = [...failing ? ["failed"] : [], ...Array<string>(ran).fill("ran"), ...rows.filter(row => !row.ran).map(row => aheadOf(row.id, within)).sort()].slice(0, 3);
  return <button type="button" data-calendar-pick={day} data-calendar-now={today ? "" : undefined} aria-pressed={shown} aria-current={today ? "date" : undefined} onClick={onPick}
    aria-label={[date, rows.length > 0 && t("filter.count", { count: rows.length }), off > 0 && t("calendar.offCount", { count: off }), failing && t("calendar.failing")].filter(Boolean).join(t("join"))}
    className={cn("flex h-11 cursor-pointer flex-col items-center justify-center gap-1 rounded-control text-sm tabular-nums hover:bg-hover active:bg-press aria-pressed:bg-tint aria-pressed:font-semibold", today ? "font-semibold text-accent" : outside && "text-soft")}>
    {new Date(dayTime(day)).getDate()}
    <span aria-hidden="true" className="flex h-2 items-center gap-0.5">{marks.map((mark, index) => mark === "failed" ? <Icon key={index} name="error" className="size-2.5 text-error" />
      : <span key={index} className={mark === "off" ? "h-px w-1.5 bg-muted" : cn("size-1.5 rounded-full", mark === "ran" ? "bg-muted" : "border border-muted")} />)}</span>
  </button>;
}

function MonthWeekRow({ week: { days, bars, lanes, cells }, month, day: chosen, today, within }: { week: MonthWeek; month: string; /** The one the calendar stands at. */ day: string; today: string; within: Within }) {
  const { t } = useTranslation("automations"), nameOf = useDayName();
  return <div className="grid min-h-24 auto-rows-min grid-cols-7 content-start gap-y-0.5 border-t border-line pt-1 pb-2 first:border-t-0">
    {days.map((day, column) => {
      const date = nameOf(day);
      return <button key={day} type="button" data-calendar-to-day={day} data-calendar-now={day === today ? "" : undefined} title={date} aria-label={date} aria-current={day === today ? "date" : undefined} onClick={() => within.onDay(day)} style={{ gridArea: `1 / ${column + 1}` }}
        className={cn("mx-0.5 h-7 cursor-pointer rounded-control text-center text-sm tabular-nums hover:bg-hover active:bg-press", day === today ? "font-semibold text-accent" : !inMonth(day, month) && "text-soft")}>
        <span className={cn("rounded-control px-2 py-1", day === chosen && "bg-tint")}>{new Date(dayTime(day)).getDate()}</span>
      </button>;
    })}
    {bars.map(bar => <MonthBar key={`${bar.rows[0]!.id}:${bar.from}`} bar={bar} within={within} />)}
    {cells.map(({ rows, more }, column) => (rows.length > 0 || more.length > 0) && <div key={days[column]} style={{ gridArea: `${lanes + 2} / ${column + 1}` }} className="grid min-w-0 content-start gap-0.5 px-0.5">
      {rows.map(row => <MonthEntry key={row.id} row={row} within={within} />)}
      {more.length > 0 && <button type="button" data-calendar-more={days[column]} onClick={() => within.onDay(days[column]!)}
        className="flex min-h-6 cursor-pointer items-center gap-1 rounded-control px-1.5 text-start text-xs text-muted hover:bg-hover active:bg-press">{more.some(isFailing) && <Icon name="error" aria-label={t("calendar.failing")} className="size-3.5 flex-none text-error" />}{t("calendar.more", { count: more.length })}</button>}
    </div>)}
  </div>;
}

/** What runs on days in a row, filled as far as it ran. */
function MonthBar({ bar: { rows, from, to, ran, lane }, within }: { bar: Bar; within: Within }) {
  const { t } = useTranslation("automations"), { id, name } = rows[0]!, length = to - from + 1, { day } = rows[Math.max(ran - 1, 0)]!;
  const stands: Stands = { entries: rows.flatMap(row => row.entries), busy: rows.find(row => row.busy?.count)?.busy ?? null }, open = isOpened(id, stands.entries, within.open);
  const ground: PlanGround = ran === length ? "ran" : aheadOf(id, within), nameOf = useDayName(), dates = t("runs.range", { from: nameOf(rows[0]!.day), to: nameOf(rows.at(-1)!.day) });
  return <button type="button" data-calendar-bar={id} {...heldOn(id, day)} title={name} aria-label={[name, dates, within.off.has(id) && t("mark.off")].filter(Boolean).join(t("join"))} aria-current={open ? "true" : undefined}
    onClick={() => within.onOpen(id, viewOf(stands), day)} style={{ gridArea: `${lane + 2} / ${from + 1} / auto / ${to + 2}` }}
    {...planOff(ground, open)} className={cn(planBox(ground, open), "relative mx-0.5 flex h-6 items-center gap-1.5 overflow-hidden px-1.5 text-xs")}>
    {!open && ran > 0 && ran < length && <span aria-hidden="true" className="absolute inset-y-0 start-0 bg-well" style={{ width: `${ran / length * 100}%` }} />}
    <span dir="auto" className={cn("relative min-w-0 truncate", !ran && "text-muted")}>{name}</span>
    <span className="relative ms-auto flex flex-none items-center gap-1.5"><OffTag id={id} within={within} /><Tile id={id} within={within} /></span>
  </button>;
}

/** What stands on one day alone. */
function MonthEntry({ row, within }: { row: DayRow; within: Within }) {
  const { id, name, day, entries, busy, lead, ran } = row;
  const { t } = useTranslation("automations"), date = useDayName()(day), { look, ground } = useLook(id, within, lead, busy), open = isOpened(id, entries, within.open);
  return <button type="button" data-calendar-entry={lead?.outcome ?? "counted"} data-automation={id} {...heldOn(id, day)} title={name} aria-label={[name, date, look.word, within.off.has(id) && t("mark.off")].filter(Boolean).join(t("join"))} aria-current={open ? "true" : undefined}
    onClick={() => within.onOpen(id, viewOf(row), day)} {...planOff(ground, open)} className={cn(planBox(ground, open), "min-h-6 px-1.5 py-0.5 text-xs")}>
    <span className="flex gap-1">
      {(ground === "failed" || look.working) && <Icon name={look.icon} aria-hidden="true" className={cn("mt-0.5 size-3.5 flex-none", ground === "failed" ? "text-error" : "text-working")} />}
      <span dir="auto" className={cn("line-clamp-3 min-w-0 wrap-anywhere [word-break:auto-phrase]", !ran && "text-muted")}>{name}</span>
    </span>
    {/* A day of the month can be narrower than the word is in some languages. */}
    <OffTag id={id} within={within} className="max-w-full flex-initial rounded-control wrap-anywhere whitespace-normal hyphens-auto" />
  </button>;
}
