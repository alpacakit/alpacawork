import type { ChecklistSummary } from "@alpacawork/contract";

/** What a figure on the Overview's strip counts, said in words with it (OverviewStrip's `figureWords`). */
export type FigureWord = { of: "failed" | "turn" | "waitsFor" | "failedRuns" | "running" | "unread"; n: string } | { text: string };
/** What the Overview's strip says of a card at a glance: the count that needs the reader in its colour, else how far it is. */
export type Figure = { value: string; tone?: "ng" | "turn" | "working" | "unread" | "done"; says: FigureWord[] };

export const capCount = (n: number) => (n > 99 ? "99+" : String(n));

const progress = (done: number, total: number): Figure | undefined =>
  total > 0 ? { value: `${capCount(done)}/${capCount(total)}`, says: [], ...(done === total && { tone: "done" as const }) } : undefined;

/** Failed checks, else how many of all have passed. The strip button's name already says both. */
export const checkFigure = ({ ok, ng, unchecked }: Pick<ChecklistSummary, "ok" | "ng" | "unchecked">): Figure | undefined =>
  ng > 0 ? { value: capCount(ng), tone: "ng", says: [] } : progress(ok, ok + ng + unchecked);

/** Child tasks that failed, else those waiting on the reader, else how many of all are finished. */
export function childFigure({ done, total }: { done: number; total: number }, failed: number, turn: number): Figure | undefined {
  const says: FigureWord[] = [
    ...failed > 0 ? [{ of: "failed" as const, n: capCount(failed) }] : [],
    ...turn > 0 ? [{ of: "turn" as const, n: capCount(turn) }] : [],
  ];
  if (failed > 0) return { value: capCount(failed), tone: "ng", says };
  return turn > 0 ? { value: capCount(turn), tone: "turn", says } : progress(done, total);
}

/** The tasks this one waits for. */
export const waitFigure = (waitsFor: number): Figure | undefined =>
  waitsFor > 0 ? { value: capCount(waitsFor), says: [{ of: "waitsFor", n: capCount(waitsFor) }] } : undefined;

/** The latest runs that failed, else those running now. */
export function runFigure(runs: readonly { state: string }[]): Figure | undefined {
  const failed = runs.filter((run) => run.state === "failed").length, running = runs.filter((run) => run.state === "running").length;
  if (failed > 0) return { value: capCount(failed), tone: "ng", says: [{ of: "failedRuns", n: capCount(failed) }] };
  return running > 0 ? { value: capCount(running), tone: "working", says: [{ of: "running", n: capCount(running) }] } : undefined;
}

/** Changes not read yet; `more` when there may be others beyond those counted. */
export function unreadFigure(unread: number, more = false): Figure | undefined {
  if (unread === 0) return undefined;
  const n = more && unread <= 99 ? `${unread}+` : capCount(unread);
  return { value: n, tone: "unread", says: [{ of: "unread", n }] };
}

/** A work time in one unit, short enough for the strip: minutes up to an hour, then hours. */
export function shortWorkTime(ms: number, locale: string): string {
  const minutes = Math.max(1, Math.floor(ms / 60_000)), hours = minutes / 60;
  const say = (n: number, unit: "minute" | "hour") =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "narrow", maximumFractionDigits: hours < 10 ? 1 : 0, roundingMode: "floor" } as Intl.NumberFormatOptions).format(n);
  return minutes < 60 ? say(minutes, "minute") : say(hours, "hour");
}
