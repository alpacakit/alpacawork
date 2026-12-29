import { useEffect, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { LIST_ROW, ROW_COVER } from "@/components/ui/list-row";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TONE, useTaskLook } from "@/components/ui/tone";
import { dayClockLabel } from "@/domain/day-clock";
import { formatCalendarDate, formatClock, formatWeekday, sameCalendarDay } from "@/domain/time";
import { followTask } from "@/features/coordinator/follow-task";
import { ReaderTitle } from "@/features/reader/ReaderTitle";
import { COLUMN } from "@/features/reader/reading-column";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { failureRecovery } from "./attention";
import { AutomationChanges } from "./AutomationChanges";
import { useMadeTaskLook, useRunDetail, useRunRow, useRunStop } from "./data";
import { noteOpenedRun } from "./open";
import type { AutomationView } from "./place";
import { localDay, type Result } from "./results";
import { RunChanges, RunFacts, RunReport } from "./RunParts";
import { ResultMark, resultTitle, runsText, useResultLook, useWorkingTime } from "./RunResults";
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

function StateWords({ result }: { result: Pick<Result, "outcome" | "run" | "followed" | "usualMs"> }) {
  const { t } = useTranslation("automations");
  const look = useResultLook(result), working = useWorkingTime(result, look.working);
  return <>
    <span data-run-state={result.run.state} className={cn("inline-flex items-center gap-1 font-medium", TONE[look.tone])}><ResultMark look={look} />{look.word}{working && ` ${working.spent}`}</span>
    {working?.usual && <span>{t("runs.usually", { time: working.usual })}</span>}
  </>;
}

/** What to do about a failure nothing has worked since, or that it has been put right, or why it was left out. */
function RunNote({ automation, run, onSettings }: { automation: Automation; run: Run; onSettings: () => void }) {
  const { t, i18n } = useTranslation("automations"), { t: peopleT } = useTranslation("people");
  const now = useNow();
  const settings = <Button variant="ref" data-run-settings onClick={onSettings}>{t("runs.openSettings")}</Button>;
  const facts = (automation.live ?? automation.latest).facts;
  // Nothing was held up by it: whoever waits for the words has them.
  const passedOn = run.kind !== "trial" && facts.when.on.some(({ before }) => before) && <p data-run-passed-on className="m-0">{t("runs.passedOn")}</p>;
  if (run.state === "skipped") return <div className="mb-4 text-sm"><p className="m-0">{run.reasonKind === "value_total_timeout" ? t("runs.valueTotalLimits") : reasonText(t, run)} {settings}</p>{passedOn}</div>;
  // Its result stands whatever became of the work it left running.
  if (run.state === "done" && (run.phase === "background" || run.reasonKind)) return <p data-run-background className="m-0 mb-4 text-sm">{run.phase === "background" ? t("runs.background") : reasonText(t, run)}</p>;
  if (run.state === "stopped" && passedOn) return <div className="mb-4 text-sm">{passedOn}</div>;
  if (run.state !== "failed") return null;
  const { recoveredAt } = run;
  if (recoveredAt) return <div data-run-recovered className="mb-4 text-sm">{passedOn}<p className="m-0">{t("runs.recoveredNote", { time: dayClockLabel(Date.parse(recoveredAt), now, peopleT, i18n.language, Date.parse(run.at)) })}</p></div>;
  const [next] = automation.enabled ? automation.next : [];
  return <div data-run-failed className="mb-4 rounded-control border border-error-line bg-error-wash px-3 py-2 text-sm">
    {passedOn}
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

type PageProps = { automation: Automation; /** The row the run stands in. */ row: Result; view: AutomationView; show: (view: AutomationView) => void; /** The way back to what it was opened over; none where a tab holds it alone. */ onBack?: () => void };

const WAITING = <div className={COLUMN.body}><RegionSkeleton shape="text" /></div>;

/** One run whole: what came of it first, then what is kept of how it went. */
function RunPage({ automation, row, number, view, show, onBack }: PageProps & { number: number }) {
  const { t } = useTranslation("automations");
  const day = useDayWords(), stop = useRunStop();
  const read = useRunDetail(automation.id, number);
  // A row says of its newest run what came of it since; the runs under it came to the same without any of that.
  const newest = row.run.number === number;
  const run: Run | RunDetail | undefined = read.data ?? (newest ? row.run : undefined), at = run?.at;
  useEffect(() => at === undefined ? undefined : noteOpenedRun(automation.id, number, at), [automation.id, number, at]);
  if (!run) return read.error ? <div className={COLUMN.body}><ReadFailure size="pane" what={t("runs.detailFailed")} error={read.error} retry={() => read.refetch()} /></div> : WAITING;
  const own: Result = newest && row.runs.length === 1 ? { ...row, run } : { ...row, run, received: null, ...!newest && { followed: [], reported: null, deliverables: [], usualMs: null } };
  const beside = view.runs === undefined ? [] : row.runs.map(([each]) => each), index = beside.indexOf(number);
  const facts = (automation.live ?? automation.latest).facts;
  if (view.runChanges) return <div data-run-changes-page={number}>
    <PageHead automation={automation} back={onBack && { label: resultTitle(t, own), run: onBack }} title={t("changes.run", { number })} state={null}>
      <time dateTime={run.at}>{day(Date.parse(run.at))} {formatClock(run.at)}</time>
      <Button variant="ref" data-run-automation onClick={() => show({ pane: "log" })}>{automation.name}</Button>
    </PageHead>
    <div className={COLUMN.body}><AutomationChanges automation={automation.id} scope={{ madeBy: automation.id, madeByRun: number }} empty={t("changes.emptyRun")} /></div>
  </div>;
  const step = (to: number | undefined, icon: "up" | "down", label: string) => <Button variant="quiet" size="icon" disabled={to === undefined} aria-label={label} title={label}
    data-run-step={icon} onClick={() => { if (to !== undefined) show({ ...view, run: to }); }}><Icon name={icon} className="size-4" /></Button>;
  return <div data-run-page={number}>
    <PageHead automation={automation} back={onBack && { label: t(view.runs === undefined ? "pane.log" : "runs.times"), run: onBack }} title={resultTitle(t, own)} state={<StateWords result={own} />}
      pager={beside.length > 1 && <span className="flex flex-none">{step(beside[index - 1], "up", t("runs.newer"))}{step(beside[index + 1], "down", t("runs.older"))}</span>}>
      <time dateTime={run.at}>{day(Date.parse(run.at))} {formatClock(run.at)}</time>
      {run.kind === "trial" && <span data-automation-trial>{t("origin.trial")}</span>}
      {run.folded && <span>{t(run.event.kind === "signal" && !run.event.manual ? "runs.received" : "list.runs", { count: run.folded + 1 })}</span>}
      <Button variant="ref" data-run-automation onClick={() => show({ pane: "log" })}>{automation.name}</Button>
      {run.phase && run.phase !== "stopping" && <Button variant="outline" size="small" data-automation-run-stop disabled={stop.isPending}
        onClick={() => stop.mutate({ automation: automation.id, run })}>{t("runs.stop")}</Button>}
    </PageHead>
    <div className={COLUMN.body}>
      <RunNote automation={automation} run={run} onSettings={() => show({ pane: "about" })} />
      {read.data?.report && <div className="text-base"><RunReport text={read.data.report} onFollow={followTask} /></div>}
      {run.tasks.length > 0 && <section>
        <h3 className={cn(SECTION_HEAD, "first:mt-0")}>{t("runs.tasks")}</h3>
        <ul className="isolate m-0 list-none p-0">{run.tasks.map((task, index) => <MadeTask key={task.id} task={task} files={index === 0 ? own.deliverables : []} />)}</ul>
        <RunChanges automation={automation.id} run={number} onShow={() => show({ ...view, run: number, runChanges: true })} />
      </section>}
      <h3 className={cn(SECTION_HEAD, "mb-3")}>{t("runs.record")}</h3>
      {read.data ? <RunFacts run={read.data} facts={facts} />
        : read.error ? <ReadFailure what={t("runs.detailFailed")} error={read.error} retry={() => read.refetch()} /> : <RegionSkeleton shape="text" />}
    </div>
  </div>;
}

/** The runs behind one row, as a timetable: a line an hour, each run by its minute; over several days, a line a day. */
function RunTimes({ automation, result, onBack, onSettings, onOpen }: { automation: Automation; result: Result; onBack?: () => void; onSettings: () => void; onOpen: (run: number) => void }) {
  const { t } = useTranslation("automations");
  const day = useDayWords();
  const { run, runs } = result;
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
    <PageHead automation={automation} back={onBack && { label: t("pane.log"), run: onBack }} title={resultTitle(t, result)} state={<StateWords result={result} />}>
      <span>{several ? t("runs.range", { from: day(oldest), to: day(newest) }) : `${day(newest)} ${t("runs.range", { from: formatClock(runs.at(-1)![1]), to: formatClock(runs[0]![1]) })}`}</span>
      <span>{runsText(t, result)}</span>
    </PageHead>
    <div className={COLUMN.body}>
      <RunNote automation={automation} run={run} onSettings={onSettings} />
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
export function RunPages({ automation, view, show, onBack }: Omit<PageProps, "row">) {
  const { t } = useTranslation("automations");
  const { runs, run } = view, { data: row, error, refetch } = useRunRow(automation.id, runs ?? run!);
  if (!row) return row === undefined && !error ? WAITING : <div className={COLUMN.body}>
    {onBack && <Button variant="quiet" data-run-back className="-ms-2 mt-1 mb-3 text-muted" onClick={onBack}><Icon name="left" className="size-4" />{t("pane.log")}</Button>}
    {error ? <ReadFailure size="pane" what={t("runs.detailFailed")} error={error} retry={() => refetch()} />
      : <Message data-run-missing tone="empty" size="region" title={t("runTab.runMissing")} />}
  </div>;
  if (run === undefined && row.runs.length > 1) return <RunTimes automation={automation} result={row} onBack={onBack} onSettings={() => show({ pane: "about" })} onOpen={number => show({ pane: "log", runs, run: number })} />;
  return <RunPage automation={automation} row={row} number={run ?? runs!} view={run === undefined ? { pane: "log" } : view} show={show} onBack={onBack} />;
}
