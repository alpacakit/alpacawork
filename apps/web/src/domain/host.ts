/** How the Resources tab writes its numbers and draws its lines. */
import type { HostEpisode, HostSampleDTO } from "@alpacawork/contract";

const GB = 1024 ** 3;

/** A share of the whole machine: a busy Run on many cores is a few percent, so small values keep one decimal. */
export function formatPercent(value: number | null, locale: string): string {
  if (value === null) return "—";
  const digits = value >= 0.05 && value < 10 ? 1 : 0;
  return new Intl.NumberFormat(locale, { style: "percent", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value / 100);
}

export function formatGigabytes(bytes: number | null, locale: string): string {
  if (bytes === null) return "—";
  const gb = bytes / GB;
  return gigabytes(gb, locale, gb < 100 ? 1 : 0, true);
}

function gigabytes(gb: number, locale: string, digits: number, unit: boolean): string {
  return new Intl.NumberFormat(locale, { ...(unit ? { style: "unit", unit: "gigabyte" } as const : {}), useGrouping: false,
    minimumFractionDigits: digits, maximumFractionDigits: digits }).format(gb);
}

/** What of a share free is in use: this tab says every share as what is taken, whatever way round it is measured. */
export const usedPercent = (free: number | null) => free === null ? null : 100 - free;

/** Whole minutes, at least one, for a stretch shown as "12m". */
export const spanMinutes = (from: number, to: number) => Math.max(1, Math.round((to - from) / 60_000));

type EpisodeRun = HostEpisode["runs"][number];
const larger = (a: number | null, b: number | null) => a === null ? b : b === null ? a : Math.max(a, b);
/** How often this machine is measured, which is when Runs are seen. */
export const SAMPLE = 10_000;
/** Whether some Run was seen at every measure from `from` to `to`; a measure may come late by half a step. */
function seenThroughout(runs: readonly EpisodeRun[], from: number, to: number): boolean {
  let until = from;
  for (const run of [...runs].sort((a, b) => a.firstSeen - b.firstSeen)) {
    if (run.firstSeen > until + 1.5 * SAMPLE) return false;
    until = Math.max(until, run.lastSeen);
  }
  return until >= to - 1.5 * SAMPLE;
}
/**
 * The Runs of a stretch by what they worked on: a Task once, however many of its Runs came and went, under the name
 * and command of its heaviest; a Run without a Task by itself. `runs` come heaviest first, and so do these. `whole`
 * is work seen from the stretch's start to its end with no time between its Runs.
 */
export function episodeWork({ runs, start }: Pick<HostEpisode, "runs" | "start">, end: number): (EpisodeRun & { count: number; whole: boolean })[] {
  const work = new Map<string, EpisodeRun & { count: number }>();
  for (const run of runs) {
    const key = run.taskId ?? run.runId, seen = work.get(key);
    work.set(key, seen ? { ...seen, count: seen.count + 1, memoryPeakBytes: larger(seen.memoryPeakBytes, run.memoryPeakBytes),
      firstSeen: Math.min(seen.firstSeen, run.firstSeen), lastSeen: Math.max(seen.lastSeen, run.lastSeen) } : { ...run, count: 1 });
  }
  return [...work].map(([key, each]) => ({ ...each, whole: seenThroughout(runs.filter(run => (run.taskId ?? run.runId) === key), start, end) }));
}

/** The rows of the load breakdown, by key: the heaviest and what runs outside alpacawork (`OUTSIDE`), then the rest. */
export type HeavyOrder = { top: readonly string[]; rest: readonly string[] };
export const OUTSIDE = "outside";
export function heavyOrder({ runs, outside }: Pick<HostSampleDTO, "runs" | "outside">): HeavyOrder {
  const top = [...runs.slice(0, 3).map(run => ({ key: run.runId, cpu: run.cpu, memory: run.memoryBytes })),
    { key: OUTSIDE, cpu: outside.cpu, memory: outside.memoryBytes }]
    .sort((a, b) => (b.cpu ?? -1) - (a.cpu ?? -1) || (b.memory ?? -1) - (a.memory ?? -1));
  return { top: top.map(row => row.key), rest: runs.slice(3).map(run => run.runId) };
}
/** `now`'s rows in the places `held` has for them: one that ended is gone, one that began joins the rest. */
export function keepOrder(held: HeavyOrder, now: HeavyOrder): HeavyOrder {
  const keys = [...now.top, ...now.rest], known = new Set([...held.top, ...held.rest]);
  const here = (key: string) => keys.includes(key);
  return { top: held.top.filter(here), rest: [...held.rest.filter(here), ...keys.filter(key => !known.has(key))] };
}

/** What was tight and how far, in the order the measures were recorded. */
export function episodeReasons(episode: HostEpisode, locale: string): { kind: HostEpisode["kinds"][number]; value: string }[] {
  return episode.kinds.map((kind) => ({ kind,
    value: kind === "cpu" ? formatPercent(episode.peak.cpu, locale) : kind === "memory" ? formatPercent(usedPercent(episode.peak.memoryFreePercent), locale)
      : formatGigabytes(episode.peak.diskFreeBytes, locale) }));
}

/** "RTX 6000 Ada ×2" or "RTX 4090 · RTX 3090": the machine's GPUs by model, without the maker's name. */
export function gpuModels(gpus: readonly { name: string }[]): string {
  const counts = new Map<string, number>();
  for (const gpu of gpus) {
    const name = gpu.name.replace(/^(NVIDIA|AMD|Intel)\s+/i, "").replace(/\s+Generation$/i, "");
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => count > 1 ? `${name} ×${count}` : name).join(" · ");
}

export type SparkPoint = { at: number; value: number | null };
/**
 * One line of a share in use over a fixed time window (0–100 on the value axis), the dashed line at `line`, and the
 * stretches at or over it shaded. Points without a value break the line. Each piece of line also has the area under it,
 * and `last` is the newest point drawn. Coordinates are in a `width`×`height` box.
 */
export function sparkShape(points: readonly SparkPoint[], window: { from: number; to: number }, line: number,
  width: number, height: number, step: number) {
  const span = Math.max(1, window.to - window.from);
  const x = (at: number) => ((at - window.from) / span) * width;
  const y = (value: number) => height - 2 - (Math.max(0, Math.min(100, value)) / 100) * (height - 4);
  const pieces: { x: number; y: number }[][] = [];
  let current: { x: number; y: number }[] = [];
  const bands: { x: number; width: number }[] = [];
  for (const point of points) {
    if (point.value === null || point.at < window.from) { if (current.length) pieces.push(current); current = []; continue; }
    current.push({ x: x(point.at), y: y(point.value) });
    if (point.value >= line) {
      const left = Math.max(0, x(point.at - step));
      bands.push({ x: left, width: Math.max(1, x(point.at) - left) });
    }
  }
  if (current.length) pieces.push(current);
  const draw = (piece: readonly { x: number; y: number }[]) => piece.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("");
  const areas = pieces.map((piece) => `${draw(piece)}L${piece[piece.length - 1]!.x.toFixed(1)} ${height}L${piece[0]!.x.toFixed(1)} ${height}Z`);
  return { paths: pieces.map(draw), areas, bands, lineY: y(line), last: pieces[pieces.length - 1]?.at(-1) ?? null };
}

/** A GPU's used and total VRAM, with the total rounded as a card is sold (47.99 GiB reads 48). */
export function formatVramCapacity(memory: { usedBytes: number; totalBytes: number }, locale: string) {
  const used = memory.usedBytes / GB;
  const whole = memory.totalBytes / GB;
  const wholeDigits = Number.isInteger(Math.round(whole * 10) / 10) ? 0 : 1;
  return { used: gigabytes(used, locale, used < 100 ? 1 : 0, false), total: gigabytes(whole, locale, wholeDigits, true) };
}
