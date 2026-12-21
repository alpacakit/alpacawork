/**
 * Live output speed on the In progress rows: each row's number and last minute's bars in a column at the title column's
 * end, before the time; the heading's total agents and speed; on a phone, the speed in the row's end words.
 *
 * The numbers come from each running Run's output ledger (`activity.output`), summed by runOutputSpeed. Only the speed
 * cells follow the clock: each reads the workspace once a second and re-renders only when what it shows has changed,
 * so a tick neither re-renders the rows nor changes any layout (every number sits in a fixed-width slot).
 */
import { useLayoutEffect, useRef, useSyncExternalStore, type HTMLAttributes, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { OUTPUT_BARS, runOutputSpeed, type RunOutputSpeed } from "@alpacawork/contract/run";
import { AgentMark } from "@/components/ui/agent-mark";
import { useServerSettings } from "@/data/queries";
import { agentKind } from "@/domain/agent-mark";
import { Icon } from "@/components/ui/icon";
import { CapCentred } from "@/components/ui/text-mark";
import { HelpTip } from "@/components/ui/tip";
import type { Task } from "@/data/types";
import { useWorkspaceSelector, useWorkspaceStore, type WorkspaceData } from "@/data/workspace-store";
import { runningRunsSaid } from "@/domain/row-status";
import { cn } from "@/lib/utils";
import { ROW_META_LINE } from "./RowLines";

/** The one second clock the speed cells share, in Unix seconds as the ledgers count; it runs only while a cell shows on a visible page. */
let second = Math.floor(Date.now() / 1000);
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let watchingVisibility = false;
function tickSecond() {
  second = Math.floor(Date.now() / 1000);
  for (const each of listeners) each();
}
function startSecondTimer() {
  if (timer || (typeof document !== "undefined" && document.visibilityState === "hidden")) return;
  second = Math.floor(Date.now() / 1000);
  timer = setInterval(tickSecond, 1000);
}
function stopSecondTimer() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
function onVisibilityChange() {
  if (document.visibilityState === "hidden") {
    stopSecondTimer();
  } else if (listeners.size) {
    tickSecond();
    startSecondTimer();
  }
}
function subscribeSecond(listener: () => void) {
  listeners.add(listener);
  if (!watchingVisibility && typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
    watchingVisibility = true;
  }
  startSecondTimer();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stopSecondTimer();
      if (watchingVisibility && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
        watchingVisibility = false;
      }
    }
  };
}

/** The Runs a row's speed sums: its own running Runs and those under it; none on a row that says no agents run. */
function rowRunIds(task: Task, data: WorkspaceData): string[] {
  if (!runningRunsSaid(task)) return [];
  const own = (data.people.runsByTask.get(task.id) ?? []).filter((run) => run.state === "running").map((run) => run.id);
  return [...new Set([...own, ...(task.runsBelow ?? []).map(([id]) => id)])];
}

/**
 * The agents running on rows and under them, grouped by the kind of logo they use. Profiles without a known logo
 * keep their names. Runs the server counts but the client has not read yet stand under null.
 */
const EMPTY_AGENTS: [string | null, number][] = [];

export function runningAgents(tasks: readonly Task[], data: WorkspaceData, settings?: Readonly<Record<string, { adapter?: string }>>): [string | null, number][] {
  if (!tasks.some((task) => runningRunsSaid(task) > 0)) return EMPTY_AGENTS;
  const counts = new Map<string | null, number>();
  for (const task of tasks) {
    let named = 0;
    for (const id of rowRunIds(task, data)) {
      const agent = data.people.runs.get(id)?.agent;
      if (!agent) continue;
      named++;
      const kind = agentKind(agent, settings?.[agent]?.adapter) ?? agent;
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    const unnamed = runningRunsSaid(task) - named;
    if (unnamed > 0) counts.set(null, (counts.get(null) ?? 0) + unnamed);
  }
  if (!counts.size) return EMPTY_AGENTS;
  return [...counts].sort(([a, x], [b, y]) => y - x || (a === null ? 1 : b === null ? -1 : a.localeCompare(b)));
}

function sameAgentCounts(a: readonly [string | null, number][], b: readonly [string | null, number][]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]![0] !== b[i]![0] || a[i]![1] !== b[i]![1]) return false;
  }
  return true;
}

/**
 * The In progress rows the bars share one scale over, so rows compare by eye: set by the heading after it renders. A
 * row drawn before the heading has set it reads the scale at the next second.
 */
let scaleTasks: readonly Task[] = [];
/** Each row's speed and the shared scale, worked out once per workspace state and second for every cell to read. */
let computed: { data: WorkspaceData; now: number; tasks: readonly Task[]; speeds: Map<string, RunOutputSpeed | null>; scale: number | null } | null = null;
function moment(data: WorkspaceData, now: number) {
  if (computed?.data !== data || computed.now !== now || computed.tasks !== scaleTasks)
    computed = { data, now, tasks: scaleTasks, speeds: new Map(), scale: null };
  return computed;
}
function rowSpeed(task: Task, data: WorkspaceData, now: number): RunOutputSpeed | null {
  const at = moment(data, now);
  if (!at.speeds.has(task.id)) {
    const ids = rowRunIds(task, data);
    at.speeds.set(task.id, ids.length ? runOutputSpeed(ids.map((id) => data.people.runs.get(id)?.activity?.output), now) : null);
  }
  return at.speeds.get(task.id)!;
}
function sharedScale(data: WorkspaceData, now: number) {
  const at = moment(data, now);
  if (at.scale === null) {
    let peak = 50;
    for (const task of scaleTasks) for (const bar of rowSpeed(task, data, now)?.bars ?? []) peak = Math.max(peak, bar);
    at.scale = Math.round(peak);
  }
  return at.scale;
}

const shown = (rate: number) => rate >= 100 ? Math.round(rate / 5) * 5 : Math.round(rate);
const formatRate = (rate: number) => rate >= 10_000 ? `${Math.round(rate / 1000)}k` : rate >= 1000 ? `${(rate / 1000).toFixed(1)}k` : String(rate);
/** What a cell shows, compared by value: equal snapshots reuse the previous reference so useSyncExternalStore skips re-rendering. */
function useSpeedSnapshot<T>(read: (data: WorkspaceData, now: number) => T, same: (a: T, b: T) => boolean): T {
  const store = useWorkspaceStore();
  const cached = useRef<{ has: boolean; value: T }>({ has: false, value: undefined as T });
  // Before the clock runs (a section just opened), read the time now rather than when it last stopped.
  return useSyncExternalStore(subscribeSecond, () => {
    const next = read(store.getState(), timer ? second : Math.floor(Date.now() / 1000));
    if (cached.current.has && same(cached.current.value, next)) return cached.current.value;
    cached.current = { has: true, value: next };
    return next;
  });
}

type RowShown = { rate: number; live: boolean; bars: readonly number[]; scale: number };
/** A minute of bars that counted nothing: what a row says while its agents have output nothing measured yet. */
const SILENT_BARS: readonly number[] = Array(OUTPUT_BARS).fill(0);
function sameRowShown(a: RowShown | null, b: RowShown | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.rate !== b.rate || a.live !== b.live || a.scale !== b.scale || a.bars.length !== b.bars.length) return false;
  for (let i = 0; i < a.bars.length; i++) if (a.bars[i] !== b.bars[i]) return false;
  return true;
}
/**
 * A working row says 0 from its first moment, before its agents' first counted output arrives, so its speed never
 * stands empty while it works. A row with no agent running says nothing.
 */
function readRowShown(task: Task, data: WorkspaceData, now: number): RowShown | null {
  const speed = rowSpeed(task, data, now);
  if (!speed) return runningRunsSaid(task)
    ? { rate: 0, live: false, bars: SILENT_BARS, scale: sharedScale(data, now) } : null;
  const bars = speed.bars.map(shown);
  return { rate: shown(speed.rate), live: speed.live, bars, scale: sharedScale(data, now) };
}

/** A number in ink while output is counted now, and a step quieter while the latest rate is held or at 0: on the light
 * ground the soft grey, which keeps 7:1, as a faded ink there falls under it. */
const rateInk = ({ rate, live }: { rate: number; live: boolean }) => !rate ? "text-soft dark:text-muted/50" : live ? "text-ink" : "text-soft dark:text-ink/55";
/** A number in its fixed slot, right-aligned. */
function RateNumber({ rate, live, className }: { rate: number; live: boolean; className?: string }) {
  return <span className={cn("inline-block w-7 flex-none text-right tabular-nums", rateInk({ rate, live }), className)}>{formatRate(rate)}</span>;
}

/** The bars' slot, also the heading's unit's: 12 bars of 3px with 1px between. */
const BARS_WIDTH = 48, BARS_HEIGHT = 14;
/**
 * The last minute as 12 five-second bars in the working colour (the row's time's): older ones faint, the latest full,
 * standing on one faint baseline that is all a silent stretch shows. Its foot sits on the text's baseline.
 */
function MinuteBars({ bars, scale }: { bars: readonly number[]; scale: number }) {
  return <svg width={BARS_WIDTH} height={BARS_HEIGHT} viewBox={`0 0 ${BARS_WIDTH} ${BARS_HEIGHT}`} aria-hidden="true" className="flex-none">
    <rect x={0} y={BARS_HEIGHT - 1} width={BARS_WIDTH - 1} height={1} className="fill-working" fillOpacity={0.25} />
    {bars.map((value, i) => {
      if (!value) return null;
      const top = Math.max(2, Math.round((value / scale) * BARS_HEIGHT));
      return <rect key={i} x={i * 4} y={BARS_HEIGHT - top} width={3} height={top} className="fill-working" fillOpacity={i === bars.length - 1 ? 1 : 0.45} />;
    })}
  </svg>;
}

function rowTip(t: (key: string, options?: Record<string, unknown>) => string, row: RowShown) {
  const mean = Math.round(row.bars.reduce((sum, bar) => sum + bar, 0) / row.bars.length);
  return t("speed.rowTip", { rate: formatRate(row.rate), mean: formatRate(mean) });
}

/**
 * A speed among a line's words: its number in five figures' room, the unit after it. A two-line row says its own with
 * it and the heading over such rows their total (strong, as a heading's total is), so the numbers stand in one column.
 */
function InlineRate({ rate, live, title, strong }: { rate: number; live: boolean; title: string; strong?: boolean }) {
  const { t } = useTranslation("tree");
  return <span data-token-speed title={title} className="inline-block min-w-[5ch] text-right tabular-nums">
    <span className={cn(strong && "font-medium", rateInk({ rate, live }))}>{formatRate(rate)}</span><span className="text-micro text-muted">{t("speed.perSecond")}</span>
  </span>;
}

/**
 * One cell of the speed column, in every row and heading alike, so the numbers stand in one column: pr-2
 * before the time, a step more (pr-3) with the number alone, where no bars stand between.
 */
export function SpeedLane({ width, className, children }: { width: number; className?: string; children?: ReactNode }) {
  return <div data-speed-lane style={{ width }} className={cn("flex flex-none justify-end pr-2 text-xs", className)}>{children}</div>;
}

/**
 * A working row's speed: in the column beside the minute's bars, or inline with its time and agents.
 */
export function RowTokenSpeed({ task, compact, inline }: { task: Task; compact?: boolean; inline?: boolean }) {
  const { t } = useTranslation("tree");
  const row = useSpeedSnapshot((data, now) => readRowShown(task, data, now), sameRowShown);
  if (!row) return null;
  if (inline) return <InlineRate rate={row.rate} live={row.live} title={rowTip(t, row)} />;
  return <span data-token-speed title={rowTip(t, row)} className={cn("flex items-baseline whitespace-nowrap", compact ? "gap-1" : "gap-2")}>
    <RateNumber rate={row.rate} live={row.live} />
    {!compact && <MinuteBars bars={row.bars} scale={row.scale} />}
  </span>;
}

type TotalShown = { rate: number; live: boolean; bars: readonly number[]; scale: number };
function sameTotalShown(a: TotalShown | null, b: TotalShown | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.rate !== b.rate || a.live !== b.live || a.scale !== b.scale || a.bars.length !== b.bars.length) return false;
  for (let i = 0; i < a.bars.length; i++) if (a.bars[i] !== b.bars[i]) return false;
  return true;
}
/**
 * The section's total: the sum of the numbers its rows show (0 for a working row not measured yet) and the summed
 * last-minute waveform across all running rows, so folded and expanded views share one live reading.
 */
function readTotalShown(tops: readonly Task[], data: WorkspaceData, now: number): TotalShown | null {
  let rate = 0, live = false, measured = false;
  const bars = Array<number>(OUTPUT_BARS).fill(0);
  for (const task of tops) {
    const speed = rowSpeed(task, data, now);
    if (speed) {
      measured = true;
      rate += shown(speed.rate);
      live ||= speed.live;
      for (let i = 0; i < OUTPUT_BARS; i++) bars[i]! += speed.bars[i] ?? 0;
    } else if (runningRunsSaid(task)) {
      measured = true;
    }
  }
  if (!measured) return null;
  const rounded = bars.map(shown);
  let peak = 50;
  for (const bar of rounded) peak = Math.max(peak, bar);
  return { rate, live, bars: rounded, scale: Math.round(peak) };
}
function hasTotalMeasured(tops: readonly Task[], data: WorkspaceData, now: number): boolean {
  for (const task of tops) {
    if (runningRunsSaid(task) || rowSpeed(task, data, now)) return true;
  }
  return false;
}

/**
 * What the speed column means, behind a small mark in its heading: the card opens on a press, phones included, and
 * says that a 0 may only be an agent waiting on a command.
 */
function SpeedHelp({ bars }: { bars: boolean }) {
  const { t } = useTranslation("tree");
  // Centred on the capitals of the words before it (CapCentred), in a row that lines its words up on their baseline.
  return <CapCentred><HelpTip label={t("speed.help")} trigger={{ "data-speed-help": true }}>
    <p className="m-0">{t("speed.helpSpeed")}</p>
    {bars && <p className="m-0 mt-1">{t("speed.helpBars")}</p>}
    <p className="m-0 mt-2 border-t border-rule pt-2">{t("speed.helpZero")}</p>
  </HelpTip></CapCentred>;
}

/**
 * Folded In progress bar's live telemetry: total output rate + unit and the summed 60-second waveform bars.
 * Carries no nested interactive button so the entire folded bar acts as one single disclosure control.
 */
export function HeadingFoldedSpeed({ tops, compact }: { tops: readonly Task[]; compact: boolean }) {
  const { t } = useTranslation("tree");
  const total = useSpeedSnapshot((data, now) => readTotalShown(tops, data, now), sameTotalShown);
  if (!total) return null;
  return <span data-token-speed data-folded-speed title={t("speed.totalTip", { count: tops.length })} className="flex flex-none items-baseline gap-2 whitespace-nowrap text-xs font-normal tabular-nums">
    <span className="flex items-baseline gap-1">
      <span className={cn("font-medium", rateInk(total))}>{formatRate(total.rate)}</span>
      <span className="text-micro text-muted">{compact ? t("speed.perSecond") : t("speed.unit")}</span>
    </span>
    <span data-inbox-folded-bars className="inline-flex flex-none items-end">
      <MinuteBars bars={total.bars} scale={total.scale} />
    </span>
  </span>;
}

/**
 * The In progress heading's total in the speed column, with the unit that names the column below and the column's help
 * after it, so the help reads as the speed's and not as one more AI's mark; its number stands over the rows' numbers and
 * the unit where their bars do. Beside a narrow list the number alone (HeadingSpeedUnit says the rest).
 */
export function HeadingTokenSpeed({ tops, compact }: { tops: readonly Task[]; compact: boolean }) {
  const { t } = useTranslation("tree");
  useLayoutEffect(() => { scaleTasks = tops; }, [tops]);
  const total = useSpeedSnapshot((data, now) => readTotalShown(tops, data, now), sameTotalShown);
  if (!total) return null;
  return <span data-token-speed className={cn("flex items-baseline whitespace-nowrap font-normal", compact ? "gap-1" : "gap-2")}>
    <span title={t("speed.totalTip", { count: tops.length })} className="contents">
      <RateNumber rate={total.rate} live={total.live} className="font-medium" />
    </span>
    {!compact && <span style={{ width: BARS_WIDTH }} className="flex flex-none items-baseline gap-1 text-micro text-muted">
      <span title={t("speed.totalTip", { count: tops.length })}>{t("speed.unit")}</span>
      <SpeedHelp bars />
    </span>}
  </span>;
}

/**
 * Beside a narrow list the speed column holds the numbers alone; the heading's short unit and the help stand in its
 * empty time column (RowTimeRoom), so no row keeps room for them.
 */
export function HeadingSpeedUnit({ tops }: { tops: readonly Task[] }) {
  const { t } = useTranslation("tree");
  if (!useSpeedSnapshot((data, now) => hasTotalMeasured(tops, data, now), Object.is)) return null;
  // The help's strut takes the unit's size, so the mark centres on the unit's capitals.
  return <span className="flex items-baseline gap-0.5 text-micro">
    <span title={t("speed.totalTip", { count: tops.length })} className="text-muted">{t("speed.perSecond")}</span>
    <SpeedHelp bars={false} />
  </span>;
}

/**
 * The agents that run and, where the line also says it, their speed after them, as one group of a line: a working
 * row's own (RowStatus) and, over two-line rows, the heading's of all its rows.
 */
export function RunFigures({ tasks, speed, className, ...rest }: { tasks: readonly Task[]; speed?: ReactNode; className?: string }
  & Record<`data-${string}`, string | number>) {
  return <span {...rest} className={cn("flex min-w-0 shrink items-baseline gap-1.5 whitespace-nowrap", className)}>
    <AgentCounts tasks={tasks} />
    {speed}
  </span>;
}

/**
 * The In progress heading's figures over two-line rows, which say their agents, speed and time in one line: the
 * heading's line is the rows' line (ROW_META_LINE) with the rows' own parts, its agents and total (RunFigures) before
 * the room of the rows' times (TimeRoom), so each stands over the rows' column. The line ends where the rows' lines
 * end (left.css). The speed's help stands in the time's room, after the unit it explains.
 */
export function HeadingRunLine({ tops }: { tops: readonly Task[] }) {
  const { t } = useTranslation("tree");
  const total = useSpeedSnapshot((data, now) => readTotalShown(tops, data, now), sameTotalShown);
  return <span data-heading-run-line className={cn(ROW_META_LINE, "shrink whitespace-nowrap font-normal text-muted")}>
    <RunFigures tasks={tops} speed={total && <InlineRate rate={total.rate} live={total.live} title={t("speed.totalTip", { count: tops.length })} strong />} />
    {/* At the unit's size, as beside the heading's other forms. */}
    <TimeRoom align="start">{total && <span className="flex items-baseline text-micro"><SpeedHelp bars={false} /></span>}</TimeRoom>
  </span>;
}

/**
 * The time column of In progress rows and their heading: as wide as the widest working time it says in the reader's
 * language and font (hours of three figures, minutes of two; it never turns into days), so the agents and the speed
 * before it stand in one column whatever each row's time says. The time stands at its end; `start` puts what the
 * heading holds there (the speed's help) at its start; with nothing in it, it only keeps the room.
 */
export function TimeRoom({ align = "end", className, children, ...rest }: { align?: "end" | "start"; className?: string; children?: ReactNode }
  & Pick<HTMLAttributes<HTMLSpanElement>, "id"> & Record<`data-${string}`, string | boolean>) {
  const { t } = useTranslation("tree");
  // The widest times hold the room as the slot's own ::before and ::after, so they are no words of the row's; in the
  // rows' weight, so the heading's bold line measures them as the rows do.
  return <span {...rest} data-room-hours={t("status.length.hours", { count: 999 })} data-room-minutes={t("status.length.minutes", { count: 59 })}
    className={cn("inline-grid whitespace-nowrap font-normal tabular-nums", align === "end" ? "justify-items-end" : "justify-items-start",
      "before:invisible before:col-start-1 before:row-start-1 before:content-[attr(data-room-hours)]",
      "after:invisible after:col-start-1 after:row-start-1 after:content-[attr(data-room-minutes)]", className)}>
    {children && <span className="col-start-1 row-start-1 flex items-baseline">{children}</span>}
  </span>;
}
/** The most kinds of AI a row names; the rest are one "+count" of their agents. */
const KINDS_SHOWN = 3;
/** Where each kind stands, so an AI keeps its order from row to row; agents of no known kind come after them. */
const KIND_ORDER: readonly string[] = ["claude", "codex", "grok", "agy", "copilot", "pi", "opencode"];

/**
 * Which AIs run and how many: each AI's logo with how many of it beside, at the speed's size, past one ("✳2 ◎2 In"),
 * in the kinds' order and packed to the right, so they end where the heading's and every row's end, before the time;
 * past three kinds, a "+count" of the rest. Logos stand side by side as their makers draw them. Its press lists each
 * agent's count, and a reader hears the total and each agent's name and count. Runs no read has brought stand as the
 * square with their count.
 */
export function AgentCounts({ tasks }: { tasks: readonly Task[] }) {
  const { t } = useTranslation("tree");
  const settings = useServerSettings().data?.agents;
  const agents = useWorkspaceSelector(
    (data) => runningAgents(tasks, data, settings),
    sameAgentCounts,
  );
  if (!agents.length) return null;
  const total = agents.reduce((sum, [, count]) => sum + count, 0);
  const words = agents.map(([agent, count]) => `${agent ?? "?"} ${count}`).join(", ");
  const place = (agent: string | null) => {
    if (agent === null) return KIND_ORDER.length + 1;
    const at = KIND_ORDER.indexOf(agent);
    return at < 0 ? KIND_ORDER.length : at;
  };
  const ordered = [...agents].sort(([a], [b]) => place(a) - place(b));
  const shown = ordered.slice(0, KINDS_SHOWN), rest = ordered.slice(KINDS_SHOWN).reduce((sum, [, count]) => sum + count, 0);
  // Centred on the capitals of the words round it (CapCentred), in a row that lines its words up on their baseline.
  return <CapCentred data-agent-counts title={words}><span className="flex items-center gap-x-2.5 whitespace-nowrap tabular-nums">
    <span className="sr-only">{`${t("status.runningRuns", { count: total })}: ${words}`}</span>
    {/* A logo and its count share one middle: the count's box is trimmed to its figures, so their middle is the logo's. */}
    {shown.map(([agent, count]) => <span key={agent ?? ""} data-agent aria-hidden="true" className="flex flex-none items-center gap-1">
      {agent === null ? <Icon name="runningRuns" className="size-[0.7em] text-muted" /> : <AgentMark name={agent} kind={agent} className="size-[1.05em]" />}
      {(count > 1 || agent === null) && <span className="font-medium text-muted dark:text-ink/70 cap-box">{count}</span>}
    </span>)}
    {rest > 0 && <span aria-hidden="true" className="text-muted cap-box">+{rest}</span>}
  </span></CapCentred>;
}

/** The heading's agents in all, as the rows say theirs. */
export function HeadingAgents({ tops }: { tops: readonly Task[] }) {
  if (!tops.some(task => runningRunsSaid(task) > 0)) return null;
  return <span data-heading-agents className="flex min-w-0 items-baseline whitespace-nowrap text-xs font-normal tabular-nums text-muted">
    <AgentCounts tasks={tops} />
  </span>;
}
