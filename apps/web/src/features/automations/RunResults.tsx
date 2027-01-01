import { useRef, type ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { MoreLine } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { LIST_ROW, ROW_COVER } from "@/components/ui/list-row";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { Seg } from "@/components/ui/tabs";
import { TONE, useTaskLook, type LookTask, type Tone } from "@/components/ui/tone";
import { dayClock } from "@/domain/day-clock";
import { formatCalendarDate, formatClock, formatWeekday } from "@/domain/time";
import { DayWords } from "@/features/reader/DayHead";
import { useKeptReading } from "@/features/reader/viewer/reading";
import { useListMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { useLeadingTask, type ResultsRead } from "./data";
import { runView, type AutomationView } from "./place";
import { dayTime, isAtWork, isQuiet, offeredFilters, resultFilters, resultKey, shownOfDay, type Result, type ResultDay, type ResultFilter } from "./results";
import type { Run } from "./shape";
import { outcomeWord, runWords, statsDurationText } from "./words";

/** What the row is read as: what its work asks or reported, else the task it handed the work to, else what the run said of itself. */
export function resultTitle(t: TFunction<"automations">, { run, outcome, reported, received }: Pick<Result, "run" | "outcome" | "reported" | "received">): string {
  if (run.state === "waiting" && received !== null) return t("runs.pending", { count: received });
  if (outcome !== "failed" && outcome !== "skipped") {
    if (reported) return reported;
    if (run.tasks.length === 1 && run.tasks[0]!.title) return run.tasks[0]!.title;
  }
  return runWords(t, { ...run, folded: undefined });
}

export type ResultLook = { icon: IconName; tone: Tone; word: string; /** Its work is still going. */ working: boolean; /** The word says what the mark alone would leave unsaid. */ said: boolean };
/** The states a task goes no further from by itself. */
const OVER: ReadonlySet<LookTask["state"]> = new Set(["done", "stopped", "error"]);
export const NO_TASK: LookTask = { state: "done", ball: null, rowFacts: null };

/**
 * One state a row, whatever started it: that of the tasks its run handed the work to, while the run itself went
 * through. So a row is at work until the work it started is over, and asks for the person where a task does.
 */
export function useResultLook({ outcome, run, followed }: Pick<Result, "outcome" | "followed"> & { run: Pick<Result["run"], "state" | "tasks" | "recoveredAt" | "passed" | "phase"> }): ResultLook & { /** Nothing more will come of it. */ over: boolean } {
  const { t } = useTranslation("automations");
  const own = useLeadingTask({ run, followed });
  const look = useTaskLook(own ?? NO_TASK), working = isAtWork({ outcome, run }, own ? look.tone : undefined);
  if (working) return { icon: "underway", tone: "working", word: outcome === "active" ? t("ui:state.doing") : look.word, working, said: true, over: false };
  if (outcome === "active") return { icon: "pause", tone: "quiet", word: outcomeWord(t, run), working, said: true, over: false };
  if (outcome === "failed") return { icon: "error", tone: run.recoveredAt !== null ? "quiet" : "error", word: outcomeWord(t, run), working: false, said: true, over: true };
  if (outcome === "stopped") return { icon: "stopped", tone: "quiet", word: outcomeWord(t, run), working: false, said: true, over: true };
  if (outcome === "skipped") return { icon: "setAside", tone: "quiet", word: outcomeWord(t, run), working: false, said: true, over: true };
  const word = run.passed === "changed" || run.passed === "unchanged" || run.passed === "rejected" ? t(`pass.word.${run.passed}`) : null;
  // A task that is not plainly done says so itself, over what the run did with a value: it may ask for the person.
  if (own && look.icon !== "done") return { icon: look.icon, tone: look.tone, word: look.word, working, said: true, over: OVER.has(own.state) };
  // Its result stands; work it did not wait for goes on.
  if (run.phase === "background") return { icon: "underway", tone: "working", word: t("runs.goesOn", { word: word ?? (own ? look.word : outcomeWord(t, run)) }), working: true, said: true, over: false };
  if (word) return { icon: run.passed === "rejected" ? "answer" : "done", tone: outcome === "quiet" ? "quiet" : "done", word, working, said: true, over: true };
  if (own) return { icon: look.icon, tone: look.tone, word: look.word, working, said: false, over: true };
  return { icon: "done", tone: outcome === "quiet" ? "quiet" : "done", word: outcomeWord(t, run), working, said: false, over: true };
}

/** Whether the state's word stands beside the title: not where the title says it already, as the count a wait goes on for does. */
export const saysState = (look: ResultLook, { run, received }: Pick<Result, "received"> & { run: Pick<Run, "state"> }) => look.said && !(run.state === "waiting" && received !== null);

/** When what failed at `at` worked again, or null while nothing has made up for it. */
export function useRecovered(run: Pick<Run, "recoveredAt"> | null, at: string): string | null {
  const { t, i18n } = useTranslation("automations"), { t: peopleT } = useTranslation("people");
  return run?.recoveredAt ? t("runs.recovered", { time: dayClock(Date.parse(run.recoveredAt), Date.now(), peopleT, i18n.language, Date.parse(at)) }) : null;
}

export function ResultMark({ look, className }: { look: ResultLook; className?: string }) {
  return <span role="img" aria-label={look.word} title={look.word} data-result-mark={look.icon} className={cn("relative z-1 inline-flex flex-none", className)}>
    <Icon name={look.icon} aria-hidden="true" className={cn("size-4", TONE[look.tone])} />
  </span>;
}

/** How many runs a row stands for: where each said something else, how many there are besides the one it speaks of. */
export const runsText = (t: TFunction<"automations">, { count, alike }: Pick<Result, "count" | "alike">): string =>
  alike ? t("list.runs", { count }) : t("runs.besides", { count: count - 1 });

/** How long the work has gone on, and how long it usually takes once it has gone past that. */
export function useWorkingTime({ run, usualMs }: Pick<Result, "run" | "usualMs">, working: boolean): { spent: string; usual: string | null } | null {
  const { t } = useTranslation("automations"), { t: treeT } = useTranslation("tree");
  const now = useNow();
  if (!working) return null;
  const spent = Math.max(1000, now - Date.parse(run.at));
  return { spent: statsDurationText(spent, t, treeT), usual: usualMs !== null && spent > usualMs ? statsDurationText(usualMs, t, treeT) : null };
}

/** One result, in the same places whatever came of it: its mark, what came of it, how many runs it stands for and when, and under it only what is out of the ordinary. */
function ResultLine({ result, time, name, active, onOpen }: {
  result: Result; time: string | null; name?: string; active?: boolean; onOpen: () => void;
}) {
  const { t } = useTranslation("automations");
  const { run, count, received, deliverables } = result, recovered = useRecovered(run, run.at);
  const look = useResultLook(result), working = useWorkingTime(result, look.working), quiet = isQuiet(result);
  const title = resultTitle(t, result);
  const facts: ReactNode[] = [
    name && <span key="name" dir="auto" className="min-w-0 truncate text-ink">{name}</span>,
    saysState(look, result) && <span key="state" data-result-state className={cn("flex-none font-medium tabular-nums", !quiet && TONE[look.tone])}>{look.word}{working && ` ${working.spent}`}</span>,
    working?.usual && <span key="usual" className="flex-none">{t("runs.usually", { time: working.usual })}</span>,
    recovered && <span key="recovered" className="flex-none">{recovered}</span>,
    run.kind === "trial" && <span key="trial" data-automation-trial className="flex-none">{t("origin.trial")}</span>,
    run.event.manual && run.kind === "real" && <span key="manual" className="flex-none">{t("runs.manual")}</span>,
    received !== null && received > 1 && run.state !== "waiting" && <span key="received" className="flex-none">{t("runs.received", { count: received })}</span>,
    count === 1 && run.tasks.length > 0 && <span key="task" className="flex-none">{run.tasks[0]!.id}{run.tasks.length > 1 && ` +${run.tasks.length - 1}`}</span>,
    count === 1 && !run.tasks.length && run.triggerTask && <span key="trigger" className="flex-none">{t("runs.from", { task: run.triggerTask })}</span>,
    deliverables[0] && <span key="deliverable" className="flex min-w-0 items-center gap-1"><Icon name="file" className="size-3 flex-none" /><span dir="auto" className="truncate">{deliverables[0]}</span></span>,
  ].filter(Boolean);
  return <li data-automation-run={`${run.automationId}:${run.number}`} data-result={result.outcome} data-motion-key={resultKey(result)} data-active={active || undefined}
    className={cn(LIST_ROW, "relative py-2 data-active:bg-tint")}>
    <div className="grid grid-cols-[var(--lead)_minmax(0,1fr)_auto] gap-x-2 text-sm">
      <ResultMark look={look} className="h-[1lh] items-center" />
      <button type="button" data-result-open aria-current={active || undefined} onClick={onOpen} className={cn("min-w-0 cursor-pointer text-start", ROW_COVER)}>
        <span dir="auto" className={cn("line-clamp-2 [overflow-wrap:anywhere] [word-break:auto-phrase]", quiet && "text-muted")}>{title}</span>
      </button>
      <span className="flex h-[1lh] items-center gap-3 text-xs text-muted tabular-nums">
        {count > 1 && <span>{runsText(t, result)}</span>}
        {time && <time dateTime={run.at} className="min-w-9 text-end">{time}</time>}
      </span>
      {facts.length > 0 && <span className="col-span-2 col-start-2 flex min-w-0 items-center gap-3 text-xs text-muted tabular-nums">{facts}</span>}
    </div>
  </li>;
}

function DayHeading({ day, from }: Pick<ResultDay, "day" | "from">) {
  const { t, i18n } = useTranslation("automations"), { t: peopleT } = useTranslation("people");
  const now = useNow();
  const date = (each: string) => peopleT("day.date", { date: formatCalendarDate(dayTime(each), now, i18n.language), weekday: formatWeekday(dayTime(each), i18n.language) });
  return <h3 data-automation-run-day={day} data-motion-key={`day:${day}`} className="m-0 border-b border-line pb-1.5 text-xs tabular-nums">
    {from !== day ? <span className="font-semibold text-ink">{t("runs.range", { from: date(from), to: date(day) })}</span> : <DayWords at={dayTime(day)} today={now} />}
  </h3>;
}

function DaySection({ section, row }: { section: ResultDay; row: (result: Result, days: boolean) => ReactNode }) {
  const { t } = useTranslation("automations");
  const [whole, setWhole] = useKeptReading(`day:${section.day}`, false);
  const shown = shownOfDay(section.rows, whole), rest = section.rows.length - shown.length;
  return <section className="mt-4 first:mt-0">
    <DayHeading day={section.day} from={section.from} />
    <ul className="isolate m-0 list-none p-0">{shown.map(result => row(result, section.from !== section.day))}</ul>
    {(rest > 0 || whole) && <MoreLine data-results-rest open={whole} onClick={() => setWhole(!whole)}
      label={whole ? t("runs.fewer") : t("runs.moreOfDay", { count: rest })} />}
  </section>;
}

/**
 * What runs came to, by day: the one list of runs, for one automation, for several, and beside a task. `names` says
 * whose each row is where several stand together.
 */
export function RunResults({ read, names, empty, isActive, onOpen }: {
  read: ResultsRead; names?: ReadonlyMap<string, string>; empty: ReactNode;
  isActive?: (result: Result) => boolean; onOpen: (result: Result) => void;
}) {
  const { t } = useTranslation("automations");
  const list = useRef<HTMLDivElement>(null);
  useListMotion(list, [read.days], undefined, undefined, { keepsReading: true });
  if (!read.days) return read.error ? <ReadFailure size="region" what={t("runs.failed")} error={read.error} retry={() => void read.refetch()} /> : <PendingRegion pending shape="rows" />;
  if (!read.days.length) return empty;
  return <div ref={list} data-automation-results className="relative">
    {read.days.map(section => <DaySection key={section.from} section={section} row={(result, days) =>
      <ResultLine key={resultKey(result)} result={result} time={days ? null : formatClock(result.run.at)} name={names && (names.get(result.automationId) ?? result.automationId)}
        active={isActive?.(result)} onOpen={() => onOpen(result)} />} />)}
    {read.more && <Button variant="outline" data-results-earlier disabled={read.readingMore} className="mt-4 w-full" onClick={read.readMore}>{t("runs.earlier")}</Button>}
  </div>;
}

/** Narrows what is under it by what came of the runs. With `counts`, only what would show something else is offered. */
export function ResultFilters({ counts, value, onChange, height, track }: {
  counts?: Record<ResultFilter, number> | null; value: ResultFilter; onChange: (value: ResultFilter) => void; height?: "control";
  /** In a sunk track, where it stands right under tabs that say where you are. */
  track?: boolean;
}) {
  const { t, i18n } = useTranslation("automations");
  const offered = counts === undefined ? resultFilters : offeredFilters(counts, value);
  if (!offered.length) return null;
  return <Seg track={track} height={height} className={track ? "flex-nowrap [&>button]:flex-initial" : undefined} label={t("filter.stage.result")} value={value} onChange={onChange}
    items={offered.map(filter => [filter, t(`filter.result.${filter}`), counts?.[filter].toLocaleString(i18n.language)] as const)} />;
}

/** Where a result opens: the run it speaks of, whose page leads to the others that came to the same. */
export const resultView = ({ runs }: Result): AutomationView => runView(runs[0]![0]);
