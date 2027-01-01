import { apiError, errorText } from "@/data/client";
import { InlineAgentMark } from "@/components/ui/agent-mark";
import { useId, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { heaviestText, memoryFreePercent, type HostEpisode, type HostKind, type HostStatus } from "@alpacawork/contract";
import { formatAutomationRunTitle, isAutomationRun, isCoordinatorRun, type RunRole } from "@alpacawork/contract/run";
import { Icon } from "@/components/ui/icon";
import { DisclosureBody, OpeningBody, useOpening } from "@/components/ui/disclosure";
import { SettingList } from "@/components/settings/SettingList";
import { SETTING_HEADING, SettingSection } from "@/components/settings/SettingSection";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SETTING_ROW_SIZE } from "@/components/settings/SettingRow";
import { SettingLinkEnd, SettingLinkRow } from "@/components/settings/SettingLinkRow";
import { SettingOpenRow } from "@/components/settings/SettingOpenRow";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { episodeReasons, episodeWork, formatGigabytes, formatPercent, formatVramCapacity, gpuModels, heavyOrder, keepOrder, OUTSIDE, SAMPLE, spanMinutes, sparkShape, usedPercent, type HeavyOrder, type SparkPoint } from "@/domain/host";
import { calendarDayOffset, formatCalendarDate, formatClock } from "@/domain/time";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { Bar as SkeletonBar, RegionSkeleton, useHoldsOpening } from "@/components/ui/skeleton";
import { SettingFailure } from "@/components/settings/SettingReadFailure";
import { Message } from "@/components/ui/message";
import { NewsList } from "@/components/ui/news-list";
import { TextMark } from "@/components/ui/text-mark";
import { modelLabel } from "@/domain/agent-label";

type Measured = Extract<HostStatus, { supported: true }>;
const HOUR = 3_600_000;
const iso = (at: number) => new Date(at).toISOString();

/**
 * How `count` tiles stand: three to a line where the page has room for a value and what is left beside it, else two.
 * Four stand two by two at every width. A last line short of its tiles is filled by the last one.
 */
function tileLayout(count: number) {
  const square = count === 4;
  const wide = square || count % 3 === 0 ? "" : count % 3 === 1 ? "col-span-3" : "col-span-2";
  const two = count % 2 === 1 ? "@max-[36rem]/host-tiles:col-span-2" : wide && "@max-[36rem]/host-tiles:col-span-1";
  return { grid: cn("grid gap-2 @max-[36rem]/host-tiles:grid-cols-2", square ? "grid-cols-2" : "grid-cols-3"), last: cn(wide, two) };
}

/**
 * Settings > Resources: is this machine keeping up, what is heavy now, and when was it tight before.
 * Read-only; the server samples every 10 s and this tab reads again at the same pace while it is open.
 */
export function HostTab() {
  const { t } = useTranslation("panels");
  const root = useWorkspaceInfo((info) => info.root);
  const status = useQuery({ ...resources.hostStatus(root), enabled: !!root });
  if (status.isError && !status.data) return <SettingFailure what={t("host.loadError")} error={status.error} retry={() => void status.refetch()} />;
  if (!status.data) return <HostPlaceholder />;
  if (!status.data.supported) return <Message tone="info" title={t("host.unsupported", { platform: status.data.platform })} description={t("host.unsupportedHint")} />;
  return <Measured status={status.data} />;
}

/** The tab still being read: its frames and headings as the read ones stand, its rows drawn as other settings lists' are. */
function HostPlaceholder() {
  const { t } = useTranslation("panels");
  const { grid } = tileLayout(4);
  return <div>
    {/* How the PC stands and what it is. */}
    <div className="animate-placeholder">
      <div className="mb-1 flex h-lh items-center text-lg"><SkeletonBar className="h-4.5 w-32" /></div>
      <div className="mb-3 flex h-lh items-center text-xs"><SkeletonBar className="h-3 w-72 max-w-full" /></div>
    </div>
    {/* Four tiles, as on a PC with no GPU: two with a chart over two with a bar. How many there are is not known yet. */}
    <div className="@container/host-tiles animate-placeholder"><div className={grid}>
      {[true, true, false, false].map((charted, tile) => <div key={tile} className="row-span-3 grid grid-cols-1 grid-rows-subgrid gap-y-0 rounded-box border border-line px-3 py-2">
        <div>
          <div className="flex h-lh items-center text-xs"><SkeletonBar className="h-3 w-12" /></div>
          <div className="flex h-lh items-center text-xl"><SkeletonBar className="h-5 w-16" /></div>
        </div>
        <div className="row-start-2 pt-0.5">{charted ? <>
          <SkeletonBar className="h-7.5" />
          {/* Two lines in a narrow tile, as the chart's times and limit take there. */}
          <div className="mt-0.5 flex h-lh items-center text-xs @max-[36rem]/host-tiles:h-[2lh]"><SkeletonBar className="h-3 w-full" /></div>
        </> : <SkeletonBar className="mt-2 h-1.5" />}</div>
      </div>)}
    </div></div>
    {[{ title: t("host.heavy"), rows: 2 }, { title: t("host.episodes"), rows: 1 }].map(({ title, rows }) => <div key={title} className="mt-6">
      <h2 className={cn("m-0", SETTING_HEADING)}>{title}</h2>
      <SettingPlaceholder className="mt-2"><RegionSkeleton shape="settingRows" rows={rows} /></SettingPlaceholder>
    </div>)}
  </div>;
}

type Sample = NonNullable<Measured["sample"]>;
type Gpu = Sample["gpus"][number];

function Measured({ status }: { status: Measured }) {
  const { t, i18n } = useTranslation("panels");
  const locale = i18n.language;
  const [openEpisode, setOpenEpisode] = useState<number | null>(null);
  const { facts, sample, current, limits } = status;
  const now = sample?.at ?? Date.now();
  const models = [...sample?.runs.slice(0, 3) ?? [], ...status.episodes.find(episode => episode.id === openEpisode)?.runs ?? []]
    .flatMap(run => run.model ? [run.model] : []);
  const gpus = sample?.gpus ?? [];
  return (
    <div data-host-status>
      {/* How the machine stands, and at the line's right end when that was measured. */}
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        {current
          ? <Message tone="caution" size="line" live title={t("host.tight")}
            description={t("host.since", { time: formatClock(iso(current.start)), minutes: spanMinutes(current.start, now) })} />
          : !status.error && <p role="status" className="m-0 flex items-baseline gap-2 text-lg font-semibold text-done">
            <TextMark><Icon name="done" className="size-5" /></TextMark>{t("host.calm")}</p>}
        {!status.error && sample && <p className="m-0 ms-auto text-xs text-soft tabular-nums">
          {t("host.updated", { time: new Date(sample.at).toLocaleTimeString(i18n.language, { hour: "numeric", minute: "2-digit", second: "2-digit", hourCycle: "h23" }) })}</p>}
      </div>
      {facts && <p className="m-0 mb-3 text-xs text-muted [overflow-wrap:anywhere] [word-break:auto-phrase]">
        {[t("host.facts", { hostname: facts.hostname, cores: facts.cores, memory: formatGigabytes(facts.memoryBytes, locale) }),
          ...gpus.length ? [gpuModels(gpus)] : []].join(" · ")}</p>}
      {!sample ? <Message tone="waiting" size="line" live title={t("host.firstSample")} /> : <>
        <Tiles status={status} sample={sample} now={now} />
        <Heavy sample={sample} models={models} />
      </>}
      <Episodes episodes={status.episodes} now={now} limits={limits} models={models} open={openEpisode} setOpen={setOpenEpisode} />
      {status.error && <Message tone="error" size="line" className="mt-4" title={t("host.error", { error: errorText(apiError(status.error)) })} />}
    </div>
  );
}

/** The numbers, one small frame each: CPU, memory, each GPU, disk and the Runs. Every share is of what is in use. */
function Tiles({ status, sample, now }: { status: Measured; sample: Sample; now: number }) {
  const { t, i18n } = useTranslation("panels");
  const locale = i18n.language;
  const { limits, parallel, history } = status;
  const tight = new Set<HostKind>(status.tight);
  // From when it was first measured: a machine just started has no empty line before that.
  const window = { from: Math.max(now - HOUR, history[0]?.at ?? now - HOUR), to: now };
  const gpus = sample.gpus;
  const diskShare = (free: number) => 100 * (1 - free / sample.disk.totalBytes);
  const left = (bytes: number) => t("host.free", { size: formatGigabytes(bytes, locale) });
  const { grid, last } = tileLayout(gpus.length + 4);
  const tiles = [
    <Tile key="cpu" label={t("host.cpu")} value={formatPercent(sample.cpu, locale)} tight={tight.has("cpu")}
      chart={<Chart points={history.map((point) => ({ at: point.at, value: point.cpu }))} window={window}
        line={limits.cpu} step={SAMPLE} live tight={tight.has("cpu")} />} />,
    <Tile key="memory" label={t("host.memory")} value={formatPercent(usedPercent(memoryFreePercent(sample.memory)), locale)}
      side={left(sample.memory.availableBytes)} tight={tight.has("memory")}
      chart={<Chart points={history.map((point) => ({ at: point.at, value: usedPercent(point.memoryFreePercent) }))} window={window}
        line={usedPercent(limits.memoryFreePercent)!} step={SAMPLE} live tight={tight.has("memory")} />} />,
    ...gpus.map((gpu, index) => <GpuTile key={gpu.id} gpu={gpu} runs={sample.runs} label={gpus.length > 1 ? t("host.gpuNumbered", { index }) : t("host.gpu")} />),
    <Tile key="disk" label={t("host.disk")} value={formatPercent(diskShare(sample.disk.freeBytes), locale)} side={left(sample.disk.freeBytes)}
      tight={tight.has("disk")}
      chart={<Bar share={diskShare(sample.disk.freeBytes)} tick={diskShare(limits.diskFreeBytes)} tight={tight.has("disk")} className="mt-2" />} />,
    <Tile key="runs" label={t("host.runs")} tight={false} className={last}
      value={sample.runs.length} side={parallel !== null ? `/ ${parallel}` : undefined}
      chart={parallel !== null && <Bar share={100 * sample.runs.length / parallel} className="mt-2" />} />,
  ];
  return <div className="@container/host-tiles"><div className={grid}>{tiles}</div></div>;
}

/**
 * One GPU: how busy it is, then its VRAM in use over the whole with a bar under that line, and what holds the most
 * of it, one to a line. Parts the machine cannot read are left out.
 */
function GpuTile({ gpu, runs, label }: { gpu: Gpu; runs: Sample["runs"]; label: string }) {
  const { t, i18n } = useTranslation("panels");
  const locale = i18n.language;
  const holders = gpu.users?.map(user => {
    const run = user.taskId === null && user.runId !== null
      ? runs.find(candidate => candidate.runId === user.runId && candidate.taskId === null)
      : undefined;
    const owner = user.taskId ?? (run ? runName(run, t) : user.runId !== null ? t("ui:role.coordinator") : null);
    return [owner, user.name, formatGigabytes(user.memoryBytes, locale)].filter(Boolean).join(" ");
  }) ?? [];
  const capacity = gpu.memory && formatVramCapacity(gpu.memory, locale);
  return <Tile label={label} value={formatPercent(gpu.utilization, locale)} tight={false} gpu={gpu.id} note={holders}
    chart={gpu.memory && capacity && <div className="mt-2">
      <div className="flex flex-wrap items-baseline gap-x-1 text-xs tabular-nums">
        <span className="whitespace-nowrap"><span className="text-muted">{t("host.vram")}</span> {capacity.used}</span>{' '}
        <span className="whitespace-nowrap">/ {capacity.total}</span>
      </div>
      <Bar share={100 * gpu.memory.usedBytes / gpu.memory.totalBytes} className="mt-1" />
    </div>} />;
}

/** One measure's frame; while its measure is `tight` it takes the warning colour and a mark, so the problem is seen and heard. */
function Tile({ label, value, side, tight, chart, note = [], gpu, className }: { label: string; value: ReactNode; side?: string; tight: boolean;
  chart?: ReactNode; note?: readonly string[]; gpu?: string; className?: string }) {
  const { t } = useTranslation("panels");
  return (
    <div data-host-meter data-host-gpu={gpu} data-tight={tight || undefined}
      className={cn("row-span-3 grid min-w-0 grid-cols-1 grid-rows-subgrid gap-y-0 rounded-box border px-3 py-2",
        tight ? "border-warn bg-strain" : "border-line", className)}>
      <div>
        <span className={cn("flex min-w-0 items-baseline gap-1 text-xs", tight ? "text-warn" : "text-muted")}>
          {tight && <TextMark><Icon name="caution" className="size-3.5 shrink-0" /></TextMark>}
          <span data-host-label className="truncate">{label}</span>
          {tight && <span className="sr-only">{t("host.tight")}</span>}</span>
        <div className={cn("flex flex-wrap items-baseline gap-x-1.5 text-xl font-semibold tabular-nums", tight && "text-warn")}>
          <span className="whitespace-nowrap">{value}</span>
          {side && <>{" "}<span className="text-sm font-normal whitespace-nowrap text-muted">{side}</span></>}
        </div>
      </div>
      {chart && <div className="row-start-2 self-end pt-0.5">{chart}</div>}
      {note.length > 0 && <div className="row-start-3 mt-1 flex flex-col text-xs text-muted">
        {note.map((line, index) => <span key={index} title={line} className="truncate">{line}</span>)}</div>}
    </div>
  );
}

/** A thin bar: how much of something is taken, with a tick where it turns tight. */
function Bar({ share, tick, tight = false, className }: { share: number; tick?: number; tight?: boolean; className?: string }) {
  const percent = (value: number) => `${Math.max(0, Math.min(100, value))}%`;
  return (
    <div aria-hidden className={cn("relative h-1.5 rounded-full bg-line", className)}>
      <div className={cn("h-full rounded-full", tight ? "bg-warn" : "bg-ink")} style={{ width: percent(share) }} />
      {tick !== undefined && <div className="absolute -top-0.5 -bottom-0.5 w-px bg-soft" style={{ left: percent(tick) }} />}
    </div>
  );
}

const CHART_WIDTH = 354;
/**
 * A line over its window with what it has taken tinted, the limit dashed, and (`live`) a dot at the newest value; drawn
 * in the warning colour while its measure is `tight`. Under it, when it starts and ends and what the dashed line is.
 */
function Chart({ points, window, line, step, name, height = 30, live = false, tight = false }: { points: readonly SparkPoint[];
  window: { from: number; to: number }; line: number; step: number; name?: string; height?: number; live?: boolean; tight?: boolean }) {
  const { t, i18n } = useTranslation("panels");
  const stroke = tight ? "stroke-warn" : "stroke-ink";
  const shape = sparkShape(points, window, line, CHART_WIDTH, height, step);
  const [from, to] = [formatClock(iso(window.from)), formatClock(iso(window.to))];
  return <>
    <svg aria-hidden viewBox={`0 0 ${CHART_WIDTH} ${height}`} preserveAspectRatio="none" className="block w-full overflow-visible" style={{ height }}>
      {shape.bands.map((band, index) => <rect key={index} x={band.x} y={0} width={band.width} height={height} className="fill-strain" />)}
      {shape.areas.map((area, index) => <path key={index} d={area} className="fill-usage" />)}
      <line x1={0} x2={CHART_WIDTH} y1={height - 0.5} y2={height - 0.5} className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <line x1={0} x2={CHART_WIDTH} y1={shape.lineY} y2={shape.lineY} className="stroke-soft" strokeDasharray="2 4" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      {shape.paths.map((path, index) => <path key={index} d={path} fill="none" className={stroke} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
      {live && shape.last && <line x1={shape.last.x} x2={shape.last.x} y1={shape.last.y} y2={shape.last.y} className={stroke} strokeWidth={5}
        strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
    </svg>
    {/* In a narrow tile the times fill the line, so what the dashed line is stands under them. */}
    <div className="mt-0.5 flex justify-between gap-x-2 @max-[36rem]/host-tiles:flex-wrap text-xs text-soft tabular-nums">
      {/* Within one minute there is one time to say. */}
      <span>{from !== to && from}</span>
      <span className="min-w-0 truncate @max-[36rem]/host-tiles:order-last @max-[36rem]/host-tiles:basis-full">{[name, t("host.line", { value: formatPercent(line, i18n.language) })].filter(Boolean).join(" · ")}</span>
      <span>{to}</span>
    </div>
  </>;
}

/** A Run's name: coordinator and automation previews in the screen's language, otherwise the title supplied by the server. */
const runName = (
  run: { role: RunRole; title: string },
  t: ReturnType<typeof useTranslation<"panels">>["t"],
) =>
  isCoordinatorRun(run) ? t("ui:role.coordinator")
  : isAutomationRun(run) ? formatAutomationRunTitle(run.title, {
      preview: t("host.automationPreview"),
      previewFor: id => t("host.automationPreviewOf", { id }),
    })
  : run.title;
/** A Run's second line: its model, then `notes`, those that tell it from the others first: the line is cut at its end. */
function runDetail(run: { model: string | null }, notes: readonly string[], models: readonly string[]) {
  const model = modelLabel(run.model ?? "", models);
  const text = (name: string) => [name, ...notes].filter(Boolean).join(" · ");
  return { short: text(model.short), full: text(model.full), model: run.model };
}

/** What a row takes, CPU then memory, each in a column of its own, so the numbers read down the rows. */
function Numbers({ cpu, memory }: { cpu: ReactNode; memory: ReactNode }) {
  return <span className="grid flex-none grid-cols-[3.25rem_4.5rem] gap-x-2 text-base text-ink tabular-nums *:flex *:justify-end *:whitespace-nowrap">
    <span>{cpu}</span><span>{memory}</span></span>;
}
function Usage({ cpu, memory }: { cpu: number | null; memory: number | null }) {
  const { i18n } = useTranslation("panels");
  return <Numbers cpu={formatPercent(cpu, i18n.language)} memory={formatGigabytes(memory, i18n.language)} />;
}

type RowRun = { runId: string; taskId: string | null; role: RunRole; title: string };
/**
 * One Run's row: its name, what it takes, and its second line. A Run of a Task is pressed to open it. `past`: a record
 * that no longer changes, so on a phone its second line is read whole; one still changing keeps its height.
 */
function RunRow({ run, cpu, memory, detail, past = false }: { run: RowRun; past?: boolean; cpu: number | null; memory: number | null; detail: { short: string; full: string; model: string | null } }) {
  const { t } = useTranslation("panels");
  const openTask = useViewStore(state => state.openTask);
  const words = <span className="min-w-0 flex-1">
    <span className="block truncate">{run.taskId !== null && <span className="mr-1.5 text-muted tabular-nums">{run.taskId}</span>}{runName(run, t)}</span>
    <span title={detail.full} aria-label={detail.full} className={cn("mt-type-close block truncate text-sm text-muted", past && "narrow:whitespace-normal narrow:break-keep")}>{detail.model && <InlineAgentMark model={detail.model} />}{detail.short}</span>
  </span>;
  const numbers = <Usage cpu={cpu} memory={memory} />;
  const { taskId } = run;
  return taskId === null
    ? <div data-host-run={run.runId} className={cn(SETTING_ROW_SIZE, "row-inset flex items-center gap-3")}>{words}<SettingLinkEnd besideOpening unseen>{numbers}</SettingLinkEnd></div>
    : <SettingLinkRow besideOpening data-host-run={run.runId} end={numbers} onClick={() => openTask(taskId, { reader: true })}>{words}</SettingLinkRow>;
}

/** The rows past the first few, under one row that opens them in place; `usage` is what they take together. */
function MoreRows({ count, usage, children }: { count: number; usage?: ReactNode; children: ReactNode }) {
  const { t } = useTranslation("panels");
  const [open, setOpen] = useState(false);
  const id = useId(), label = t("host.more", { count });
  return <div data-host-more>
    <SettingOpenRow control={usage}
      toggle={{ open, onToggle: () => setOpen(!open), controls: id, label }}>{label}</SettingOpenRow>
    <DisclosureBody id={id} open={open} release swap=""><SettingList className="ms-6">{children}</SettingList></DisclosureBody>
  </div>;
}

/**
 * What takes the machine now, heaviest first: the three heaviest Runs and everything outside alpacawork in one order,
 * then the other Runs together, opened to see each. While the pointer is on them the rows keep their places, so the
 * one about to be pressed does not move away; their numbers go on.
 */
function Heavy({ sample, models }: { sample: Sample; models: readonly string[] }) {
  const { t } = useTranslation("panels");
  const [held, setHeld] = useState<HeavyOrder | null>(null);
  const now = heavyOrder(sample), order = held ? keepOrder(held, now) : now;
  const runs = new Map(sample.runs.map(run => [run.runId as string, run]));
  const rest = order.rest.map(key => runs.get(key)!);
  const sum = (key: "cpu" | "memoryBytes") => rest.some(run => run[key] === null) ? null : rest.reduce((total, run) => total + run[key]!, 0);
  const runRow = (run: Sample["runs"][number]) => <RunRow key={run.runId} run={run} cpu={run.cpu} memory={run.memoryBytes}
    detail={runDetail(run, [run.role === "worker" ? t("host.worker") : "", heaviestText(run.heaviest)], models)} />;
  return (
    <div className="mt-6" onPointerEnter={() => setHeld(now)} onPointerLeave={() => setHeld(null)}>
      <SettingSection id="host-heavy" title={t("host.heavy")} note={t("host.heavyNote")}>
        {/* What the two columns of numbers are. */}
        <div className="row-inset flex justify-end py-2 [&_*]:text-xs [&_*]:text-muted"><SettingLinkEnd besideOpening unseen><Numbers cpu={t("host.cpu")} memory={t("host.memory")} /></SettingLinkEnd></div>
        {order.top.map(key => key !== OUTSIDE ? runRow(runs.get(key)!) : <div key={key} data-host-outside className={cn(SETTING_ROW_SIZE, "row-inset flex items-center gap-3")}>
          <span className="min-w-0 flex-1">
            <span className="block">{t("host.outside")}</span>
            {sample.outside.names.length > 0 &&
              <span className="mt-type-close block truncate text-sm text-muted">{t("host.outsideNames", { names: sample.outside.names.join(" · ") })}</span>}
          </span>
          <SettingLinkEnd besideOpening unseen><Usage cpu={sample.outside.cpu} memory={sample.outside.memoryBytes} /></SettingLinkEnd>
        </div>)}
        {rest.length > 0 && <MoreRows count={rest.length} usage={<Usage cpu={sum("cpu")} memory={sum("memoryBytes")} />}>{rest.map(runRow)}</MoreRows>}
      </SettingSection>
    </div>
  );
}

/** "Today 13:02" / "Yesterday 22:40" / "10/12 10:15" */
function useWhen() {
  const { t, i18n } = useTranslation("panels");
  return (at: number, now: number) => {
    const offset = calendarDayOffset(at, now);
    const day = offset === 0 ? t("host.today") : offset === -1 ? t("host.yesterday") : formatCalendarDate(at, now, i18n.language);
    return `${day} ${formatClock(iso(at))}`;
  };
}

type Limits = Measured["limits"];
function Episodes({ episodes, now, limits, models, open, setOpen }: { episodes: HostEpisode[]; now: number; limits: Limits; models: readonly string[];
  open: number | null; setOpen: (id: number | null) => void }) {
  const { t } = useTranslation("panels");
  return (
    <div className="mt-6">
      <SettingSection id="host-episodes" title={t("host.episodes")} note={t("host.episodesNote")}>
        {!episodes.length && <div className="row-inset py-3"><Message tone="empty" size="line" icon="history" title={t("host.noEpisodes")} description={t("host.noEpisodesHint")} /></div>}
        {/* The wrapper draws the lines between the rows the list itself would draw. */}
        {episodes.length > 0 && <NewsList deps={[episodes]} className="row-lines flex flex-col">
          {episodes.map((episode) => <Episode key={episode.id} episode={episode} now={now} limits={limits}
            models={models} open={open === episode.id} onToggle={() => setOpen(open === episode.id ? null : episode.id)} />)}
        </NewsList>}
      </SettingSection>
    </div>
  );
}

function Episode({ episode, now, limits, models, open, onToggle }: { episode: HostEpisode; now: number; limits: Limits; models: readonly string[]; open: boolean; onToggle: () => void }) {
  const { t, i18n } = useTranslation("panels");
  const when = useWhen(), id = useId(), opening = useOpening(open);
  const span = episode.end === null ? t("host.ongoing", { from: when(episode.start, now) })
    : t("host.span", { from: when(episode.start, now), to: formatClock(iso(episode.end)), minutes: spanMinutes(episode.start, episode.end) });
  const reasons = episodeReasons(episode, i18n.language).map((reason) => reason.kind === "cpu" ? t("host.reasonCpu", { value: reason.value })
    : reason.kind === "memory" ? t("host.reasonMemory", { value: reason.value }) : t("host.reasonDisk", { value: reason.value })).join(" · ");
  const who = [t("host.runCount", { count: episode.runs.length }),
    ...episodeWork(episode, episode.end ?? now).slice(0, 3).map((run) => [run.taskId ?? runName(run, t), run.heaviest].filter(Boolean).join(" "))].join(" · ");
  return (
    <div data-host-episode={episode.id} data-motion-key={episode.id} data-motion-row="" className={cn(open && "pb-3")}>
      <SettingOpenRow toggle={{ open, onToggle, controls: id, label: span, opening }}
        note={<div className="mt-type-close truncate text-sm text-muted">
          <span className={episode.end === null ? "text-warn" : "text-ink"}>{reasons}</span> · {who}</div>}>
        <span className="truncate whitespace-nowrap tabular-nums">{span}</span>
      </SettingOpenRow>
      <OpeningBody id={id} opening={opening} swap="">
        <EpisodeDetail episode={episode} now={now} limits={limits} models={models} />
      </OpeningBody>
    </div>
  );
}

/** The rows a stretch shows before the rest are opened. */
const EPISODE_ROWS = 10;
function EpisodeDetail({ episode, now, limits, models }: { episode: HostEpisode; now: number; limits: Limits; models: readonly string[] }) {
  const { t } = useTranslation("panels");
  const root = useWorkspaceInfo((info) => info.root);
  // The line follows the first measure that was tight: CPU at its minute peaks, memory at its minute peaks too.
  const kind = episode.kinds[0]!;
  // A disk has no line to read for. Id 0 is an open episode the server could not record; it has no minute values.
  const minutes = useQuery({ ...resources.hostEpisode(root, episode.id, episode.end), enabled: !!root && episode.id > 0 && kind !== "disk" });
  useHoldsOpening(minutes.isLoading);
  const points: SparkPoint[] = (minutes.data?.minutes ?? []).map((row) => ({ at: row.at,
    value: kind === "cpu" ? row.cpuMax : usedPercent(row.memoryFreeMin) }));
  const end = episode.end ?? now;
  const work = episodeWork(episode, end);
  const row = (run: (typeof work)[number]) => {
    const presence = run.whole ? t("host.whole", { minutes: spanMinutes(episode.start, end) }) : t("host.from", { time: formatClock(iso(run.firstSeen)) });
    // A Task's Runs in one row: how many there were says more than which of them was a member.
    const who = run.count > 1 ? t("host.runCount", { count: run.count }) : run.role === "worker" ? t("host.worker") : "";
    return <RunRow key={run.runId} past run={run} cpu={run.cpuPeak} memory={run.memoryPeakBytes}
      detail={runDetail(run, [who, presence, run.heaviest ?? ""], models)} />;
  };
  return (
    <div className="ms-6 mt-1">
      <div className="row-inset">
      {kind === "disk" ? <p className="m-0 text-sm text-muted">{t("host.noDiskChart")}</p>
        : minutes.data && (points.some(point => point.value !== null)
          ? <Chart points={points} window={minutes.data} line={kind === "cpu" ? limits.cpu : usedPercent(limits.memoryFreePercent)!}
            step={60_000} height={56} name={t(`host.${kind}`)} />
          : <p className="m-0 text-sm text-muted">{t("host.minutesGone")}</p>)}
      <h3 id={`host-episode-${episode.id}`} className="mt-4 mb-1 text-sm font-normal">
        {t("host.episodeRuns")}<span className="mt-type-close block text-sm font-normal text-muted">{t("host.episodeRunsNote")}</span></h3>
      {!episode.runs.length && <Message tone="empty" size="line" icon="runningRuns" className="py-2" title={t("host.noRuns")} />}
      </div>
      {work.length > 0 && <SettingList>
        {work.slice(0, EPISODE_ROWS).map(row)}
        {work.length > EPISODE_ROWS && <MoreRows count={work.length - EPISODE_ROWS}>{work.slice(EPISODE_ROWS).map(row)}</MoreRows>}
      </SettingList>}
    </div>
  );
}
