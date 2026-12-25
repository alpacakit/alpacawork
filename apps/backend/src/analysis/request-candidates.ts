/** Which of the AIs a request was offered its Run used, and whether that AI was named for the request itself. */
import { isDeepStrictEqual } from 'node:util';
import type { RequestModelPick } from '@alpacawork/contract';

export type Candidate = RequestModelPick['candidates'][number];
/** Sources that name an AI for this one request, ahead of any rule. */
const CHOSEN: ReadonlySet<string> = new Set(['request', 'placement', 'request_policy', 'placement_policy', 'selected']);
export const chosenForRequest = (candidate: Candidate) => CHOSEN.has(candidate.source) || candidate.named;

/** The candidates whose launch a Run's matches, the most exact ones. */
export function candidatesOf(run: { agent: string; values: Record<string, unknown> }, candidates: readonly Candidate[]) {
  const matched = candidates.flatMap(candidate => {
    const values = Object.entries(candidate.effective).filter(([, value]) => value !== null);
    return candidate.agent === run.agent && values.every(([key, value]) => isDeepStrictEqual(run.values[key], value))
      ? [{ candidate, exact: values.length }] : [];
  });
  const most = Math.max(...matched.map(each => each.exact));
  return matched.filter(each => each.exact === most).map(each => each.candidate);
}
