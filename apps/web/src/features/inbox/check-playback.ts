import { useEffect, useState } from "react";
import type { CheckStatus } from "@alpacawork/contract";
import { duration, reducedMotion } from "@/lib/motion";
import { pageTime } from "@/features/reader/scroll-report";

/** A check as the card lists it: which one, and its verdict. */
export type CheckRow = { key: string; status: CheckStatus };
type Step = { rows: readonly CheckRow[]; /** The checks whose verdict this step changed. */ turned: readonly string[] };
/** Past this many, waiting for each verdict in turn takes longer than it tells. */
const ONE_BY_ONE = 3;

const sameKeys = (one: readonly CheckRow[], other: readonly CheckRow[]) => {
  const keys = new Set(one.map(({ key }) => key));
  return one.length === other.length && other.every(({ key }) => keys.has(key));
};

/**
 * What the list shows after `shown` on its way to `latest`; null once it is there. A verdict first changes where its
 * row stands, one by one from the top, or all at once when there are many. The rows take their new order only after
 * that, so a check is seen to pass before it leaves. A list of other checks has nothing to follow: it is shown as it is.
 */
export function nextStep(shown: readonly CheckRow[], latest: readonly CheckRow[]): Step | null {
  if (!sameKeys(shown, latest)) return { rows: latest, turned: [] };
  const verdicts = new Map(latest.map(({ key, status }) => [key, status]));
  const waiting = shown.filter(({ key, status }) => verdicts.get(key) !== status).map(({ key }) => key);
  if (!waiting.length) return shown.every(({ key }, at) => key === latest[at]!.key) ? null : { rows: latest, turned: [] };
  const turned = waiting.length > ONE_BY_ONE ? waiting : waiting.slice(0, 1);
  return { rows: shown.map((row) => (turned.includes(row.key) ? { key: row.key, status: verdicts.get(row.key)! } : row)), turned };
}

/**
 * The checks' verdicts and order as the card shows them now, `latest` played step by step. Each step is over before the
 * next begins. Where nobody would see the steps, the card shows `latest` at once.
 */
export function useCheckPlayback(latest: readonly CheckRow[]) {
  const [played, setPlayed] = useState<Step & { at: number }>(() => ({ rows: latest, turned: [], at: 0 }));
  useEffect(() => {
    const step = nextStep(played.rows, latest);
    if (!step) return;
    const unseen = document.hidden || reducedMotion();
    const show = () => setPlayed({ ...(unseen ? { rows: latest, turned: [] } : step), at: pageTime() });
    const wait = unseen || !played.at ? 0 : played.at + duration("sweep") - pageTime();
    if (wait <= 0) { show(); return; }
    const timer = setTimeout(show, wait);
    return () => clearTimeout(timer);
  }, [played, latest]);
  return played;
}
