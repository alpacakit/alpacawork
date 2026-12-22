/**
 * Live output speed on the In progress rows: each row's number and last minute's bars in a column at the title column's
 * end, before the time; the heading's total agents and speed; on a phone, the speed in the row's end words.
 *
 * The numbers come from each running Run's output ledger (`activity.output`), summed by runOutputSpeed. Only the speed
 * cells follow the clock: each reads the workspace once a second and re-renders only when what it shows has changed,
 * so a tick neither re-renders the rows nor changes any layout (every number sits in a fixed-width slot).
 */
import { useLayoutEffect, useRef, useSyncExternalStore, type ComponentProps } from "react";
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

/** What one speed reading shows: a row's own, or the heading's total. */
type Reading = { rate: number; live: boolean; bars: readonly number[]; scale: number };
/** A minute of bars that counted nothing: what a row says while its agents have output nothing measured yet. */
const SILENT_BARS: readonly number[] = Array(OUTPUT_BARS).fill(0);
function sameReading(a: Reading | null, b: Reading | null): boolean {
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
function readRow(task: Task, data: WorkspaceData, now: number): Reading | null {
  const speed = rowSpeed(task, data, now);
  if (!speed) return runningRunsSaid(task)
    ? { rate: 0, live: false, bars: SILENT_BARS, scale: sharedScale(data, now) } : null;
  return { rate: shown(speed.rate), live: speed.live, bars: speed.bars.map(shown), scale: sharedScale(data, now) };
}
/**
 * The section's total: the sum of the numbers its rows show (0 for a working row not measured yet) and the summed
 * last-minute waveform across all running rows, on its own scale, so folded and expanded views share one live reading.
 */
function readTotal(tops: readonly Task[], data: WorkspaceData, now: number): Reading | null {
  let rate = 0, live = false, measured = false;
  const sums = Array<number>(OUTPUT_BARS).fill(0);
  for (const task of tops) {
    const speed = rowSpeed(task, data, now);
    if (speed) {
      measured = true;
      rate += shown(speed.rate);
      live ||= speed.live;
      for (let i = 0; i < OUTPUT_BARS; i++) sums[i]! += speed.bars[i] ?? 0;
    } else if (runningRunsSaid(task)) {
      measured = true;
    }
  }
  if (!measured) return null;
  const bars = sums.map(shown);
  return { rate, live, bars, scale: Math.max(50, ...bars) };
}

/**
 * One speed reading's frame, the same on a row and in the heading: its parts in a line on the words' baseline, the
 * rate's slot first and, on a wide list, the bars' slot after it, so the heading's parts stand over the rows'.
 */
function SpeedCell({ heading = false, className, ...props }: { heading?: boolean } & ComponentProps<"span">) {
  return <span data-token-speed {...props} className={cn("flex flex-none items-baseline gap-(--inbox-sp-2) whitespace-nowrap tabular-nums",
    heading && "text-xs font-normal", className)} />;
}

/**
 * The number in its right-aligned slot, with its unit after it where the caller gives one (`compact`: the narrow list's
 * slot, the unit set against the number). In ink while output is counted now, and a step quieter while the latest rate
 * is held or at 0: on the light ground the soft grey, which keeps 7:1, as a faded ink there falls under it.
 */
function Rate({ reading: { rate, live }, unit, compact = false, strong = false, title }: {
  reading: Reading; unit?: string; compact?: boolean; strong?: boolean; title?: string;
}) {
  return <span title={title} className={cn("inline-flex flex-none items-baseline justify-end",
    compact ? "min-w-(--inbox-col-rate-compact)" : "min-w-(--inbox-col-rate) gap-(--inbox-sp-1)")}>
    <span className={cn(!rate ? "text-soft dark:text-muted/50" : live ? "text-ink" : "text-soft dark:text-ink/55", strong && "font-medium")}>{formatRate(rate)}</span>
    {unit && <span className="text-micro text-muted">{unit}</span>}
  </span>;
}

/** The bars' slot, also the heading's unit's: 12 bars of 3px with 1px between, as high as the agents' logos beside them. */
const BARS_WIDTH = 48, BARS_HEIGHT = 12;
/**
 * The last minute as 12 five-second bars in the working colour (the row's time's): older ones faint, the latest full,
 * standing on one faint floor that is all a silent stretch shows. The drawing's middle is the middle of the capitals
 * beside it (CapCentred), as the agents' logos and the help mark are.
 */
function MinuteBars({ reading: { bars, scale }, ...slot }: { reading: Reading } & Record<`data-${string}`, boolean>) {
  return <CapCentred {...slot} aria-hidden="true" className="w-(--inbox-col-bars)">
    <svg width={BARS_WIDTH} height={BARS_HEIGHT} viewBox={`0 0 ${BARS_WIDTH} ${BARS_HEIGHT}`} className="flex-none">
      <rect x={0} y={BARS_HEIGHT - 1} width={BARS_WIDTH - 1} height={1} className="fill-working" fillOpacity={0.25} />
      {bars.map((value, i) => {
        if (!value) return null;
        const top = Math.max(2, Math.round((value / scale) * BARS_HEIGHT));
        return <rect key={i} x={i * 4} y={BARS_HEIGHT - top} width={3} height={top} className="fill-working" fillOpacity={i === bars.length - 1 ? 1 : 0.45} />;
      })}
    </svg>
  </CapCentred>;
}

/** A working row's speed: the rate and the minute's bars on a wide list, the rate with its short unit on a narrow one. */
export function RowTokenSpeed({ task, inline = false }: { task: Task; inline?: boolean }) {
  const { t } = useTranslation("tree");
  const row = useSpeedSnapshot((data, now) => readRow(task, data, now), sameReading);
  if (!row) return null;
  const mean = Math.round(row.bars.reduce((sum, bar) => sum + bar, 0) / row.bars.length);
  return <SpeedCell title={t("speed.rowTip", { rate: formatRate(row.rate), mean: formatRate(mean) })}>
    <Rate reading={row} unit={inline ? t("speed.perSecond") : undefined} compact={inline} />
    {!inline && <MinuteBars reading={row} />}
  </SpeedCell>;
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
 * The In progress heading's total output speed, in the rows' frame:
 * - Folded: the total with its unit and the summed minute's bars, with no press of its own so the whole bar toggles.
 * - Open: the total over the rows' numbers, and the help mark; on a wide list the unit stands over the rows' bars.
 */
export function HeadingTokenSpeed({ tops, compact, folded = false }: {
  tops: readonly Task[];
  compact: boolean;
  folded?: boolean;
}) {
  const { t } = useTranslation("tree");
  useLayoutEffect(() => {
    if (!folded) scaleTasks = tops;
  }, [tops, folded]);
  const total = useSpeedSnapshot((data, now) => readTotal(tops, data, now), sameReading);
  if (!total) return null;
  const tip = t("speed.totalTip", { count: tops.length });
  if (folded) {
    return <SpeedCell heading data-folded-speed title={tip}>
      <Rate reading={total} unit={compact ? t("speed.perSecond") : t("speed.unit")} compact={compact} strong />
      <MinuteBars reading={total} data-inbox-folded-bars />
    </SpeedCell>;
  }
  // The help mark is a press of its own, so the total's words carry the tip, not the frame round them both.
  if (compact) {
    return <SpeedCell heading className="gap-0.5">
      <Rate reading={total} unit={t("speed.perSecond")} compact strong title={tip} />
      <SpeedHelp bars={false} />
    </SpeedCell>;
  }
  return <SpeedCell heading>
    <Rate reading={total} strong title={tip} />
    <span className="flex w-(--inbox-col-bars) flex-none items-baseline gap-(--inbox-sp-1) text-micro text-muted">
      <span title={tip}>{t("speed.unit")}</span>
      <SpeedHelp bars />
    </span>
  </SpeedCell>;
}

/** The agents currently running on a working row and its descendants. */
export function RunFigures({ tasks, className, ...rest }: { tasks: readonly Task[]; className?: string }
  & Record<`data-${string}`, string | number>) {
  return <span {...rest} className={cn("flex min-w-0 shrink items-baseline gap-1.5 whitespace-nowrap", className)}>
    <AgentCounts tasks={tasks} />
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
