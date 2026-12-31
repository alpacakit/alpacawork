/**
 * Live output speed on the In progress rows: each row's number and last minute's bars in a column at the title column's
 * end, before the time; the heading's total agents and speed. The same at every list width.
 *
 * The numbers come from each running Run's output ledger (`activity.output`), summed by runOutputSpeed. Only the speed
 * cells follow the clock: each reads the workspace once a second and re-renders only when what it shows has changed,
 * so a tick neither re-renders the rows nor changes any layout (every number sits in a fixed-width slot).
 */
import { useLayoutEffect, useRef, useSyncExternalStore, type ComponentProps, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { OUTPUT_BARS, OUTPUT_WINDOW_SECONDS, runOutputSpeed, type RunOutputSpeed } from "@alpacawork/contract/run";
import { AgentMark } from "@/components/ui/agent-mark";
import { useServerSettings } from "@/data/queries";
import { agentKind } from "@/domain/agent-mark";
import { Icon } from "@/components/ui/icon";
import { Rising } from "@/components/ui/rising";
import { CapCentred } from "@/components/ui/text-mark";
import { HelpTip } from "@/components/ui/tip";
import type { Task } from "@/data/types";
import { useWorkspaceSelector, useWorkspaceStore, type WorkspaceData } from "@/data/workspace-store";
import { runningRunsSaid } from "@/domain/row-status";
import { TurningNumber, useMovingBars } from "./moving-figures";
import { growChart, riseNumber } from "@/lib/motion";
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

/** What one speed reading shows: a row's own, or the heading's total. `slot`: which five seconds of the clock the last bar counts. */
type Reading = { rate: number; live: boolean; bars: readonly number[]; scale: number; slot: number };
const slotOf = (now: number) => Math.floor(now / (OUTPUT_WINDOW_SECONDS / OUTPUT_BARS));
/** A minute of bars that counted nothing: what a row says while its agents have output nothing measured yet. */
const SILENT_BARS: readonly number[] = Array(OUTPUT_BARS).fill(0);
function sameReading(a: Reading | null, b: Reading | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.rate !== b.rate || a.live !== b.live || a.scale !== b.scale || a.bars.length !== b.bars.length) return false;
  let counted = false;
  for (let i = 0; i < a.bars.length; i++) {
    if (a.bars[i] !== b.bars[i]) return false;
    counted ||= !!a.bars[i];
  }
  // An empty chart looks the same whichever five seconds it ends at.
  return !counted || a.slot === b.slot;
}
/**
 * A working row says 0 from its first moment, before its agents' first counted output arrives, so its speed never
 * stands empty while it works. A row with no agent running says nothing.
 */
function readRow(task: Task, data: WorkspaceData, now: number): Reading | null {
  const speed = rowSpeed(task, data, now);
  if (!speed) return runningRunsSaid(task)
    ? { rate: 0, live: false, bars: SILENT_BARS, scale: sharedScale(data, now), slot: slotOf(now) } : null;
  return { rate: shown(speed.rate), live: speed.live, bars: speed.bars.map(shown), scale: sharedScale(data, now), slot: slotOf(now) };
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
  return { rate, live, bars, scale: Math.max(50, ...bars), slot: slotOf(now) };
}

/**
 * One speed reading's frame, the same on a row and in the heading: its parts in a line on the words' baseline, the
 * rate's slot first and the bars' slot after it, so the heading's parts stand over the rows'.
 */
function SpeedCell({ heading = false, className, ...props }: { heading?: boolean } & ComponentProps<"span">) {
  return <span data-token-speed {...props} className={cn("flex flex-none items-baseline gap-2 whitespace-nowrap tabular-nums",
    heading && "text-xs font-normal", className)} />;
}

/**
 * The number in its right-aligned slot. In ink while output is counted now, and a step quieter while the latest rate
 * is held or at 0: on the light ground the soft grey, which keeps 7:1, as a faded ink there falls under it. `children`:
 * the number drawn by a part that moves it as it changes.
 */
function Rate({ reading: { rate, live }, strong = false, title, figure, children = formatRate(rate) }: {
  reading: Reading; strong?: boolean; title?: string; figure?: Ref<HTMLSpanElement>; children?: ReactNode;
}) {
  return <span title={title} className="inline-flex min-w-(--layout-col-rate) flex-none items-baseline justify-end">
    <span ref={figure} className={cn(!rate ? "text-soft dark:text-muted/50" : live ? "text-ink" : "text-soft dark:text-ink/55", strong && "font-medium")}>{children}</span>
  </span>;
}

/** The bars' slot, also the heading's unit's: 12 bars of 3px with 1px between, as high as the digits beside them, so both stand on one line. */
const BARS_WIDTH = 48, BARS_HEIGHT = 9;
/**
 * The last minute as 12 five-second bars in the working colour (the row's time's): older ones faint, the latest full,
 * standing on one faint floor that is all a silent stretch shows. The drawing's middle is the middle of the capitals
 * beside it (CapCentred), as the agents' logos and the help mark are.
 */
function MinuteBars({ reading: { bars, scale, slot: latest }, className, chart, ...slot }: {
  reading: Reading; className?: string; chart?: Ref<SVGSVGElement>;
} & Record<`data-${string}`, boolean>) {
  return <CapCentred {...slot} aria-hidden="true" className={cn("w-(--layout-col-bars)", className)}>
    <svg ref={chart} data-minute-bars width={BARS_WIDTH} height={BARS_HEIGHT} viewBox={`0 0 ${BARS_WIDTH} ${BARS_HEIGHT}`} className="flex-none origin-bottom-left overflow-visible">
      <rect x={0} y={BARS_HEIGHT - 1} width={BARS_WIDTH - 1} height={1} className="fill-working" fillOpacity={0.25} />
      {bars.map((value, i) => {
        if (!value) return null;
        const top = Math.max(2, Math.round((value / scale) * BARS_HEIGHT));
        const at = latest - bars.length + 1 + i;
        return <rect key={at} data-bar={at} x={i * 4} y={BARS_HEIGHT - top} width={3} height={top} opacity={at === latest ? 1 : 0.45}
          className="origin-bottom fill-working [transform-box:fill-box]" />;
      })}
    </svg>
  </CapCentred>;
}

/** Whether a row's output has only just begun: its latest bars are all it has. A row read late, as after a reload, also goes from 0 to its speed, but with the bars it had. */
export const justBegun = (bars: readonly number[]) => bars.some(Boolean) && !bars.slice(0, -2).some(Boolean);

/** What a working row's speed shows and says on a hover; null on a row with no agent running. */
function useRowSpeed(task: Task) {
  const { t } = useTranslation("tree");
  const row = useSpeedSnapshot((data, now) => readRow(task, data, now), sameReading);
  if (!row) return null;
  const mean = Math.round(row.bars.reduce((sum, bar) => sum + bar, 0) / row.bars.length);
  return { reading: row, title: t("speed.rowTip", { rate: formatRate(row.rate), mean: formatRate(mean) }) };
}

/** A working row's rate. Its bars are their own part (RowSpeedBars), so a full row can leave them out. */
export function RowTokenSpeed({ task }: { task: Task }) {
  const speed = useRowSpeed(task), rate = speed?.reading.rate, begun = !!speed && justBegun(speed.reading.bars);
  const figure = useRef<HTMLSpanElement>(null), before = useRef(rate);
  // The first output after 0 counts up; from then on the number says each second's rate as it is.
  useLayoutEffect(() => {
    const first = before.current === 0 && !!rate && begun, element = figure.current;
    before.current = rate;
    return first && element ? riseNumber(element, 0, rate, now => { element.textContent = formatRate(now); }) : undefined;
  // Read as the rate changes, not as the bars move on under it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rate]);
  return speed && <SpeedCell title={speed.title}><Rate reading={speed.reading} figure={figure} /></SpeedCell>;
}

/** The last minute's bars of a working row, after its rate. */
export function RowSpeedBars({ task }: { task: Task }) {
  const speed = useRowSpeed(task), silent = speed && !speed.reading.bars.some(Boolean), begun = !!speed && justBegun(speed.reading.bars);
  const chart = useRef<SVGSVGElement>(null), before = useRef(silent);
  // The first bar on an empty chart rises from its floor; later ones stand as they are.
  useLayoutEffect(() => {
    if (before.current && begun) growChart(chart.current);
    before.current = silent;
  }, [silent, begun]);
  return speed && <span title={speed.title} className="relative z-1 flex flex-none items-baseline">
    <MinuteBars reading={speed.reading} chart={chart} />
  </span>;
}

/**
 * What the speed column means, behind a small mark in its heading: the card opens on a press, phones included, and
 * says that a 0 may only be an agent waiting on a command.
 */
function SpeedHelp() {
  const { t } = useTranslation("tree");
  // Centred on the capitals of the words before it (CapCentred), in a row that lines its words up on their baseline.
  return <CapCentred><HelpTip label={t("speed.help")} trigger={{ "data-speed-help": true }}>
    <p className="m-0">{t("speed.helpSpeed")}</p>
    <p className="m-0 mt-1">{t("speed.helpBars")}</p>
    <p className="m-0 mt-2 border-t border-line pt-2">{t("speed.helpZero")}</p>
  </HelpTip></CapCentred>;
}

function FoldedSpeed({ total, title }: { total: Reading; title: string }) {
  const chart = useRef<SVGSVGElement>(null);
  useMovingBars(chart, total.bars, total.slot);
  return <SpeedCell heading data-folded-speed title={title}>
    <Rate reading={total} strong><TurningNumber value={total.rate} text={formatRate(total.rate)} /></Rate>
    {/* A list too narrow for both keeps the rate and leaves the bars out. */}
    <MinuteBars reading={total} chart={chart} data-inbox-folded-bars className="@max-[340px]/inbox-left-stage:hidden" />
  </SpeedCell>;
}

/**
 * The In progress heading's total output speed, in the rows' frame:
 * - Folded: the total and the summed minute's bars, as a row says its own, with no press of its own so the whole bar toggles.
 *   Both move as output is counted, as nothing else on the line says that work goes on.
 * - Open: the total over the rows' numbers, counting from what it said to what it says now, the unit and the help mark,
 *   which stand over the rows' bars.
 */
export function HeadingTokenSpeed({ tops, folded = false }: {
  tops: readonly Task[];
  folded?: boolean;
}) {
  const { t } = useTranslation("tree");
  useLayoutEffect(() => {
    if (!folded) scaleTasks = tops;
  }, [tops, folded]);
  const total = useSpeedSnapshot((data, now) => readTotal(tops, data, now), sameReading);
  if (!total) return null;
  const tip = t("speed.totalTip", { count: tops.length });
  if (folded) return <FoldedSpeed total={total} title={tip} />;
  // The help mark is a press of its own, so the total's words carry the tip, not the frame round them both.
  return <SpeedCell heading>
    <Rate reading={total} strong title={tip}><Rising value={total.rate} say={formatRate} /></Rate>
    <span className="flex w-(--layout-col-bars) flex-none items-baseline gap-1 text-micro text-muted">
      <span title={tip}>{t("speed.unit")}</span>
      <SpeedHelp />
    </span>
  </SpeedCell>;
}

/** The agents currently running on a working row and its descendants. */
export function RunFigures({ tasks, ...rest }: { tasks: readonly Task[] } & Record<`data-${string}`, string | number>) {
  return <span {...rest} className="flex min-w-0 shrink items-baseline gap-1.5 whitespace-nowrap">
    <AgentCounts tasks={tasks} />
  </span>;
}
/** The most kinds of AI a row names; the rest are one "+count" of their agents. */
const KINDS_SHOWN = 3;
/** Where each kind stands, so an AI keeps its order from row to row; agents of no known kind come after them. */
const KIND_ORDER: readonly string[] = ["claude", "codex", "grok", "agy", "copilot", "pi", "opencode"];

/**
 * Which AIs run and how many: each AI's logo with how many of it beside, at the speed's size, past one ("✳2 ◎2 In"),
 * in the kinds' order; past three kinds, a "+count" of the rest. Logos stand side by side as their makers draw them.
 * Its press lists each agent's count, and a reader hears the total and each agent's name and count. Runs no read has
 * brought stand as the square with their count.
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
  return <CapCentred data-agent-counts title={words}><span className="flex items-center gap-x-2 whitespace-nowrap tabular-nums">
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
