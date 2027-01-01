import { useEffect, useMemo, type ReactNode } from "react";
import { totalTokenCounters } from "@alpacawork/contract";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureBody, DisclosureRow } from "@/components/ui/disclosure";
import { useHeadScoped } from "@/components/ui/head-action";
import { HeadLine } from "@/components/ui/head-line";
import { Icon } from "@/components/ui/icon";
import { LIST_GROUND, LIST_ROW, ROW_COVER } from "@/components/ui/list-row";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { HeldWords, RegionSkeleton } from "@/components/ui/skeleton";
import { TONE, useTaskLook } from "@/components/ui/tone";
import { useReaderTask, useTask, useTaskIndexFor } from "@/data/queries";
import { awaitedReasons } from "@/domain/awaited-reason";
import { dayClockLabel } from "@/domain/day-clock";
import { formatCalendarDate, formatClock, formatWeekday, sameCalendarDay } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { subtreeTokens } from "@/domain/usage";
import { deliverableAddress } from "@/domain/viewer-target";
import { followTask } from "@/features/coordinator/follow-task";
import { useReadToEnd } from "@/features/change-history/data";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { openAsTab } from "@/features/inbox/state";
import { ReaderTitle } from "@/features/reader/ReaderTitle";
import { ReportBody } from "@/features/reader/ReportBody";
import { COLUMN } from "@/features/reader/reading-column";
import { useRevealUnfolding } from "@/features/reader/reading-position";
import { useKeptReading } from "@/features/reader/viewer/reading";
import { AwaitedBadge } from "@/features/tree/RowStatus";
import { navigate } from "@/lib/history";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { useNarrow } from "@/state/view-store";
import { failureRecovery } from "./attention";
import { ChangeLines, countOf, useChangeLines } from "./ChangeLines";
import { useMadeTaskLook, useRunDetail, useRunRow, useRunStop, useRunWork, useUpcoming, type RunWork } from "./data";
import { noteOpenedRun } from "./open";
import { PassPart } from "./PassPart";
import { runView, type AutomationView } from "./place";
import { localDay, type Result } from "./results";
import { Fact, RunFacts, RunReport, SectionHead } from "./RunParts";
import { NO_TASK, ResultMark, resultTitle, useResultLook, useWorkingTime } from "./RunResults";
import type { Automation, Run, RunDetail } from "./shape";
import { nextText, reasonText, statsDurationText } from "./words";

type Task = Run["tasks"][number];

/** Under the head of a part that is pressed: the line its other heads have, clear of the ground a press lights. */
const HEAD_RULE = "border-b border-line";

/** A part of the page that waits folded under its name. */
function Folded({ name, note, open, onOpen, children, ...marks }: { name: string; note?: string; open: boolean; onOpen: (open: boolean) => void; children: ReactNode } & Record<`data-${string}`, string | undefined>) {
  const { row, ask } = useRevealUnfolding<HTMLDivElement>(open);
  return <section className="mt-6" {...marks}>
    <div ref={row} className={HEAD_RULE}><DisclosureRow open={open} onClick={() => { ask(); onOpen(!open); }} className="hang row-lit min-h-9 text-xs font-semibold text-ink narrow:min-h-11">
      <span>{name}{note && <span className="ms-2 font-normal text-muted tabular-nums">{note}</span>}</span></DisclosureRow></div>
    <DisclosureBody open={open} release>{children}</DisclosureBody>
  </section>;
}

type PageProps = { automation: Automation; number: number; show: (view: AutomationView) => void; onResults: () => void };

type LineProps = Pick<PageProps, "number" | "onResults"> & { /** Not there until it is read. */ automation?: Pick<Automation, "name"> | null };

/** The line over one run: whose it is, which leads to all its results, and which run, then what is known of it. */
function RunLine({ automation, number, onResults, children }: LineProps & { children?: ReactNode }) {
  const { t } = useTranslation("automations");
  // A panel's own heading says which run it is.
  const numbered = !useHeadScoped();
  return <HeadLine className="pt-3 pb-1.5"><p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted tabular-nums">
    {/* A long name is cut before anything after it goes to the next line. */}
    {automation ? <Button variant="ref" data-run-automation className="min-w-0 max-w-max flex-[1_1_--spacing(16)]" title={automation.name} onClick={onResults}><span dir="auto" className="block truncate">{automation.name}</span></Button>
      : <HeldWords words={t("runs.title")} shown />}
    {numbered && <span data-run-number className="font-semibold text-ink">{t("runs.number", { number })}</span>}
    {children}
  </p></HeadLine>;
}

/** In place of a run that cannot be shown: its line, so there is still a way to all the results, over what to say. */
function NoRun({ children, ...props }: PageProps & { children: ReactNode }) {
  return <div className={COLUMN.body}><RunLine {...props} />{children}</div>;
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
  const next = useUpcoming(automation, automation.enabled && run.state === "failed" && !run.recoveredAt);
  const settings = <Button variant="ref" data-run-settings onClick={onSettings}>{t("runs.openSettings")}</Button>;
  const facts = (automation.live ?? automation.latest).facts;
  // Nothing was held up by it: whoever waits for the words has them.
  const passedOn = run.kind !== "trial" && facts.when.on.some(({ before }) => before) && <p data-run-passed-on className="m-0">{t("runs.passedOn")}</p>;
  if (run.state === "skipped") return <div className="mb-4 text-sm"><p className="m-0">{run.reasonKind === "value_total_timeout" ? t("runs.valueTotalLimits") : reasonText(t, run)} {settings}</p>{passedOn}</div>;
  // Its result stands whatever became of the work it left running; that it still goes on, its state says.
  if (run.state === "done") return run.phase !== "background" && run.reasonKind ? <p data-run-background className="m-0 mb-4 text-sm">{reasonText(t, run)}</p> : null;
  if (run.state === "stopped" && passedOn) return <div className="mb-4 text-sm">{passedOn}</div>;
  if (run.state !== "failed") return null;
  const { recoveredAt } = run;
  if (recoveredAt) return <div data-run-recovered className="mb-4 text-sm">{passedOn}<p className="m-0">{t("runs.recoveredNote", { time: dayClockLabel(Date.parse(recoveredAt), now, peopleT, i18n.language, Date.parse(run.at)) })}</p></div>;
  return <div data-run-failed className="mb-4 rounded-control border border-error-line bg-error-wash px-3 py-2 text-sm">
    {passedOn}
    <p className="m-0">{t(failureRecovery(run).next)}</p>
    <p className="m-0 mt-1 flex flex-wrap gap-x-3">{automation.enabled && next && <span>{t("runs.nextRun", { time: nextText(t, next, new Date(now), i18n.language) })}</span>}{settings}</p>
  </div>;
}

/** What waits on the reader, right under the title: a task the run made asks them, is up for their review, or has one under it that waits. */
function TurnBand({ tasks }: { tasks: readonly Task[] }) {
  return <div className="mb-5 divide-y divide-history-turn-wait-line rounded-control border border-history-turn-wait-line bg-history-turn-wait text-sm empty:hidden">
    {tasks.map(task => <TaskTurn key={task.id} task={task} />)}</div>;
}
function TaskTurn({ task }: { task: Task }) {
  const { t } = useTranslation("automations");
  const live = useTask(task.id), look = useTaskLook(live ?? NO_TASK), beside = useBeside(task.id);
  const index = useTaskIndexFor(task.id), below = useMemo(() => awaitedReasons(task.id, index), [task.id, index]);
  const turn = look.tone === "turn";
  // Beside the task itself, what it waits for already stands there.
  if (beside || !live || !turn && (!below || look.icon === "done")) return null;
  const review = live.rowFacts.kind?.kind === "review", to = turn ? task.id : below!.tasks[0]!.task.id;
  return <div data-run-turn={task.id} className="flex items-center justify-between gap-3 px-3 py-2">
    {turn ? <span className="min-w-0 font-medium">{t(review ? "runs.reviewNote" : "runs.asksNote")}</span>
      : <span className="flex min-w-0 items-baseline gap-2"><span className="font-medium">{t("runs.belowNote")}</span><AwaitedBadge task={live} /></span>}
    <Button size="small" variant={turn ? undefined : "outline"} className="flex-none" data-run-answer onClick={() => followTask(to)}>
      {t(!turn ? "runs.openTask" : review ? "runs.review" : "runs.answer", { task: to })}</Button>
  </div>;
}

/** Whether the task itself stands beside this page, with the same words in its history. */
function useBeside(id: string) {
  const narrow = useNarrow(), { value } = useVisibleTaskTab(id, ref => ref.kind === "history" ? true : undefined);
  return !narrow && !!value;
}

const SAID_AS = { question: "runs.asksOf", result: "runs.reportOf", progress: "runs.soFarOf" } as const;
/** The words of a task the run handed its work to, under a row that opens the task, unless the band over them does. Beside the task itself they wait folded. */
function TaskWords({ task, work, title }: { task: Task; /** The page's title, not said again. */ title: string; work: readonly RunWork[] | undefined }) {
  const { t } = useTranslation("automations");
  const { id } = task, said = work?.find(each => each.id === id)?.words, beside = useBeside(id);
  const own = useMadeTaskLook(task), look = useTaskLook(own ?? NO_TASK);
  const [open, setOpen] = useKeptReading(`report:${id}`, false);
  const heading = t(said ? SAID_AS[said.as] : "runs.workOf", { task: id });
  const body = said && <>
    {said.title !== title && <p className="m-0 mb-3 text-sm font-medium" dir="auto">{said.title}</p>}
    {said.text && <div className="text-base"><ReportBody text={said.text} sourceTaskId={id} sourceTitle={task.title} onFollow={followTask} /></div>}</>;
  if (beside) return <Folded data-run-report={id} name={heading} note={t("runs.sameBeside", { task: id })} open={open} onOpen={setOpen}><div className="pt-3 pb-1">{body}</div></Folded>;
  const words = <><span className="flex-none font-semibold text-ink">{heading}</span><span dir="auto" className="min-w-0 truncate font-normal text-muted">{task.title}</span></>;
  const inBand = look.tone === "turn", line = "flex min-w-0 items-baseline gap-2 text-start";
  return <section data-run-report={id} className="mt-6">
    <div className={HEAD_RULE}><h3 data-run-task={id} className={cn(!inBand && LIST_GROUND, "relative m-0 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 py-2 text-xs")}>
      {own ? <Icon name={look.tone === "working" ? "underway" : look.icon} className={cn("size-4", TONE[look.tone])} /> : <span />}
      {inBand ? <span className={line}>{words}</span> : <><button type="button" className={cn(line, "cursor-pointer", ROW_COVER)} onClick={() => followTask(id)}>{words}</button>
        <Icon name="right" className="size-3.5 text-muted" /></>}
    </h3></div>
    <div className="pt-3">{body}</div>
  </section>;
}

/** What the tasks of the run changed, a line each. `unsettled`: more may still come. */
function Changed({ automation, changes: { lines, list }, tasks, unsettled }: { automation: string; changes: ReturnType<typeof useChangeLines>; tasks: readonly Task[]; unsettled: boolean }) {
  const { t } = useTranslation("automations");
  return <section data-run-changed>
    {/* A count stands for all of them, so it waits for the last page. */}
    <SectionHead first count={list.hasNextPage ? undefined : lines && countOf(lines)}>{t("runs.changed")}</SectionHead>
    {!lines || list.isError ? <ReadFailure what={t("changes:list.failed")} error={list.error} retry={() => void list.refetch()} />
      : lines.length ? <ChangeLines lines={lines} automation={automation} task={tasks.length === 1 ? tasks[0]!.id : undefined} />
      : <p className="m-0 mt-2 text-sm text-muted">{t(unsettled ? "runs.changedNotYet" : "runs.changedNone")}</p>}
  </section>;
}

/** What the tasks of a run changed, read to the end, and what they say and made. `on`: it has any. */
function useWorked(automation: string, run: number, on: boolean) {
  const changes = useChangeLines(automation, { madeBy: automation, madeByRun: run }, on), work = useRunWork(automation, run, on);
  useReadToEnd(changes.list, on);
  return { changes, work };
}

/** What came of the work a run handed on: it stands here once all of it is read, so nothing under a part moves as another comes in. */
function Worked({ automation, worked: { changes, work }, tasks, unsettled, title, report, after }: { automation: string; worked: ReturnType<typeof useWorked>; tasks: readonly Task[]; unsettled: boolean; title: string; /** The words the run itself gave back. */ report: ReactNode; /** What stands under it all. */ after: ReactNode }) {
  const { t } = useTranslation("automations");
  if (work.isPending || !changes.lines && !changes.list.isError) return <RegionSkeleton shape="runParts" />;
  const read = work.data?.tasks;
  return <>
    <Changed automation={automation} changes={changes} tasks={tasks} unsettled={unsettled} />
    {read && <Made work={read} />}
    {report}
    {read ? tasks.map(task => <TaskWords key={task.id} task={task} work={read} title={title} />)
      : <div className="mt-6"><ReadFailure what={t("runs.detailFailed")} error={work.error} retry={() => work.refetch()} /></div>}
    {after}
  </>;
}

/** What the tasks of the run made to be read. */
function Made({ work }: { work: readonly RunWork[] }) {
  const { t } = useTranslation("automations");
  const made = work.flatMap(task => task.made);
  if (!made.length) return null;
  return <section data-run-made>
    <SectionHead count={made.length}>{t("runs.made")}</SectionHead>
    <ul className="isolate m-0 list-none p-0">{made.map(({ id, name, versioned }) => <li key={id} className={cn(LIST_ROW, "relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 py-2 text-sm")}>
      <span className="lead h-lh text-soft"><Icon name="file" className="size-3.5" /></span>
      <button type="button" className={cn("min-w-0 cursor-pointer truncate text-start", ROW_COVER)} onClick={() => openAsTab(deliverableAddress(id))}><span dir="auto">{name}</span>
        {!versioned && <span className="ms-2 text-xs text-soft">{t("reader:deliverable.noVersion")}</span>}</button>
      <Icon name="right" className="size-3.5 text-muted" />
    </li>)}</ul>
  </section>;
}

/** What the work took that the run handed on: far more than the run itself. */
function TaskSpent({ id }: { id: string }) {
  const { t } = useTranslation("automations"), { t: treeT } = useTranslation("tree"), task = useReaderTask(id);
  const ms = (task?.usage?.runMs ?? 0) + (task?.usageBelow?.runMs ?? 0), { tokens } = subtreeTokens(task?.usage, task?.usageBelow);
  return ms ? <Fact name={t("runs.workOf", { task: id })}>{statsDurationText(ms, t, treeT)}{tokens && <span className="text-muted">{t("join")}{t("stats.tokenCount", { tokens: tokenText(totalTokenCounters(tokens)) })}</span>}</Fact> : null;
}

/** The runs that came to the same as this one, as a timetable: a line an hour, each run by its minute; over several days, a heading a day. */
function RunTimes({ runs, open, onOpen }: { runs: Result["runs"]; open: number; onOpen: (run: number) => void }) {
  const { t } = useTranslation("automations");
  const day = useDayWords();
  const several = !sameCalendarDay(Date.parse(runs[0]![1]), Date.parse(runs.at(-1)![1]));
  const lines = useMemo(() => {
    const groups = new Map<string, { at: number; runs: [number, string][] }>();
    for (const each of runs) {
      const at = Date.parse(each[1]), key = `${localDay(at)} ${new Date(at).getHours()}`;
      const line = groups.get(key);
      if (line) line.runs.unshift(each); else groups.set(key, { at, runs: [each] });
    }
    return [...groups.values()];
  }, [runs]);
  return <div className="pb-1 tabular-nums">
    {lines.map(({ at, runs: own }, index) => <div key={own[0]![0]}>
      {several && (index === 0 || !sameCalendarDay(lines[index - 1]!.at, at)) && <SectionHead className="mt-4">{day(at)}</SectionHead>}
      <div className="flex gap-2 border-b border-line py-0.5">
        <span className="flex h-8 w-11 flex-none items-center text-xs text-muted narrow:h-11">{t("runs.hour", { hour: new Date(at).getHours() })}</span>
        <span className="flex min-w-0 flex-wrap">{own.map(([number, time]) => <button key={number} type="button" data-run-time={number} aria-label={formatClock(time)} aria-current={number === open || undefined}
          onClick={() => onOpen(number)} className="h-8 min-w-9 cursor-pointer rounded-control text-sm hover:bg-hover active:bg-press aria-[current]:bg-tint aria-[current]:font-semibold narrow:h-11 narrow:min-w-11">
          {String(new Date(time).getMinutes()).padStart(2, "0")}</button>)}</span>
      </div>
    </div>)}
  </div>;
}

/** The band over a run's page: its line and its title, to the pane's edges. */
const HEAD_BAND = cn("mb-4 border-b border-line pb-3", COLUMN.title);

/** A run's page while it is read, laid out as it will stand, with what is known of it already. */
export function RunWaiting({ automation, number, onResults }: LineProps) {
  return <div data-run-waiting>
    <div className={HEAD_BAND}><RunLine automation={automation} number={number} onResults={onResults} /><RegionSkeleton shape="runTitle" /></div>
    <div className={COLUMN.body}><RegionSkeleton shape="runParts" /></div>
  </div>;
}

/**
 * One run whole, on one page: what came of it and what it waits for, what it changed and made, and its report. How it
 * went, and the runs that came to the same, are folded under them. `row`: the row the run stands in.
 */
function RunPage({ row, ...props }: PageProps & { row: Result }) {
  const { automation, number, show } = props;
  const { t } = useTranslation("automations");
  const day = useDayWords(), stop = useRunStop();
  const read = useRunDetail(automation.id, number), detail = read.data;
  // A row says of its newest run what came of it since; the runs under it came to the same without any of that.
  const newest = row.run.number === number;
  const run: Run | RunDetail | undefined = detail ?? (newest && read.error ? row.run : undefined), at = run?.at;
  // Read beside the run, by what its row says of it, so the page waits once for both.
  const worked = useWorked(automation.id, number, (run ?? row.run).tasks.length > 0);
  const [recordPressed, setRecord] = useKeptReading<boolean | undefined>("record", undefined), [times, setTimes] = useKeptReading("times", false);
  useEffect(() => at === undefined ? undefined : noteOpenedRun(automation.id, number, at), [automation.id, number, at]);
  const own: Result = { ...row, run: run ?? row.run, ...!(newest && row.runs.length === 1) && { received: null }, ...!newest && { followed: [], reported: null, usualMs: null } };
  const look = useResultLook(own);
  if (!run) return read.error ? <NoRun {...props}><ReadFailure size="pane" what={t("runs.detailFailed")} error={read.error} retry={() => read.refetch()} /></NoRun> : <RunWaiting {...props} />;
  // With nothing else to read, how it went is what there is.
  const title = resultTitle(t, own), bare = !!detail && detail.received === undefined && !detail.report && !detail.tasks.length, { triggerTask, tasks } = run;
  const report = detail?.report && <section data-run-report=""><SectionHead first={!tasks.length} className="mb-3">{t("runs.ownReport")}</SectionHead><div className="text-base"><RunReport text={detail.report} onFollow={followTask} /></div></section>;
  const folded = <>
    {row.runs.length > 1 && <Folded data-run-times="" name={t("runs.alike")} note={t("list.runs", { count: row.runs.length })} open={times} onOpen={setTimes}>
      <RunTimes runs={row.runs} open={number} onOpen={to => navigate(() => show(runView(to)), { write: "over" })} /></Folded>}
    <Folded data-run-record="" name={t("runs.record")} open={recordPressed ?? (bare || run.state === "failed")} onOpen={setRecord}>
      <div className="pt-3 pb-1">{detail ? <RunFacts run={detail} facts={(automation.live ?? automation.latest).facts}>{tasks.map(({ id }) => <TaskSpent key={id} id={id} />)}</RunFacts>
        : <ReadFailure what={t("runs.detailFailed")} error={read.error} retry={() => read.refetch()} />}</div>
    </Folded>
  </>;
  return <div data-run-page={number}>
    <div data-head-title data-run-page-head className={HEAD_BAND}>
      <RunLine {...props}>
        <time dateTime={run.at}>{day(Date.parse(run.at))} {formatClock(run.at)}</time>
        <span data-automation-trial={run.kind === "trial" || undefined}>{t(run.kind === "trial" ? "runs.trialRun" : run.event.manual ? "runs.manual" : `filter.trigger.${run.event.kind}`)}</span>
        {triggerTask && <Button variant="ref" data-run-from onClick={() => followTask(triggerTask)}>{t("runs.from", { task: triggerTask })}</Button>}
        <StateWords result={own} />
        {run.folded && <span>{t(run.event.kind === "signal" && !run.event.manual ? "runs.received" : "list.runs", { count: run.folded + 1 })}</span>}
        {run.phase && run.phase !== "stopping" && <Button variant="outline" size="small" data-automation-run-stop disabled={stop.isPending}
          onClick={() => stop.mutate({ automation: automation.id, run })}>{t("runs.stop")}</Button>}
      </RunLine>
      <ReaderTitle id={automation.id} title={title} />
    </div>
    <div className={COLUMN.body}>
      <RunNote automation={automation} run={run} onSettings={() => show({ pane: "about" })} />
      <TurnBand tasks={tasks} />
      {detail && <PassPart run={detail} />}
      {tasks.length ? <Worked automation={automation.id} worked={worked} tasks={tasks} unsettled={!look.over} title={title} report={report} after={folded} /> : <>{report}{folded}</>}
    </div>
  </div>;
}

/** The page of one run, over the results. */
export function RunPages(props: PageProps) {
  const { automation, number } = props;
  const { t } = useTranslation("automations");
  const { data: row, error, refetch } = useRunRow(automation.id, number);
  if (row) return <RunPage key={number} {...props} row={row} />;
  if (row === undefined && !error) return <RunWaiting {...props} />;
  return <NoRun {...props}>
    {error ? <ReadFailure size="pane" what={t("runs.detailFailed")} error={error} retry={() => refetch()} />
      : <Message data-run-missing tone="empty" size="region" title={t("runTab.runMissing")} />}
  </NoRun>;
}
