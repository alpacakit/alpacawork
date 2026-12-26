import { apiError, errorText } from "@/data/client";
import { InlineAgentMark } from "@/components/ui/agent-mark";
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { heaviestText, memoryFreePercent, type HostEpisode, type HostKind, type HostStatus } from "@alpacawork/contract";
import { formatAutomationRunTitle, isAutomationRun, isCoordinatorRun, type RunRole } from "@alpacawork/contract/run";
import { Icon } from "@/components/ui/icon";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { SettingList } from "@/components/settings/SettingList";
import { SETTING_HEADING, SettingSection } from "@/components/settings/SettingSection";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SETTING_ROW_SIZE } from "@/components/settings/SettingRow";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { episodeReasons, formatGigabytes, formatPercent, formatVramCapacity, gpuModels, spanMinutes, sparkShape, type SparkPoint } from "@/domain/host";
import { calendarDayOffset, formatCalendarDate, formatClock } from "@/domain/time";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { NewsList } from "@/components/ui/news-list";
import { TextMark } from "@/components/ui/text-mark";
import { modelLabel } from "@/domain/agent-label";

type Measured = Extract<HostStatus, { supported: true }>;
const HOUR = 3_600_000;
const SAMPLE = 10_000;
const iso = (at: number) => new Date(at).toISOString();

/** Three tiles to a line where the page has room for a value and its whole beside it, else two. */
const TILES = "grid grid-cols-3 gap-2 @max-[36rem]/host-tiles:grid-cols-2";

/**
 * Settings > Resources: is this machine keeping up, what is heavy now, and when was it tight before.
 * Read-only; the server samples every 10 s and this tab reads again at the same pace while it is open.
 */
export function HostTab() {
  const { t } = useTranslation("panels");
  const root = useWorkspaceInfo((info) => info.root);
  const status = useQuery({ ...resources.hostStatus(root), enabled: !!root });
  if (status.isError && !status.data) return <ReadFailure what={t("host.loadError")} error={status.error} retry={() => void status.refetch()} />;
  if (!status.data) return <HostPlaceholder />;
  if (!status.data.supported) return <Message tone="info" title={t("host.unsupported", { platform: status.data.platform })} description={t("host.unsupportedHint")} />;
  return <Measured status={status.data} />;
}

/** The tab still being read: its frames and headings as the read ones stand, its rows drawn as other settings lists' are. */
function HostPlaceholder() {
  const { t } = useTranslation("panels");
  return <div>
    {/* The room of how the PC stands and what it is. */}
    <div className="h-15" />
    <div className="@container/host-tiles"><div className={TILES}>
      {[0, 1, 2, 3].map(tile => <div key={tile} className={cn("h-23 rounded-box border border-line", tile === 3 && lastSpan(4))} />)}
    </div></div>
    {[{ title: t("host.heavy"), rows: 2 }, { title: t("host.episodes"), rows: 1 }].map(({ title, rows }) => <div key={title} className="mt-8">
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

/**
 * The last frame widens over what its row leaves empty, three across where the page is wide and two where it is narrow: 4 frames
 * end a row of three with one, 5 with two; an odd count ends a row of two with one.
 */
function lastSpan(count: number) {
  const wide = count % 3 === 1 ? "col-span-3" : count % 3 === 2 ? "col-span-2" : "";
  const two = count % 2 === 1 ? "@max-[36rem]/host-tiles:col-span-2" : wide ? "@max-[36rem]/host-tiles:col-span-1" : "";
  return cn(wide, two);
}

/** The numbers, one small frame each: CPU, memory, each GPU, disk and the Runs. */
function Tiles({ status, sample, now }: { status: Measured; sample: Sample; now: number }) {
  const { t, i18n } = useTranslation("panels");
  const locale = i18n.language;
  const { limits, parallel } = status;
  const tight = new Set<HostKind>(status.tight);
  const window = { from: now - HOUR, to: now };
  const gpus = sample.gpus;
  const tiles = [
    <Tile key="cpu" label={t("host.cpu")} value={formatPercent(sample.cpu, locale)} tight={tight.has("cpu")}
      chart={<Spark points={status.history.map((point) => ({ at: point.at, value: point.cpu }))} window={window}
        line={limits.cpu} tightBelow={false} step={SAMPLE} live tight={tight.has("cpu")} />} />,
    <Tile key="memory" label={t("host.memory")} value={formatPercent(memoryFreePercent(sample.memory), locale)}
      side={formatGigabytes(sample.memory.availableBytes, locale)} tight={tight.has("memory")}
      chart={<Spark points={status.history.map((point) => ({ at: point.at, value: point.memoryFreePercent }))} window={window}
        line={limits.memoryFreePercent} tightBelow step={SAMPLE} live tight={tight.has("memory")} />} />,
    ...gpus.map((gpu, index) => <GpuTile key={gpu.id} gpu={gpu} runs={sample.runs} label={gpus.length > 1 ? t("host.gpuNumbered", { index }) : t("host.gpu")} />),
    <Tile key="disk" label={t("host.disk")} value={formatGigabytes(sample.disk.freeBytes, locale)} side={`/ ${formatGigabytes(sample.disk.totalBytes, locale)}`}
      tight={tight.has("disk")}
      chart={<Bar share={100 * (1 - sample.disk.freeBytes / sample.disk.totalBytes)} tick={100 * (1 - limits.diskFreeBytes / sample.disk.totalBytes)}
        tight={tight.has("disk")} className="mt-2" />} />,
    <Tile key="runs" label={t("host.runs")} tight={false} className={lastSpan(gpus.length + 4)}
      value={sample.runs.length} side={parallel !== null ? `/ ${parallel}` : undefined}
      chart={parallel !== null && <Bar share={100 * sample.runs.length / parallel} className="mt-2" />} />,
  ];
  return (
    // Three to a line where the page has room for a value and its whole beside it ("178 GB / 915 GB"), else two: asked of
    // the page's width, which Settings' side list narrows on a computer as a phone's screen does.
    <div className="@container/host-tiles">
      <div className={TILES}>
        {tiles}
      </div>
    </div>
  );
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
      className={cn("row-span-3 grid min-w-0 grid-rows-subgrid gap-y-0 rounded-box border px-3 py-2",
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

const SPARK_WIDTH = 354;
/**
 * A line over its window with what it has taken tinted, the limit dashed, and (`live`) a dot at the newest value;
 * drawn in the warning colour while its measure is `tight`.
 */
function Spark({ points, window, line, tightBelow, step, height = 30, live = false, tight = false }: { points: readonly SparkPoint[];
  window: { from: number; to: number }; line: number; tightBelow: boolean; step: number; height?: number; live?: boolean; tight?: boolean }) {
  const stroke = tight ? "stroke-warn" : "stroke-ink";
  const shape = sparkShape(points, window, line, tightBelow, SPARK_WIDTH, height, step);
  return (
    <svg aria-hidden viewBox={`0 0 ${SPARK_WIDTH} ${height}`} preserveAspectRatio="none" className="block w-full overflow-visible" style={{ height }}>
      {shape.bands.map((band, index) => <rect key={index} x={band.x} y={0} width={band.width} height={height} className="fill-strain" />)}
      {shape.areas.map((area, index) => <path key={index} d={area} className="fill-usage" />)}
      <line x1={0} x2={SPARK_WIDTH} y1={height - 0.5} y2={height - 0.5} className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <line x1={0} x2={SPARK_WIDTH} y1={shape.lineY} y2={shape.lineY} className="stroke-soft" strokeDasharray="2 4" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      {shape.paths.map((path, index) => <path key={index} d={path} fill="none" className={stroke} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
      {live && shape.last && <line x1={shape.last.x} x2={shape.last.x} y1={shape.last.y} y2={shape.last.y} className={stroke} strokeWidth={5}
        strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
    </svg>
  );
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
/** A Run's second line: who runs it and its heaviest command; a worker is named so two Runs of one Task can be told apart. */
function runDetail(run: { model: string | null; role: RunRole }, heaviest: string, worker: string, models: readonly string[]) {
  const model = modelLabel(run.model ?? "", models);
  const text = (name: string) => [name, heaviest, run.role === "worker" ? worker : ""].filter(Boolean).join(" · ");
  return { short: text(model.short), full: text(model.full), model: run.model };
}

/** A row of this tab pressed as a whole: its own grid, the body's size. */
const PRESSED = "row-press text-left text-base";

/** One Run's row: its name, what it takes, and its second line; pressing it opens its Task. */
function RunRow({ run, cpu, memory, detail, mark }: { run: { taskId: string | null; role: RunRole; title: string }; cpu: number | null; memory: number | null; detail: ReturnType<typeof runDetail>; mark?: string }) {
  const { t, i18n } = useTranslation("panels");
  const openTask = useViewStore(state => state.openTask);
  return (
    <div>
      <button type="button" data-host-run={mark} onClick={() => { if (run.taskId !== null) openTask(run.taskId, { reader: true }); }}
        className={cn(SETTING_ROW_SIZE, PRESSED, "grid grid-cols-[minmax(0,1fr)_auto] content-center items-baseline gap-x-2")}>
        <span className="truncate">{run.taskId !== null && <span className="mr-1.5 text-muted tabular-nums">{run.taskId}</span>}{runName(run, t)}</span>
        <span className="text-right tabular-nums">{formatPercent(cpu, i18n.language)} · {formatGigabytes(memory, i18n.language)}</span>
        <span title={detail.full} aria-label={detail.full} className="mt-type-close col-span-2 truncate text-sm text-muted">{detail.model && <InlineAgentMark model={detail.model} />}{detail.short}</span>
      </button>
    </div>
  );
}

/**
 * What takes the machine now, heaviest first: the three heaviest Runs and everything outside alpacawork in one order,
 * then the other Runs together. CPU and memory each keep a column, so the numbers read down the rows.
 */
function Heavy({ sample, models }: { sample: Sample; models: readonly string[] }) {
  const { t, i18n } = useTranslation("panels");
  const openTask = useViewStore(state => state.openTask);
  const top = sample.runs.slice(0, 3), rest = sample.runs.slice(3);
  const sum = (key: "cpu" | "memoryBytes") => rest.some(run => run[key] === null) ? null : rest.reduce((total, run) => total + run[key]!, 0);
  const columns = "grid-cols-[minmax(0,1fr)_3.25rem_4.5rem] items-baseline gap-x-2";
  const row = cn("grid content-center text-left", SETTING_ROW_SIZE, columns);
  const still = cn(row, "row-inset");
  const numbers = (cpu: number | null, memory: number | null) => <>
    <span className="text-right tabular-nums">{formatPercent(cpu, i18n.language)}</span>
    <span className="text-right tabular-nums">{formatGigabytes(memory, i18n.language)}</span></>;
  const rows = [...top.map(run => ({ run, cpu: run.cpu, memory: run.memoryBytes })), { run: null, cpu: sample.outside.cpu, memory: sample.outside.memoryBytes }]
    .sort((a, b) => (b.cpu ?? -1) - (a.cpu ?? -1) || (b.memory ?? -1) - (a.memory ?? -1));
  return (
    <div className="mt-8">
      <SettingSection id="host-heavy" title={t("host.heavy")}>
        {/* What the two columns of numbers are. */}
        <div className={cn("row-inset grid py-2 text-xs text-muted", columns)}>
          <span /><span className="text-right">{t("host.cpu")}</span><span className="text-right">{t("host.memoryColumn")}</span></div>
        {rows.map(({ run }) => {
          if (!run) return <div key="outside" data-host-outside className={still}>
            <span>{t("host.outside")}</span>
            {numbers(sample.outside.cpu, sample.outside.memoryBytes)}
            {sample.outside.names.length > 0 &&
              <span className="mt-type-close col-span-3 truncate text-sm text-muted">{t("host.outsideNames", { names: sample.outside.names.join(" · ") })}</span>}
          </div>;
          const detail = runDetail(run, heaviestText(run.heaviest), t("host.worker"), models);
          return <div key={run.runId}>
            <button type="button" data-host-run={run.runId} onClick={() => { if (run.taskId !== null) openTask(run.taskId, { reader: true }); }}
              className={cn(row, PRESSED)}>
              <span className="truncate">{run.taskId !== null && <span className="mr-1.5 text-muted tabular-nums">{run.taskId}</span>}{runName(run, t)}</span>
              {numbers(run.cpu, run.memoryBytes)}
              <span title={detail.full} aria-label={detail.full} className="mt-type-close col-span-3 truncate text-sm text-muted">{detail.short}</span>
            </button>
          </div>;
        })}
        {rest.length > 0 && <div data-host-more className={cn(still, "text-sm text-muted")}>
          <span>{t("host.moreRuns", { count: rest.length })}</span>{numbers(sum("cpu"), sum("memoryBytes"))}</div>}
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
    <div className="mt-8">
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
  const when = useWhen();
  const span = episode.end === null ? t("host.ongoing", { from: when(episode.start, now) })
    : t("host.span", { from: when(episode.start, now), to: formatClock(iso(episode.end)), minutes: spanMinutes(episode.start, episode.end) });
  const reasons = episodeReasons(episode, i18n.language).map((reason) => reason.kind === "cpu" ? t("host.reasonCpu", { value: reason.value })
    : reason.kind === "memory" ? t("host.reasonMemory", { value: reason.value }) : t("host.reasonDisk", { value: reason.value })).join(" · ");
  const who = [t("host.runCount", { count: episode.runs.length }),
    ...episode.runs.slice(0, 3).map((run) => [run.taskId ?? runName(run, t), run.heaviest].filter(Boolean).join(" "))].join(" · ");
  return (
    <div data-host-episode={episode.id} data-motion-key={episode.id} data-motion-row="" className={cn(open && "pb-3")}>
      <button type="button" aria-expanded={open} onClick={onToggle}
        className={cn(SETTING_ROW_SIZE, PRESSED, "grid grid-cols-[minmax(0,1fr)_auto] content-center items-center gap-x-2")}>
        <span className="truncate whitespace-nowrap tabular-nums">{span}</span>
        <span className="row-span-2 flex"><DisclosureChevron open={open} /></span>
        <span className="mt-type-close truncate text-sm text-muted">
          <span className={episode.end === null ? "text-warn" : "text-ink"}>{reasons}</span> · {who}</span>
      </button>
      <DisclosureBody open={open} release swap="">
        <EpisodeDetail episode={episode} now={now} limits={limits} models={models} />
      </DisclosureBody>
    </div>
  );
}

function EpisodeDetail({ episode, now, limits, models }: { episode: HostEpisode; now: number; limits: Limits; models: readonly string[] }) {
  const { t } = useTranslation("panels");
  const root = useWorkspaceInfo((info) => info.root);
  // Id 0 is an open episode the server could not record; it has no minute values.
  const minutes = useQuery({ ...resources.hostEpisode(root, episode.id, episode.end), enabled: !!root && episode.id > 0 });
  // The line follows the first measure that was tight: CPU at its minute peaks, memory at its minute lows.
  const kind = episode.kinds[0]!;
  const points: SparkPoint[] = (minutes.data?.minutes ?? []).map((row) => ({ at: row.at,
    value: kind === "cpu" ? row.cpuMax : row.memoryFreeMin }));
  const end = episode.end ?? now;
  return (
    <div className="ms-6 mt-1">
      <div className="row-inset">
      {kind !== "disk" && minutes.data && <>
        <Spark points={points} window={{ from: minutes.data.from, to: minutes.data.to }} line={kind === "cpu" ? limits.cpu : limits.memoryFreePercent}
          tightBelow={kind === "memory"} step={60_000} height={56} />
        <div className="flex justify-between text-xs text-soft tabular-nums">
          <span>{formatClock(iso(minutes.data.from))}</span><span>{kind === "cpu" ? t("host.lineCpu") : t("host.lineMemory")}</span><span>{formatClock(iso(minutes.data.to))}</span>
        </div>
      </>}
      <h3 id={`host-episode-${episode.id}`} className="mt-4 mb-1 text-sm font-normal">
        {t("host.episodeRuns")}<span className="mt-type-close block text-sm font-normal text-muted">{t("host.episodeRunsNote")}</span></h3>
      {!episode.runs.length && <Message tone="empty" size="line" icon="runningRuns" className="py-2" title={t("host.noRuns")} />}
      </div>
      <SettingList>{episode.runs.map((run) => {
        const whole = run.firstSeen <= episode.start + SAMPLE && run.lastSeen >= end - SAMPLE;
        const presence = whole ? t("host.whole", { minutes: spanMinutes(episode.start, end) })
          : t("host.from", { time: formatClock(iso(run.firstSeen)) });
        const detail = runDetail(run, run.heaviest ?? "", t("host.worker"), models);
        return <RunRow key={run.runId} run={run} cpu={run.cpuPeak} memory={run.memoryPeakBytes}
          detail={{ ...detail, short: [detail.short, presence].join(" · "), full: [detail.full, presence].join(" · ") }} />;
      })}</SettingList>
    </div>
  );
}
