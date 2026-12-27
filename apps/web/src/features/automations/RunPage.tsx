import { useEffect, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TONE, useTaskLook } from "@/components/ui/tone";
import { ApiError } from "@/data/client";
import { dayClockLabel } from "@/domain/day-clock";
import { formatCalendarDate, formatClock, formatWeekday, sameCalendarDay } from "@/domain/time";
import { followTask } from "@/features/coordinator/follow-task";
import { ReaderTitle } from "@/features/reader/ReaderTitle";
import { COLUMN } from "@/features/reader/reading-column";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { failureRecovery } from "./attention";
import { LIST_ROW, ROW_COVER } from "./AutomationMark";
import { useAutomationRunResults, useMadeTaskLook, useRunDetail, useRunStop } from "./data";
import { noteOpenedRun } from "./open";
import type { AutomationView } from "./place";
import { joinDays, localDay, type Result } from "./results";
import { RunChanges, RunFacts, RunReport } from "./RunParts";
import { ResultMark, resultTitle, useResultLook, useWorkingTime } from "./RunResults";
import type { Automation, Run, RunDetail } from "./shape";
import { nextText, reasonText } from "./words";

const SECTION_HEAD = "mt-5 mb-0 border-b border-line pb-1.5 text-xs font-semibold text-ink";

/** What stands over one run or the runs that share a row: the way back, its title, how it went and when. */
function PageHead({ automation, back, pager, title, state, children }: {
  automation: Automation; back?: { label: string; run: () => void }; pager?: ReactNode; title: string; state: ReactNode; children: ReactNode;
}) {
  return <div data-head-title data-run-page-head className={cn("mb-4 border-b border-line pb-3", COLUMN.title)}>
    {back ? <div className="-ms-2 flex min-h-(--control) items-center justify-between gap-2 pt-1">
      <Button variant="quiet" data-run-back className="min-w-0 text-muted" onClick={back.run}>
        <Icon name="left" className="size-4 flex-none" /><span className="truncate">{back.label}</span>
      </Button>
      {pager}
    </div> : <div className="h-3" />}
    <ReaderTitle id={automation.id} title={title} />
    <p className="m-0 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted tabular-nums">{state}{children}</p>
  </div>;
}

/** "12/27 (Sun)" */
function useDayWords() {
  const { t, i18n } = useTranslation("people");
  const now = useNow();
  return (at: number) => t("day.date", { date: formatCalendarDate(at, now, i18n.language), weekday: formatWeekday(at, i18n.language) });
}

function StateWords({ result }: { result: Pick<Result, "outcome" | "run" | "recoveredAt" | "usualMs"> }) {
  const { t } = useTranslation("automations");
  const look = useResultLook(result), working = useWorkingTime(result, look.working);
  return <>
    <span data-run-state={result.run.state} className={cn("inline-flex items-center gap-1 font-medium", TONE[look.tone])}><ResultMark look={look} />{look.word}{working && ` ${working.spent}`}</span>
    {working?.usual && <span>{t("runs.usually", { time: working.usual })}</span>}
  </>;
}

/** What to do about a failure nothing has worked since, or that it has been put right, or why it was left out. */
function RunNote({ automation, run, recoveredAt, onSettings }: { automation: Automation; run: Run; recoveredAt: string | null; onSettings: () => void }) {
  const { t, i18n } = useTranslation("automations"), { t: peopleT } = useTranslation("people");
  const now = useNow();
  const settings = <Button variant="ref" data-run-settings onClick={onSettings}>{t("runs.openSettings")}</Button>;
  if (run.state === "skipped") return <p className="m-0 mb-4 text-sm">{reasonText(t, run)} {settings}</p>;
  if (run.state !== "failed") return null;
  if (recoveredAt) return <p data-run-recovered className="m-0 mb-4 text-sm">{t("runs.recoveredNote", { time: dayClockLabel(Date.parse(recoveredAt), now, peopleT, i18n.language, Date.parse(run.at)) })}</p>;
  const [next] = automation.enabled ? automation.next : [];
  return <div data-run-failed className="mb-4 rounded-control border border-error/50 bg-error-wash px-3 py-2 text-sm">
    <p className="m-0">{t(failureRecovery(run).next)}</p>
    <p className="m-0 mt-1 flex flex-wrap gap-x-3">{next && <span>{t("runs.nextRun", { time: nextText(t, next, new Date(now), i18n.language) })}</span>}{settings}</p>
  </div>;
}

function MadeTask({ task, files }: { task: Run["tasks"][number]; files: readonly string[] }) {
  const own = useMadeTaskLook(task), look = useTaskLook(own ?? { state: "done", ball: null, rowFacts: null });
  return <li data-run-task={task.id} className={cn(LIST_ROW, "relative py-2")}>
    <div className="grid grid-cols-[var(--lead)_minmax(0,1fr)_auto] items-center gap-x-2 text-sm">
      {own ? <Icon name={look.tone === "working" ? "pending" : look.icon} className={cn("size-4", TONE[look.tone], look.tone === "working" && "motion-safe:animate-spin-slow")} /> : <span />}
      <button type="button" className={cn("min-w-0 cursor-pointer truncate text-start", ROW_COVER)} onClick={() => followTask(task.id)}><span dir="auto">{task.title || task.id}</span></button>
      <Icon name="right" className="size-3.5 text-muted" />
      <span className="col-start-2 flex min-w-0 items-center gap-3 text-xs text-muted tabular-nums">
        <span className="flex-none">{task.id}</span>
        {own && <span className={cn("flex-none", look.icon !== "done" && TONE[look.tone])}>{look.word}</span>}
        {files.map(file => <span key={file} className="flex min-w-0 items-center gap-1"><Icon name="file" className="size-3 flex-none" /><span dir="auto" className="truncate">{file}</span></span>)}
      </span>
    </div>
  </li>;
}

type PageProps = { automation: Automation; view: AutomationView; show: (view: AutomationView) => void; /** The way back to what it was opened over; none where a tab holds it alone. */ onBack?: () => void };

/** One run whole: what came of it first, then what is kept of how it went. */
export function RunPage({ automation, number, view, show, onBack }: PageProps & { number: number }) {
  const { t } = useTranslation("automations");
  const day = useDayWords(), stop = useRunStop();
  const { days } = useAutomationRunResults(automation.id);
  const { result, newer, older } = useMemo(() => {
    const results = days?.flatMap(each => each.results) ?? [];
    const holds = (each: Result, run: number | undefined) => each.runs.some(([own]) => own === run);
    // Among the runs of the row it was opened from, or else of all of them.
    const beside = (view.runs === undefined ? results : results.filter(each => holds(each, view.runs))).flatMap(each => each.runs).sort((a, b) => b[0] - a[0]);
    const index = beside.findIndex(([own]) => own === number);
    return { result: results.find(each => holds(each, number)), newer: index > 0 ? beside[index - 1]![0] : null, older: index < 0 ? null : beside[index + 1]?.[0] ?? null };
  }, [days, number, view.runs]);
  const read = useRunDetail(automation.id, number);
  const run: Run | RunDetail | undefined = read.data ?? (result?.run.number === number ? result.run : undefined);
  const at = run?.at;
  useEffect(() => at === undefined ? undefined : noteOpenedRun(automation.id, number, at), [automation.id, number, at]);
  const back = onBack && { label: t(view.runs === undefined ? "pane.log" : "runs.times"), run: onBack };
  if (!run) {
    const missing = read.error instanceof ApiError && read.error.code === "not_found";
    return <div data-run-page={number} className={COLUMN.body}>
      {back && <Button variant="quiet" data-run-back className="-ms-2 mt-1 mb-3 text-muted" onClick={back.run}><Icon name="left" className="size-4" />{back.label}</Button>}
      {missing ? <Message data-run-missing tone="empty" size="region" title={t("runTab.runMissing")} />
        : read.error ? <ReadFailure what={t("runs.detailFailed")} error={read.error} retry={() => read.refetch()} /> : <RegionSkeleton shape="text" />}
    </div>;
  }
  // A failure the results read so far do not hold: nothing asks for a look any more once a later run worked.
  const recoveredAt = result ? result.recoveredAt : run.state === "failed" && !automation.attention.some(item => item.kind === "failed") ? automation.lastRun?.at ?? null : null;
  const own = { run, recoveredAt, usualMs: result?.usualMs ?? null, received: result?.received ?? null, reported: result?.run.number === number ? result.reported : null,
    outcome: result?.outcome ?? (run.state === "waiting" || run.state === "running" ? "active" as const : run.state === "done" ? "result" as const : run.state) };
  const facts = (automation.live ?? automation.latest).facts;
  const step = (to: number | null, icon: "up" | "down", label: string) => <Button variant="quiet" size="icon" disabled={to === null} aria-label={label} title={label}
    data-run-step={icon} onClick={() => { if (to !== null) show({ ...view, run: to }); }}><Icon name={icon} className="size-4" /></Button>;
  return <div data-run-page={number}>
    <PageHead automation={automation} back={back} title={resultTitle(t, own)} state={<StateWords result={own} />}
      pager={<span className="flex flex-none">{step(newer, "up", t("runs.newer"))}{step(older, "down", t("runs.older"))}</span>}>
      <time dateTime={run.at}>{day(Date.parse(run.at))} {formatClock(run.at)}</time>
      {run.kind === "trial" && <span data-automation-trial>{t("origin.trial")}</span>}
      {run.folded && <span>{t("list.runs", { count: run.folded + 1 })}</span>}
      <Button variant="ref" data-run-automation onClick={() => show({ pane: "log" })}>{automation.name}</Button>
      {run.phase && run.phase !== "stopping" && <Button variant="outline" size="small" data-automation-run-stop disabled={stop.isPending}
        onClick={() => stop.mutate({ automation: automation.id, run })}>{t("runs.stop")}</Button>}
    </PageHead>
    <div className={COLUMN.body}>
      <RunNote automation={automation} run={run} recoveredAt={recoveredAt} onSettings={() => show({ pane: "about" })} />
      {read.data?.report && <div className="text-base"><RunReport text={read.data.report} onFollow={followTask} /></div>}
      {run.tasks.length > 0 && <section>
        <h3 className={cn(SECTION_HEAD, "first:mt-0")}>{t("runs.tasks")}</h3>
        <ul className="isolate m-0 list-none p-0">{run.tasks.map((task, index) => <MadeTask key={task.id} task={task} files={index === 0 && result?.run.number === number ? result.deliverables : []} />)}</ul>
        <RunChanges automation={automation.id} run={number} onShow={() => show({ pane: "changes", run: number })} />
      </section>}
      <h3 className={cn(SECTION_HEAD, "mb-3")}>{t("runs.record")}</h3>
      {read.data ? <RunFacts run={read.data} facts={facts} />
        : read.error ? <ReadFailure what={t("runs.detailFailed")} error={read.error} retry={() => read.refetch()} /> : <RegionSkeleton shape="text" />}
    </div>
  </div>;
}

/** The runs behind one row, as a timetable: a line an hour, each run by its minute; over several days, a line a day. */
function RunTimes({ automation, result, onBack, onSettings, onOpen }: { automation: Automation; result: Result; onBack: () => void; onSettings: () => void; onOpen: (run: number) => void }) {
  const { t } = useTranslation("automations");
  const day = useDayWords();
  const { run, runs, count, recoveredAt } = result;
  const newest = Date.parse(runs[0]![1]), oldest = Date.parse(runs.at(-1)![1]), several = !sameCalendarDay(newest, oldest);
  const lines = useMemo(() => {
    const groups = new Map<string, { at: number; runs: [number, string][] }>();
    for (const each of runs) {
      const at = Date.parse(each[1]), key = `${localDay(at)} ${new Date(at).getHours()}`;
      const line = groups.get(key);
      if (line) line.runs.unshift(each); else groups.set(key, { at, runs: [each] });
    }
    return [...groups.values()];
  }, [runs]);
  return <div data-run-times={run.number}>
    <PageHead automation={automation} back={{ label: t("pane.log"), run: onBack }} title={resultTitle(t, result)} state={<StateWords result={result} />}>
      <span>{several ? t("runs.range", { from: day(oldest), to: day(newest) }) : `${day(newest)} ${t("runs.range", { from: formatClock(runs.at(-1)![1]), to: formatClock(runs[0]![1]) })}`}</span>
      <span>{t("list.runs", { count })}</span>
    </PageHead>
    <div className={COLUMN.body}>
      <RunNote automation={automation} run={run} recoveredAt={recoveredAt} onSettings={onSettings} />
      <div role="group" aria-label={t("runs.times")} className="tabular-nums">
        {lines.map(({ at, runs: own }, index) => {
          const first = several && (index === 0 || !sameCalendarDay(lines[index - 1]!.at, at));
          return <div key={own[0]![0]}>
            {first && <h3 className={cn(SECTION_HEAD, index === 0 && "mt-0")}>{day(at)}</h3>}
            <div className="flex gap-2 border-b border-line py-0.5">
              <span className="flex h-8 w-11 flex-none items-center text-xs text-muted narrow:h-11">{t("runs.hour", { hour: new Date(at).getHours() })}</span>
              <span className="flex min-w-0 flex-wrap">{own.map(([number, time]) => <button key={number} type="button" data-run-time={number} aria-label={formatClock(time)}
                onClick={() => onOpen(number)} className="h-8 min-w-9 cursor-pointer rounded-control text-sm hover:bg-hover active:bg-press narrow:h-11 narrow:min-w-11">
                {String(new Date(time).getMinutes()).padStart(2, "0")}</button>)}</span>
            </div>
          </div>;
        })}
      </div>
    </div>
  </div>;
}

/** The page over the results: the runs that share a row, by their times, or one run. */
export function RunPages({ automation, view, show, onBack }: { automation: Automation; view: AutomationView; show: (view: AutomationView) => void; onBack: () => void }) {
  const { days, error } = useAutomationRunResults(automation.id);
  const { runs, run } = view;
  if (run !== undefined || runs === undefined) return <RunPage key={`${view.runs}`} automation={automation} number={run!} view={view} show={show} onBack={onBack} />;
  const result = days && joinDays(days, localDay(Date.now())).flatMap(day => day.results).find(each => each.runs.some(([number]) => number === runs));
  if (!result && !days && !error) return <div className={COLUMN.body}><RegionSkeleton shape="text" /></div>;
  // The runs of a row further back than what is read: the run it is named by still opens.
  if (!result || result.runs.length === 1) return <RunPage automation={automation} number={runs} view={{ pane: "log" }} show={show} onBack={onBack} />;
  return <RunTimes automation={automation} result={result} onBack={onBack} onSettings={() => show({ pane: "about" })} onOpen={number => show({ pane: "log", runs, run: number })} />;
}
