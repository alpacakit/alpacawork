import { useEffect, useMemo, useState } from "react";
import { duration, reducedMotion } from "@/lib/motion";
import { pageTime } from "../scroll-report";

/** A check as a list shows it: which one, and what its verdict is known by. Another verdict on it has another. */
export type CheckRow = { key: string; verdict: string };
type Step<Row> = { rows: readonly Row[]; /** The checks whose verdict this step changed. */ turned: readonly string[] };
/** The checks whose verdict has just changed on screen, and when (`pageTime`). */
export type Turn = { keys: ReadonlySet<string>; at: number };
/** Past this many, waiting for each verdict in turn takes longer than it tells. */
const ONE_BY_ONE = 3;

/**
 * What the list shows after `shown` on its way to `latest`; null once it is there. A verdict first changes where its
 * row stands, one by one from the top, or all at once when there are many. The rows take their new order only after
 * that, so a check is seen to pass before it leaves. A list of other checks has nothing to follow: it is shown as it is.
 */
export function nextStep<Row extends CheckRow>(shown: readonly Row[], latest: readonly Row[]): Step<Row> | null {
  const before = new Map(shown.map((row) => [row.key, row.verdict])), after = new Map(latest.map((row) => [row.key, row]));
  if (before.size !== after.size || latest.some(({ key }) => !before.has(key)))
    return { rows: latest, turned: latest.filter(({ key, verdict }) => before.get(key) !== verdict).map(({ key }) => key) };
  const waiting = shown.filter(({ key, verdict }) => after.get(key)!.verdict !== verdict).map(({ key }) => key);
  if (!waiting.length) return shown.every(({ key }, at) => key === latest[at]!.key) ? null : { rows: latest, turned: [] };
  const turned = waiting.length > ONE_BY_ONE ? waiting : waiting.slice(0, 1);
  return { rows: shown.map((row) => (turned.includes(row.key) ? after.get(row.key)! : row)), turned };
}

/**
 * The checks as the list shows them now, `latest` played step by step. Each step is over before the next begins. Where
 * nobody would see the steps, the list shows `latest` at once. What else changes of a check shows as it comes.
 * `placed` are the same checks as they were when they took the places they stand in: a list that shows only some of
 * them picks those from it, so that a verdict changes no row but its own.
 */
export function useCheckPlayback<Row extends CheckRow>(latest: readonly Row[]): { rows: readonly Row[]; placed: readonly Row[]; turn: Turn } {
  const [played, setPlayed] = useState<Step<Row> & { placed: readonly Row[]; at: number }>(() => ({ rows: latest, turned: [], placed: latest, at: 0 }));
  useEffect(() => {
    // With every verdict told and the order as it was, what is left is to take the places by the new verdicts.
    const step = nextStep(played.rows, latest) ?? (played.placed === played.rows ? null : { rows: latest, turned: [] });
    if (!step) return;
    const unseen = document.hidden || reducedMotion();
    const { rows, turned } = unseen ? { rows: latest, turned: [] } : step;
    const show = () => setPlayed({ rows, turned, placed: rows === latest ? latest : played.placed, at: pageTime() });
    const wait = unseen || !played.at ? 0 : played.at + duration("sweep") - pageTime();
    if (wait <= 0) { show(); return; }
    const timer = setTimeout(show, wait);
    return () => clearTimeout(timer);
  }, [played, latest]);
  const rows = useMemo(() => {
    const now = new Map(latest.map((row) => [row.key, row]));
    return played.rows.map((row) => { const same = now.get(row.key); return same?.verdict === row.verdict ? same : row; });
  }, [played, latest]);
  const turn = useMemo(() => ({ keys: new Set(played.turned), at: played.at }), [played]);
  return { rows, placed: played.placed, turn };
}

/**
 * How a check's row says that its verdict has just changed: when its mark grew into place (`TurnedMark`), and its light
 * (`RowLight`), which says which one of the list changed. Where many did at once there is none to point out.
 */
export function turnOf(turn: Turn | undefined, key: string) {
  if (!turn?.keys.has(key)) return undefined;
  return { at: turn.at, light: turn.keys.size === 1 ? { startedAt: turn.at, ms: duration("sweep") } : undefined };
}
